//! Local media preparation. Original files are read only; all generated pages live in cache.
use serde::{Deserialize, Serialize};
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Options {
    pub fit: String,
    pub transition: String,
    pub advance: u32,
    pub end: String,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            fit: "contain".into(),
            transition: "fade".into(),
            advance: 0,
            end: "hold".into(),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    #[serde(default)]
    pub raster_version: u32,
    pub id: String,
    pub name: String,
    pub path: String,
    pub kind: String,
    pub pages: Vec<String>,
    pub page_thumbnails: Vec<String>,
    pub thumbnail: String,
    pub options: Options,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub fn executable(name: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    if let Ok(exe) = std::env::current_exe() {
        if let Some(base) = exe.parent() {
            let candidates = if name == "libreoffice" {
                vec![
                    base.join("tools/LibreOffice/program/soffice.exe"),
                    base.join("tools/LibreOfficePortable/App/libreoffice/program/soffice.exe"),
                ]
            } else {
                vec![
                    base.join(format!("tools/{name}.exe")),
                    base.join(format!("tools/bin/{name}.exe")),
                ]
            };
            for p in candidates {
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }

    let path = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path) {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
        #[cfg(windows)]
        {
            if name == "libreoffice" {
                let p = dir.join("soffice.exe");
                if p.is_file() {
                    return Some(p);
                }
            }
            let p = dir.join(format!("{name}.exe"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    #[cfg(windows)]
    if name == "libreoffice" {
        for base in ["C:\\Program Files", "C:\\Program Files (x86)"] {
            let p = Path::new(base).join("LibreOffice/program/soffice.exe");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn run_tool(name: &str, args: &[String], dir: &Path, timeout: u64) -> Result<String, String> {
    let tool = executable(name)
        .ok_or_else(|| format!("{name} is not installed. Install it, then add this file again."))?;
    let out = dir.join(format!("{}.stdout", name));
    let err = dir.join(format!("{}.stderr", name));
    let mut cmd = Command::new(tool);
    if matches!(name, "ffmpeg" | "ffprobe") {
        cmd.args(["-protocol_whitelist", "file,pipe,data"]);
    }
    cmd.args(args)
        .stdout(Stdio::from(
            fs::File::create(&out).map_err(|e| e.to_string())?,
        ))
        .stderr(Stdio::from(
            fs::File::create(&err).map_err(|e| e.to_string())?,
        ));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd.spawn().map_err(|e| format!("{name}: {e}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => {
                let text = fs::read_to_string(&out).unwrap_or_default();
                if status.success() {
                    return Ok(text);
                }
                let detail = fs::read_to_string(&err).unwrap_or_default();
                return Err(format!(
                    "{name} could not read this file: {}",
                    detail.chars().take(350).collect::<String>()
                ));
            }
            None if start.elapsed() > Duration::from_secs(timeout) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "{name} took too long. Try exporting this document as PDF."
                ));
            }
            _ => thread::sleep(Duration::from_millis(30)),
        }
    }
}
fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}
fn thumbnail(path: &Path, dest: &Path) -> Result<(), String> {
    image::ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .decode()
        .map_err(|e| format!("Broken or unsupported image: {e}"))?
        .thumbnail(480, 270)
        .to_rgb8()
        .save(dest)
        .map_err(|e| e.to_string())
}
fn cache_dir(path: &Path, cache: &Path, quality: u32) -> Result<PathBuf, String> {
    let meta = path.metadata().map_err(|e| e.to_string())?;
    let mut hash = DefaultHasher::new();
    "content-detected-media-v3".hash(&mut hash);
    path.hash(&mut hash);
    meta.len().hash(&mut hash);
    quality.hash(&mut hash);
    meta.modified()
        .unwrap_or(UNIX_EPOCH)
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .hash(&mut hash);
    let dir = cache.join(format!("{:016x}", hash.finish()));
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}
// pdfinfo reports unrotated point sizes; pdftoppm's scale bounds are
// post-rotation by default. Preserve the page aspect to the nearest raster pixel.
fn page_bounds(info: &str, pages: usize, quality: u32) -> Result<Vec<(u32, u32)>, String> {
    let mut sizes = vec![None; pages];
    let mut rotations = vec![0i32; pages];
    for line in info.lines() {
        let words: Vec<_> = line.split_whitespace().collect();
        if words.len() < 4 || words[0] != "Page" {
            continue;
        }
        let Ok(n) = words[1].parse::<usize>() else {
            continue;
        };
        if n == 0 || n > pages {
            continue;
        }
        if words[2] == "size:" && words.len() >= 6 {
            if let (Ok(w), Ok(h)) = (words[3].parse::<f64>(), words[5].parse::<f64>()) {
                if w.is_finite() && h.is_finite() && w > 0.0 && h > 0.0 {
                    sizes[n - 1] = Some((w, h));
                }
            }
        } else if words[2] == "rot:" {
            rotations[n - 1] = words[3].parse().unwrap_or(0);
        }
    }
    sizes
        .into_iter()
        .enumerate()
        .map(|(i, size)| {
            let (mut w, mut h) = size.ok_or("Cannot read PDF page dimensions.")?;
            if rotations[i].rem_euclid(180) == 90 {
                std::mem::swap(&mut w, &mut h);
            }
            let scale = f64::from(quality) / w.max(h);
            Ok((
                (w * scale).round().max(1.0) as u32,
                (h * scale).round().max(1.0) as u32,
            ))
        })
        .collect()
}

/// Upgrade saved/imported document rasters before any hall window can show them.
/// IDs, page selection and operator options survive. Missing originals become
/// explicit errors rather than silently showing a known-outdated cached page.
pub fn refresh_documents(session: &mut serde_json::Value, cache: &Path) -> bool {
    let quality = session["settings"]["quality"].as_u64().unwrap_or(2560) as u32;
    let converter = session["settings"]["converter"]
        .as_str()
        .unwrap_or("auto")
        .to_owned();
    let Some(items) = session["items"].as_array_mut() else {
        return false;
    };
    let mut changed = false;
    for item in items {
        if item["kind"] == "document" && item["rasterVersion"].as_u64() != Some(2) {
            let id = item["id"].clone();
            let options = serde_json::from_value(item["options"].clone()).unwrap_or_default();
            let prepared = prepare_with_converter(
                item["path"].as_str().unwrap_or(""),
                cache,
                quality,
                options,
                &converter,
            );
            *item = serde_json::to_value(prepared).unwrap();
            item["id"] = id;
            changed = true;
        }
    }
    changed
}

fn safe_svg(source: &Path) -> Result<(), String> {
    let bytes = fs::read(source).map_err(|e| e.to_string())?;
    if bytes.len() > 20_000_000 {
        return Err("SVG is too large. Export it as PNG.".into());
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| "Export this SVG as PNG.")?;
    // roxmltree rejects DTDs. This intentionally small SVG subset forbids
    // scripts, styles, external resources, foreignObject and all hrefs.
    let doc = roxmltree::Document::parse(text)
        .map_err(|_| "SVG cannot be opened safely. Export it as PNG.")?;
    let tags = [
        "svg",
        "g",
        "defs",
        "path",
        "rect",
        "circle",
        "ellipse",
        "line",
        "polyline",
        "polygon",
        "text",
        "tspan",
        "linearGradient",
        "radialGradient",
        "stop",
        "clipPath",
        "mask",
        "title",
        "desc",
    ];
    let attrs = [
        "id",
        "version",
        "viewBox",
        "preserveAspectRatio",
        "width",
        "height",
        "x",
        "y",
        "x1",
        "x2",
        "y1",
        "y2",
        "cx",
        "cy",
        "r",
        "rx",
        "ry",
        "d",
        "points",
        "fill",
        "fill-rule",
        "fill-opacity",
        "stroke",
        "stroke-width",
        "stroke-opacity",
        "stroke-linecap",
        "stroke-linejoin",
        "stroke-dasharray",
        "opacity",
        "transform",
        "gradientTransform",
        "gradientUnits",
        "offset",
        "stop-color",
        "stop-opacity",
        "clip-path",
        "clip-rule",
        "mask",
        "font-family",
        "font-size",
        "font-weight",
        "text-anchor",
        "dx",
        "dy",
    ];
    for node in doc.descendants().filter(|n| n.is_element()) {
        if !tags.contains(&node.tag_name().name()) {
            return Err(
                "This SVG uses unsupported active or embedded content. Export it as PNG.".into(),
            );
        }
        for a in node.attributes() {
            let v = a.value().trim();
            let internal = v
                .strip_prefix("url(#")
                .and_then(|v| v.strip_suffix(')'))
                .is_some_and(|v| {
                    !v.is_empty()
                        && v.chars()
                            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
                });
            if !attrs.contains(&a.name())
                || (v.contains(char::from(92)) || v.contains(':'))
                || (v.to_ascii_lowercase().contains("url") && !internal)
            {
                return Err(
                    "This SVG refers to unsupported styles or outside files. Export it as PNG."
                        .into(),
                );
            }
        }
    }
    Ok(())
}
fn embedded_raw_preview(source: &Path, dir: &Path) -> Option<PathBuf> {
    // Camera RAW files often contain a full-size JPEG preview. Do not install a
    // heavyweight RAW engine just for this fallback; bound file and scan work.
    if source.metadata().ok()?.len() > 256 * 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(source).ok()?;
    let mut candidates = Vec::new();
    for (start, _) in bytes
        .windows(3)
        .enumerate()
        .filter(|(_, b)| *b == [255, 216, 255])
        .take(64)
    {
        if let Some(end) = bytes[start + 3..].windows(2).position(|b| b == [255, 217]) {
            candidates.push((start, start + 3 + end + 2));
        }
    }
    candidates.sort_by_key(|(start, end)| std::cmp::Reverse(end - start));
    for (start, end) in candidates.into_iter().take(8) {
        if image::load_from_memory(&bytes[start..end]).is_ok() {
            let path = dir.join("raw-preview.jpg");
            fs::write(&path, &bytes[start..end]).ok()?;
            return Some(path);
        }
    }
    None
}
fn detect_kind(source: &Path, dir: &Path, extension: &str) -> Result<String, String> {
    if matches!(extension, "pdf" | "ppt" | "pptx") {
        return Ok(extension.into());
    }
    if matches!(
        extension,
        "cr2" | "cr3" | "nef" | "nrw" | "arw" | "dng" | "orf" | "rw2" | "raf" | "pef" | "srw"
    ) && embedded_raw_preview(source, dir).is_some()
    {
        return Ok("raw_preview".into());
    }
    if extension == "svg" {
        safe_svg(source)?;
        return Ok("foreign_image".into());
    }
    let reader = image::ImageReader::open(source)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    if let Some(format) = reader.format() {
        return Ok(match format {
            image::ImageFormat::Gif => "gif",
            image::ImageFormat::Png => "png",
            image::ImageFormat::WebP => "webp",
            image::ImageFormat::Avif => "foreign_image",
            _ => "still_image",
        }
        .into());
    }
    // An extensionless SVG must pass the same safety gate as one named .svg.
    let mut prefix = [0; 4096];
    let n = fs::File::open(source)
        .and_then(|mut f| f.read(&mut prefix))
        .unwrap_or(0);
    if String::from_utf8_lossy(&prefix[..n]).contains("<svg") {
        safe_svg(source)?;
        return Ok("foreign_image".into());
    }
    // FFprobe's demuxer/decoder inspection covers containers and codecs without
    // trusting the filename. It does not execute the selected file.
    let info = run_tool("ffprobe",&["-v".into(),"error".into(),"-show_entries".into(),"format=format_name:format_tags=major_brand:stream=codec_type,codec_name".into(),"-of".into(),"json".into(),s(source)],dir,30)
        .map_err(|_| "This file cannot be opened by the bundled decoders (or is damaged/protected). Export a photo as JPG/PNG, or a video as H.264/AAC MP4.".to_owned())?;
    let probe: serde_json::Value =
        serde_json::from_str(&info).map_err(|_| "Cannot identify this media file.")?;
    let streams = probe["streams"]
        .as_array()
        .ok_or("This file has no playable streams.")?;
    let format = probe["format"]["format_name"].as_str().unwrap_or("");
    let brand = probe["format"]["tags"]["major_brand"]
        .as_str()
        .unwrap_or("")
        .trim();
    if matches!(
        brand,
        "heic" | "heix" | "hevc" | "hevx" | "mif1" | "msf1" | "avif" | "avis"
    ) {
        return Ok("foreign_image".into());
    }
    if format.contains("svg") {
        safe_svg(source)?;
    }
    if format
        .split(',')
        .any(|f| f.ends_with("_pipe") || matches!(f, "image2" | "ico" | "gif"))
    {
        return Ok("foreign_image".into());
    }
    if streams.iter().any(|s| s["codec_type"] == "video") {
        return Ok(if matches!(extension, "mp4" | "webm") {
            extension
        } else {
            "foreign_video"
        }
        .into());
    }
    if streams.iter().any(|s| s["codec_type"] == "audio") {
        return Ok(if matches!(extension, "mp3" | "wav") {
            extension
        } else {
            "foreign_audio"
        }
        .into());
    }
    // Keep an unsupported item out of the live path, with operator guidance.
    Err("No picture or video decoder is available for this file. Export it as JPG/PNG or H.264/AAC MP4.".into())
}

#[cfg(test)]
pub fn prepare(path: &str, cache: &Path, quality: u32, options: Options) -> MediaItem {
    prepare_with_converter(path, cache, quality, options, "auto")
}
pub fn prepare_with_converter(
    path: &str,
    cache: &Path,
    quality: u32,
    options: Options,
    converter: &str,
) -> MediaItem {
    let name = Path::new(path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let mut item = MediaItem {
        raster_version: 2,
        id: uuid::Uuid::new_v4().to_string(),
        name,
        path: path.into(),
        kind: "image".into(),
        pages: vec![],
        page_thumbnails: vec![],
        thumbnail: String::new(),
        options,
        error: None,
    };
    if let Err(e) = prepare_inner(&mut item, cache, quality.clamp(1280, 3840), converter) {
        item.error = Some(e);
    }
    item
}
fn prepare_inner(
    item: &mut MediaItem,
    cache: &Path,
    quality: u32,
    converter: &str,
) -> Result<(), String> {
    let source = dunce::canonicalize(Path::new(&item.path))
        .map_err(|e| format!("File cannot be opened: {e}"))?;
    if !source.is_file() {
        return Err("Choose a file, not a folder.".into());
    }
    item.path = s(&source);
    let ext = source
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let mut header = [0u8; 8];
    let count = fs::File::open(&source)
        .map_err(|e| e.to_string())?
        .read(&mut header)
        .map_err(|e| e.to_string())?;
    if ext == "ppt" && (count < 8 || header != [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        return Err("This is not a valid legacy PowerPoint file.".into());
    }
    if ext == "pptx" && (count < 4 || header[..4] != [0x50, 0x4B, 0x03, 0x04]) {
        return Err("This is not a valid PowerPoint presentation.".into());
    }
    let converter = match converter {
        "powerpoint" => "powerpoint",
        "libreoffice" => "libreoffice",
        _ => "auto",
    };
    let converter_cache = cache.join(converter);
    let dir = cache_dir(&source, &converter_cache, quality)?;
    let manifest = dir.join("prepared.json");
    if let Ok(data) = fs::read_to_string(&manifest) {
        if let Ok(old) = serde_json::from_str::<MediaItem>(&data) {
            if !old.pages.is_empty() && old.pages.iter().all(|p| Path::new(p).is_file()) {
                item.kind = old.kind;
                item.pages = old.pages;
                item.page_thumbnails = old.page_thumbnails;
                item.thumbnail = old.thumbnail;
                return Ok(());
            }
        }
    }
    let detected = detect_kind(&source, &dir, &ext)?;
    match detected.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "still_image" => {
            let thumb = dir.join("thumb.jpg");
            thumbnail(&source, &thumb)?;
            // Browsers differ on BMP and EXIF orientation. Normalize still
            // photos once, off the UI thread, without touching the original.
            if matches!(detected.as_str(), "gif" | "png" | "webp") {
                item.pages.push(s(&source));
            } else {
                let page = dir.join("photo.png");
                let mut reader = image::ImageReader::open(&source).map_err(|e| e.to_string())?.with_guessed_format().map_err(|e| e.to_string())?;
                let mut limits = image::Limits::default();
                limits.max_alloc = Some(512 * 1024 * 1024);
                reader.limits(limits);
                let mut decoder = reader.into_decoder().map_err(|e| format!("Picture is too large or unsupported: {e}. Export it as a smaller JPG or PNG."))?;
                use image::ImageDecoder;
                let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
                let mut photo = image::DynamicImage::from_decoder(decoder).map_err(|e| format!("Cannot open picture: {e}. Export it as a smaller JPG or PNG."))?;
                photo.apply_orientation(orientation);
                // A bounded 8K working raster keeps huge phone panoramas usable;
                // native-size mode uses this prepared picture.
                if photo.width().max(photo.height()) > 8192 { photo = photo.resize(8192,8192,image::imageops::FilterType::Lanczos3); }
                photo.save(&page).map_err(|e| e.to_string())?;
                thumbnail(&page,&thumb)?;
                item.pages.push(s(&page));
            }
            item.page_thumbnails.push(s(&thumb));
            item.thumbnail = s(&thumb);
        }
        "raw_preview" => {
            let page = dir.join("raw-preview.jpg");
            let thumb = dir.join("thumb.jpg");
            thumbnail(&page,&thumb)?;
            item.pages.push(s(&page)); item.page_thumbnails.push(s(&thumb)); item.thumbnail=s(&thumb);
        }
        "heic" | "heif" | "foreign_image" => {
            let page = dir.join("photo.png");
            run_tool("ffmpeg",&["-y".into(),"-v".into(),"error".into(),"-i".into(),s(&source),"-frames:v".into(),"1".into(),s(&page)],&dir,120)
                .map_err(|_| "This picture cannot be opened by the bundled converter. HEIC/HEIF, camera RAW and specialist formats may need exporting as JPG or PNG first. The current hall picture is unchanged.".to_owned())?;
            let thumb = dir.join("thumb.jpg"); thumbnail(&page,&thumb)?;
            item.pages.push(s(&page)); item.page_thumbnails.push(s(&thumb)); item.thumbnail=s(&thumb);
        }
        "pdf" | "pptx" | "ppt" => {
            item.kind = "document".into();
            let pdf = if ext == "pdf" {
                source.clone()
            } else {
                let p = dir
                    .join(source.file_stem().unwrap_or_default())
                    .with_extension("pdf");
                let mut converted = false;
                #[cfg(windows)]
                if converter != "libreoffice" {
                    match powerpoint_pdf(&source, &p, &dir) {
                        Ok(()) => converted = true,
                        Err(e) if converter == "powerpoint" => return Err(e),
                        Err(_) => {}
                    }
                }
                #[cfg(not(windows))]
                if converter == "powerpoint" {
                    return Err(
                        "Microsoft PowerPoint conversion is available only on Windows.".into(),
                    );
                }
                if !converted {
                    if executable("libreoffice").is_none() {
                        return Err("PowerPoint could not convert this deck and LibreOffice is not available. The EARLY edition does not include LibreOffice: install Microsoft PowerPoint, use the full offline edition, or export the slides as PDF.".into());
                    }
                    let profile = dir.join("office-profile");
                    run_tool(
                        "libreoffice",
                        &[
                            format!("-env:UserInstallation={}", file_uri(&profile)),
                            "--headless".into(),
                            "--convert-to".into(),
                            "pdf:impress_pdf_Export".into(),
                            "--outdir".into(),
                            s(&dir),
                            s(&source),
                        ],
                        &dir,
                        180,
                    )?;
                    converted = p.is_file();
                }
                if !converted {
                    return Err(
                        "No slides were created. Try another converter or export this deck as PDF."
                            .into(),
                    );
                }
                p
            };
            let info = run_tool("pdfinfo", &[s(&pdf)], &dir, 20)?;
            let pages: usize = info
                .lines()
                .find_map(|l| l.strip_prefix("Pages:").and_then(|v| v.trim().parse().ok()))
                .unwrap_or(0);
            if pages == 0 || pages > 5000 {
                return Err("PDF must contain between 1 and 5000 pages.".into());
            }
            // Read every page: PDFs may mix sizes and rotations. Independent,
            // rounded raster bounds avoid Poppler's ceil-created pale extra row.
            let geometry = run_tool(
                "pdfinfo",
                &[
                    "-f".into(),
                    "1".into(),
                    "-l".into(),
                    pages.to_string(),
                    s(&pdf),
                ],
                &dir,
                20,
            )?;
            let sizes = page_bounds(&geometry, pages, quality)?;
            for (index, (width, height)) in sizes.into_iter().enumerate() {
                let page = (index + 1).to_string();
                run_tool(
                    "pdftoppm",
                    &[
                        "-jpeg".into(),
                        "-jpegopt".into(),
                        "quality=92".into(),
                        "-f".into(),
                        page.clone(),
                        "-l".into(),
                        page,
                        "-singlefile".into(),
                        "-scale-to-x".into(),
                        width.to_string(),
                        "-scale-to-y".into(),
                        height.to_string(),
                        s(&pdf),
                        s(&dir.join(format!("page-{}", index + 1))),
                    ],
                    &dir,
                    60,
                )?;
            }
            let mut paths: Vec<PathBuf> = fs::read_dir(&dir)
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .map(|e| e.path())
                .filter(|p| {
                    p.file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .starts_with("page-")
                        && p.extension().is_some_and(|e| e == "jpg")
                })
                .collect();
            paths.sort_by_key(|p| {
                p.file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .rsplit('-')
                    .next()
                    .unwrap_or("0")
                    .parse::<usize>()
                    .unwrap_or(0)
            });
            if paths.len() != pages {
                return Err(
                    "Not all pages could be prepared. Try saving the document as a new PDF.".into(),
                );
            }
            for (i, path) in paths.iter().enumerate() {
                let thumb = dir.join(format!("thumb-{i}.jpg"));
                thumbnail(path, &thumb)?;
                item.page_thumbnails.push(s(&thumb));
                item.pages.push(s(path));
            }
            item.thumbnail = item.page_thumbnails[0].clone();
        }
        "mp4" | "webm" | "mov" | "mkv" | "avi" | "mp3" | "wav" | "foreign_video" | "foreign_audio" => {
            let is_video = matches!(detected.as_str(), "mp4" | "webm" | "mov" | "mkv" | "avi" | "foreign_video");
            item.kind = if is_video { "video" } else { "audio" }.into();
            let info = run_tool(
                "ffprobe",
                &[
                    "-v".into(),
                    "error".into(),
                    "-show_entries".into(),
                    "stream=codec_type,codec_name".into(),
                    "-of".into(),
                    "json".into(),
                    s(&source),
                ],
                &dir,
                30,
            )?;
            let probe: serde_json::Value = serde_json::from_str(&info).map_err(|_| "Cannot read media details.")?;
            let streams = probe["streams"].as_array().ok_or("No playable media streams.")?;
            if !streams.iter().any(|s| s["codec_type"] == if is_video { "video" } else { "audio" }) {
                return Err("This file has no playable picture or sound stream.".into());
            }
            let mut playback = source.clone();
            let compatible = streams.iter().all(|s| match s["codec_type"].as_str() {
                Some("video") => matches!(s["codec_name"].as_str(),Some("h264"|"vp8"|"vp9")),
                Some("audio") => matches!(s["codec_name"].as_str(),Some("aac"|"mp3"|"opus"|"vorbis")),
                _ => true,
            });
            if is_video && (!matches!(ext.as_str(),"mp4"|"webm") || !compatible) {
                playback = dir.join("playback.webm");
                // LGPL libvpx/vorbis, never x264/x265. Two threads bound import
                // CPU pressure; conversion is already on spawn_blocking.
                run_tool("ffmpeg",&[
                    "-y".into(),"-v".into(),"error".into(),"-i".into(),s(&source),
                    "-map".into(),"0:v:0".into(),"-map".into(),"0:a:0?".into(),
                    "-c:v".into(),"libvpx".into(),"-crf".into(),"10".into(),
                    "-b:v".into(),"0".into(),"-deadline".into(),"good".into(),
                    "-cpu-used".into(),"4".into(),"-threads".into(),"2".into(),
                    "-pix_fmt".into(),"yuv420p".into(),
                    "-vf".into(),"scale=ceil(iw/2)*2:ceil(ih/2)*2".into(),
                    "-c:a".into(),"libvorbis".into(),"-q:a".into(),"5".into(),
                    s(&playback)
                ],&dir,3600).map_err(|_| "This video could not be prepared. Export it as MP4 (H.264 picture / AAC sound), then add that file. The current hall picture is unchanged.".to_owned())?;
            }
            item.pages.push(s(&playback));
            if is_video {
                let thumb = dir.join("thumb.jpg");
                let _ = run_tool(
                    "ffmpeg",
                    &[
                        "-y".into(),
                        "-v".into(),
                        "error".into(),
                        "-i".into(),
                        s(&source),
                        "-frames:v".into(),
                        "1".into(),
                        "-vf".into(),
                        "scale=480:-2".into(),
                        s(&thumb),
                    ],
                    &dir,
                    30,
                );
                if thumb.is_file() {
                    item.thumbnail = s(&thumb);
                    item.page_thumbnails.push(s(&thumb));
                }
            }
        }
        _ => {
            return Err(
                "Unsupported file. Add a photo (JPG, PNG, WebP, GIF, BMP), PDF/PowerPoint, video (MP4, WebM, MOV, MKV, AVI), or MP3/WAV. Export unsupported phone photos as JPG."
                    .into(),
            )
        }
    }
    fs::write(
        &manifest,
        serde_json::to_vec(item).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
fn file_uri(p: &Path) -> String {
    // LibreOffice expects a URI, including percent-encoded spaces and non-ASCII bytes.
    let normalized = p.to_string_lossy().replace('\\', "/");
    let mut out = if normalized.starts_with('/') {
        "file://".to_string()
    } else {
        "file:///".to_string()
    };
    for b in normalized.bytes() {
        if b.is_ascii_alphanumeric() || b"/:-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}
#[cfg(windows)]
fn powerpoint_pdf(source: &Path, dest: &Path, dir: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let out = fs::File::create(dir.join("powerpoint.stdout")).map_err(|e| e.to_string())?;
    let errpath = dir.join("powerpoint.stderr");
    let err = fs::File::create(&errpath).map_err(|e| e.to_string())?;
    let mut child = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-STA",
            "-Command",
            include_str!("powerpoint.ps1"),
        ])
        .env("HALL_INPUT", source)
        .env("HALL_OUTPUT", dest)
        .creation_flags(0x08000000)
        .stdout(Stdio::from(out))
        .stderr(Stdio::from(err))
        .spawn()
        .map_err(|e| format!("PowerPoint: {e}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) if status.success() && dest.is_file() => return Ok(()),
            Some(_) => {
                return Err(format!(
                    "PowerPoint could not convert this deck: {}. Try LibreOffice in Settings.",
                    fs::read_to_string(&errpath)
                        .unwrap_or_default()
                        .chars()
                        .take(250)
                        .collect::<String>()
                ))
            }
            None if start.elapsed() > Duration::from_secs(180) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("PowerPoint timed out. Close its dialog and try LibreOffice.".into());
            }
            _ => thread::sleep(Duration::from_millis(40)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn svg_rejects_scripts_styles_external_resources_and_dtds() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("drawing.svg");
        for svg in [
            "<svg><script>alert(1)</script></svg>",
            "<svg><image href='file:///secret'/></svg>",
            "<svg><rect style='fill:url(https://example.com)'/></svg>",
            "<!DOCTYPE svg [<!ENTITY e SYSTEM 'file:///secret'>]><svg>&e;</svg>",
        ] {
            fs::write(&p, svg).unwrap();
            assert!(safe_svg(&p).is_err());
        }
        fs::write(
            &p,
            "<svg width='20' height='20'><rect width='20' height='20' fill='red'/></svg>",
        )
        .unwrap();
        assert!(safe_svg(&p).is_ok());
    }
    #[test]
    fn filename_does_not_gate_real_picture_content() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("picture.anything");
        image::RgbImage::new(10, 10)
            .save_with_format(&p, image::ImageFormat::Png)
            .unwrap();
        let prepared = prepare(&s(&p), t.path(), 1280, Options::default());
        assert!(prepared.error.is_none(), "{:?}", prepared.error);
        assert_eq!(prepared.kind, "image");
    }
    #[test]
    fn mixed_page_bounds_round_and_rotate_without_an_extra_row() {
        let info = "Page 1 size: 959.981 x 540 pts\nPage 1 rot: 0\nPage 2 size: 540 x 959.981 pts\nPage 2 rot: 90\nPage 3 size: 540 x 959.981 pts\nPage 3 rot: 0";
        assert_eq!(
            page_bounds(info, 3, 2560).unwrap(),
            vec![(2560, 1440), (2560, 1440), (1440, 2560)]
        );
        assert!(page_bounds("Page 1 size: NaN x 0 pts", 1, 2560).is_err());
    }
    #[test]
    fn old_saved_document_cache_is_refreshed_once_preserving_identity() {
        let t = tempfile::tempdir().unwrap();
        let mut session = serde_json::json!({"items":[{"id":"saved","kind":"document","path":"missing.pdf","pages":["old.jpg"],"options":Options::default()}],"settings":{},"live":{"page":3}});
        assert!(refresh_documents(&mut session, t.path()));
        assert_eq!(session["items"][0]["id"], "saved");
        assert_eq!(session["items"][0]["rasterVersion"], 2);
        assert!(session["items"][0]["pages"].as_array().unwrap().is_empty());
        assert!(session["items"][0]["error"].is_string());
        assert_eq!(session["live"]["page"], 3);
        assert!(!refresh_documents(&mut session, t.path()));
    }
    #[test]
    fn fractional_pdf_rasters_have_no_white_edge_and_keep_rotation() {
        if std::env::var("HALL_FIXTURES").is_err() {
            return;
        }
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("fractional mixed.pdf");
        // Minimal valid PDF with exact green, full-bleed page fills.
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>".to_owned(),
        ];
        for (w, h, rot, content) in [
            (959.981, 540.0, 0, 4),
            (540.0, 959.981, 90, 6),
            (540.0, 959.981, 0, 8),
        ] {
            objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Rotate {rot} /Resources << >> /Contents {content} 0 R >>"));
            let stream = format!("0 0.5 0 rg 0 0 {w} {h} re f\n");
            objects.push(format!(
                "<< /Length {} >>\nstream\n{}endstream",
                stream.len(),
                stream
            ));
        }
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = vec![0];
        for (i, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, object));
        }
        let xref = pdf.len();
        pdf.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
        for offset in offsets.iter().skip(1) {
            pdf.push_str(&format!("{offset:010} 00000 n \n"));
        }
        pdf.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        ));
        fs::write(&path, pdf).unwrap();
        let result = prepare(&s(&path), t.path(), 2560, Options::default());
        assert!(result.error.is_none(), "{:?}", result.error);
        for (i, (w, h)) in [(2560, 1440), (2560, 1440), (1440, 2560)]
            .into_iter()
            .enumerate()
        {
            let image = image::open(&result.pages[i]).unwrap().to_rgb8();
            assert_eq!(image.dimensions(), (w, h));
            for (x, y) in [(0, h / 2), (w - 1, h / 2), (w / 2, 0), (w / 2, h - 1)] {
                let pixel = image.get_pixel(x, y).0;
                assert!(
                    pixel[0] < 15 && pixel[1] > 100 && pixel[1] < 150 && pixel[2] < 15,
                    "edge {i} {x},{y}: {pixel:?}"
                );
            }
        }
    }
    #[test]
    fn rejects_missing_and_unknown() {
        let t = tempfile::tempdir().unwrap();
        assert!(
            prepare("/no/such/file.pdf", t.path(), 1920, Options::default())
                .error
                .is_some()
        );
        let p = t.path().join("bad.exe");
        fs::write(&p, b"test").unwrap();
        assert!(prepare(&s(&p), t.path(), 1920, Options::default())
            .error
            .unwrap()
            .contains("Export"));
    }
    #[test]
    fn broken_image_is_operator_error() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("bad.png");
        fs::write(&p, b"broken").unwrap();
        assert!(prepare(&s(&p), t.path(), 1920, Options::default())
            .error
            .is_some());
    }
    #[test]
    fn rejects_mislabelled_powerpoint_text() {
        let t = tempfile::tempdir().unwrap();
        for ext in ["ppt", "pptx"] {
            let p = t.path().join(format!("looks-like-slides.{ext}"));
            fs::write(&p, b"ordinary text").unwrap();
            let item = prepare(&s(&p), t.path(), 1280, Options::default());
            assert!(item.error.is_some());
        }
    }
    #[test]
    fn spaced_unicode_uri() {
        assert_eq!(
            file_uri(Path::new("/tmp/Hall Presenter/қ")),
            "file:///tmp/Hall%20Presenter/%D2%9B"
        );
    }
    #[test]
    fn real_image_cache_and_original_unchanged() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path().join("my picture.png");
        image::RgbImage::new(1920, 1080).save(&p).unwrap();
        let before = fs::read(&p).unwrap();
        let a = prepare(&s(&p), &t.path().join("cache"), 1920, Options::default());
        assert!(a.error.is_none());
        assert_eq!(a.pages.len(), 1);
        assert_eq!(a.pages[0], s(&p));
        assert!(Path::new(&a.thumbnail).is_file());
        let b = prepare(&s(&p), &t.path().join("cache"), 1920, Options::default());
        assert_eq!(a.pages, b.pages);
        assert_ne!(a.id, b.id);
        assert_eq!(fs::read(&p).unwrap(), before);
    }
    #[test]
    fn all_fixture_formats_and_broken_files() {
        let Ok(root) = std::env::var("HALL_FIXTURES") else {
            return;
        };
        let t = tempfile::tempdir().unwrap();
        for ext in [
            "jpg", "png", "webp", "gif", "pdf", "pptx", "ppt", "mp4", "webm", "mp3", "wav",
        ] {
            let basename = match ext {
                "jpg" => "welcome.jpg",
                "png" => "transparency.png",
                "webp" => "break.webp",
                "gif" => "seating-animation.gif",
                "pdf" => "forum-handout.pdf",
                "pptx" => "forum-slides.pptx",
                "ppt" => "forum-slides.ppt",
                "mp4" => "welcome-motion.mp4",
                "webm" => "welcome-motion.webm",
                "mp3" => "quiet-tone.mp3",
                _ => "quiet-tone.wav",
            };
            let p = Path::new(&root).join("valid").join(basename);
            let a = prepare(&s(&p), t.path(), 1280, Options::default());
            assert!(a.error.is_none(), "{ext}: {:?}", a.error);
            assert!(!a.pages.is_empty(), "{ext}");
            println!("VALID {ext}: {} prepared pages", a.pages.len());
            if ext == "pptx" || ext == "ppt" {
                let dimensions = image::image_dimensions(&a.pages[0]).unwrap();
                assert_eq!(
                    dimensions,
                    (1280, 720),
                    "slide must not gain an extra raster row"
                );
            }
            let bad = t.path().join(format!("broken.{ext}"));
            fs::write(&bad, b"This is not media").unwrap();
            assert!(
                prepare(&s(&bad), t.path(), 1280, Options::default())
                    .error
                    .is_some(),
                "broken {ext}"
            );
        }
    }
}
