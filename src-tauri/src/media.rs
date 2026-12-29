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
    image::open(path)
        .map_err(|e| format!("Broken or unsupported image: {e}"))?
        .thumbnail(480, 270)
        .to_rgb8()
        .save(dest)
        .map_err(|e| e.to_string())
}
fn cache_dir(path: &Path, cache: &Path, quality: u32) -> Result<PathBuf, String> {
    let meta = path.metadata().map_err(|e| e.to_string())?;
    let mut hash = DefaultHasher::new();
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
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" => {
            let thumb = dir.join("thumb.jpg");
            thumbnail(&source, &thumb)?;
            item.pages.push(s(&source));
            item.page_thumbnails.push(s(&thumb));
            item.thumbnail = s(&thumb);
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
            run_tool(
                "pdftoppm",
                &[
                    "-jpeg".into(),
                    "-jpegopt".into(),
                    "quality=92".into(),
                    "-scale-to".into(),
                    quality.to_string(),
                    s(&pdf),
                    s(&dir.join("page")),
                ],
                &dir,
                600,
            )?;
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
        "mp4" | "webm" | "mp3" | "wav" => {
            let is_video = ext == "mp4" || ext == "webm";
            item.kind = if is_video { "video" } else { "audio" }.into();
            let info = run_tool(
                "ffprobe",
                &[
                    "-v".into(),
                    "error".into(),
                    "-show_entries".into(),
                    "stream=codec_type".into(),
                    "-of".into(),
                    "csv=p=0".into(),
                    s(&source),
                ],
                &dir,
                30,
            )?;
            if !info
                .lines()
                .any(|l| l.trim() == if is_video { "video" } else { "audio" })
            {
                return Err(format!(
                    "This file contains no {} stream.",
                    if is_video { "video" } else { "audio" }
                ));
            }
            item.pages.push(s(&source));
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
                "Unsupported file. Add JPG, PNG, WebP, GIF, PDF, PPTX, PPT, MP4, WebM, MP3 or WAV."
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
            .contains("Unsupported"));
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
