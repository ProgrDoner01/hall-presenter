# Hall Presenter

An offline **Rust / Tauri 2** desktop program for a hall: an operator desk on one monitor, a clean borderless presentation on another.

The printable one-page [operator guide](docs/Hall-Presenter-Guide.pdf) is included; its editable offline HTML and font licences are alongside it.

## Windows USB setup

Target: **64-bit Windows 10 / 11**. Run the supplied `Hall-Presenter-0.1.0-x64-setup.exe` from a USB stick. Installation is for the current user under LocalAppData and does not request administrator elevation. Setup includes the WebView2 runtime and local document converters so an internet connection is not required during installation or use. The file is unsigned; your organisation's application-control policy may require IT approval. The program cannot override that policy.

Keep this project folder in `Documents\Hall Presenter` if you want; paths with spaces are supported. Nothing here was copied onto your PC remotely. The Windows installer is a build artifact; see the release validation document for exactly which host/tests have actually run. A setup built on Linux is **not** proof that installation has been tested on real Windows.

1. In Windows Display Settings choose **Extend**, not Duplicate.
2. Start the app on the operator monitor. Settings → Screens → identify displays → select the hall screen.
3. Add files; click a file/page to **preview** without changing the hall. **Show** sends it.
4. **Next / Back** change the hall directly. **B** black, **L** logo, **F** freeze. Shortcuts are configurable.
5. The hall window stays above its display taskbar without changing Windows taskbar settings. Black is edge-to-edge; turn the hall screen off to release that display. It never opens on the control display during normal use.
6. Set volume low before checking sound. Audio output is a system setting where the webview cannot select a device.

### Files and converters

JPG/JPEG, PNG, WebP, GIF; PDF, PPTX, PPT; MP4, WebM; MP3, WAV. PowerPoint decks become still pages with no animation. **Auto** tries installed Microsoft PowerPoint first on Windows, then the bundled LibreOffice converter. You can force either converter in Settings. Microsoft PowerPoint is not included and is not required. PowerPoint automation disables macros and opens the source read-only. It closes its own presentation, and does not intentionally quit a previously running PowerPoint session.

LibreOffice may render fonts, effects or layouts differently from Microsoft PowerPoint. **Exact PowerPoint equivalence is not promised for LibreOffice imports.** Check slides before the event. PDF uses bundled Poppler rather than the initially planned PDFium adapter. Video/audio playback ultimately depends on WebView2 / Windows codec support; Windows N/KN may require Microsoft's Media Feature Pack. Bundled FFmpeg validates files; it does not install system playback codecs.

## Build from source on Windows

The first source build needs internet and build tools. The resulting setup is intended for offline use. Use a developer machine with Rust stable, Microsoft Visual Studio 2022 C++ Build Tools + Windows SDK, Node.js 22, PowerShell and 7-Zip. The developer prerequisites may need administrator installation; the **finished setup does not**.

```powershell
Set-Location "$HOME\Documents\Hall Presenter"
.\scripts\prepare-windows-resources.ps1
.\scripts\build-windows.ps1 -SkipPrepare
```

If PowerShell policy prevents local scripts, follow your organisation's normal signed-script / trusted-file policy. Do not weaken a managed policy. Build output is under `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis`.

The explicitly limited EARLY edition is built separately with `.\scripts\build-windows-early.ps1` after resource preparation. It omits LibreOffice; PPT/PPTX then needs installed Microsoft PowerPoint or a separate LibreOffice installation. PDF and image/media support is retained. The early workflow publishes a private prerelease even when a smoke check fails, retaining the red result; it is not the fully validated release.

The resource-preparation script downloads versioned redistributable tools/runtime from their upstream projects and preserves notices. Resource binaries are deliberately not committed to Git. The source archive includes the preparation scripts, full application source, lockfile, original synthetic test media and licences; build output is excluded.

`.github/workflows/windows.yml` compiles the setup, runs Rust checks and tests, and exercises the actual Windows converter binaries on a **Windows Server 2022 runner**. This workflow must be run after publishing the project to GitHub; its presence does not imply it has already passed, nor does Server 2022 establish compatibility with every Windows 10/11 PC.

## Source / state / tests

* `src-tauri/src/media.rs`: media validation, thumbnails and document preparation; argument vectors rather than shell interpolation; original files remain read-only; timeouts.
* `src-tauri/src/powerpoint.ps1`: compiled-in PowerPoint COM conversion.
* `src-tauri/src/storage.rs`: validated sessions, flushed temporary writes, atomic replace and last-valid backup.
* `src-tauri/src/main.rs`: native dialogs, monitor placement/watch, events and keep-awake adapter.
* `ui/`: offline HTML/CSS/JavaScript control and hall windows. No Node frontend build or network assets.
* `tests/fixtures/`: every requested format, deliberately broken files and a 200-page PDF. These are synthetic, not private documents.

```powershell
$env:HALL_FIXTURES = "$PWD\tests\fixtures"
$env:PATH = "$PWD\src-tauri\resources\windows;$PWD\src-tauri\resources\windows\bin;$PWD\src-tauri\resources\windows\LibreOffice\program;$env:PATH"
Push-Location src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked -- --nocapture
Pop-Location
npm ci
npx playwright install chromium
npm test
npm run test:browser
node --check ui/app.js
.\tests\windows-smoke.ps1 -Executable .\src-tauri\target\x86_64-pc-windows-msvc\release\hall-presenter.exe
```

`hall-presenter.exe --diagnostics` prints tool availability. `--check-media "C:\path with spaces\slides.pptx"` prepares through the real converter path without opening the UI and exits 1 for a broken file. `HALL_TEST_CACHE` overrides its cache location; `HALL_QUALITY=3840` selects 4K preparation.

Session/cache live under Tauri's `org.hallpresenter.desktop` app-data directory (on Windows under the user's AppData). Crash recovery restores playlist and live position. Exported playlists contain **paths, not copies of originals**; keep originals at those paths or copy them separately. Missing cached pages are re-prepared on import. Clear-unused-cache retains currently referenced pages. Disconnect watch polls every two seconds; real hardware/compositor behavior needs validation.

The explicit developer-only command-line flag `--diagnostic-allow-control-screen` permits the native hall-window regression on a single-display Windows CI runner. Do not use it at an event: normal launch refuses to cover the control screen. The regression invokes the same Rust commands and real WebView2 windows; an overlapping-window test is not proof of extended-display placement.

No account, telemetry, CDN or runtime network endpoint. Project source MIT. Bundled tools and fonts retain their upstream licences; see THIRD-PARTY-NOTICES. Physical screen unplug/reconnect, end-to-end sound, under-100ms prepared-page timing, exact Office fidelity, standard-user offline setup, unknown old hardware, and the four-hour running test must not be inferred from unit tests.
