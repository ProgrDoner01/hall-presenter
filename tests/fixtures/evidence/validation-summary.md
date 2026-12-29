# Fixture generation evidence

Generation and structural validation completed on an independent Linux worker.

- **12 valid files**: all 11 requested extensions, plus a second PDF containing exactly **200 pages**.
- **11 broken files**: one deliberately invalid container per extension.
- Total media fixture size: **1,800,298 bytes**; generated files are original synthetic event/demo content.
- Image validation: Pillow loaded every frame; GIF has five animation frames.
- PDFs: pypdf asserted 6 and 200 pages; `pdfinfo` read both; Poppler rasterized first and last pages.
- PowerPoint: LibreOffice generated the legacy PPT from the source PPTX, then independently converted both files to four-page PDFs; Poppler rasterized slide 3 from each conversion.
- Audio/video: `ffprobe` checked stream metadata and duration; FFmpeg decoded all streams to completion with `-xerror`. MP4 uses H.264/AAC, WebM uses VP9/Opus, MP3 uses MP3, WAV uses PCM.
- Broken files: image and media decoders, `pdfinfo`, or PowerPoint binary/ZIP container checks rejected invalid data. Container checks are used for broken PowerPoint because LibreOffice may heuristically interpret text as a different office format.
- A separate MP4 frame-hash check found **8 distinct decoded video-frame hashes**, confirming the small moving indicator is not completely static.

Tool versions: LibreOffice 7.4.7.2; FFmpeg 5.1.9-0+deb12u1; Python 3.14.11.

Machine-readable commands, exit codes and tool output: `generation-validation.json`. Per-file hashes, sizes, metadata and expected app behavior: `../fixture-manifest.json`.

**Scope:** fixture correctness and decoder/converter behavior only. Hall Presenter itself was not run by this generator. This does not validate WebKit/GStreamer codec availability, exact PowerPoint rendering, screen reconnect, latency, memory growth, a four-hour soak or overall release readiness.
