# Hall Presenter offline fixtures

Original, synthetic event media. No downloads or external content are needed to use these files.

- `valid/`: images, a looping 5-frame GIF, 6-page PDF, **200-page PDF**, 4-slide PPTX and legacy PPT, 6-second MP4/WebM with quiet audio, and 4-second MP3/WAV.
- `broken/`: deliberately invalid containers for **each** requested extension. These are text bytes with media extensions, not malformed exploit samples. Import should warn only the operator and leave the hall unchanged.
- `fixture-manifest.json`: per-file SHA-256, sizes, media metadata, decoder validation and expected application behavior.
- `evidence/generation-validation.json`: actual generator command results, exit codes and conversion/decoder output.
- `evidence/*.png`: first/last PDF pages and PowerPoint conversion sample renders.

## Regenerate on Linux

Install LibreOffice Impress, Poppler utilities and FFmpeg. With `uv`:

```sh
uv run --with pillow --with reportlab --with python-pptx --with pypdf python generate_fixtures.py
```

The supplied files were generated and structurally validated on an independent worker. Validation covers image-frame decoding, PDF page counts and first/last rasterization, PPT/PPTX conversion to four PDF pages, audio/video metadata and full-stream decoding. Broken PowerPoint checks use container signatures because LibreOffice may heuristically treat invalid text as another office format.

**Not app acceptance evidence:** these checks do not run Hall Presenter, certify browser/system codec availability, establish exact PowerPoint rendering, measure latency, or cover a 4-hour soak or screen reconnect. Those remain separate application/hardware checks.

## Suggested manual import sequence

Start with hall output black; import each valid file, verify its preview, then Show. On the 200-page PDF inspect pages 1, 100 and 200, then Next/Back. Test the transparent PNG against more than one background. Check GIF frame behavior, video motion and low-volume sound. Import broken files while other content is live; confirm an operator-only error and unchanged hall output. Keep volume low: audio files are short synthetic tones.
