## 7-Zip extraction helper
Setup uses the official 7-Zip Extra 25.01 x64 `7za.exe`, under LGPL-2.1-or-later. Its complete licence and documentation are in `tools/licenses/7-Zip`. Source: https://www.7-zip.org/ (25.01 source archive). The pinned upstream archive and SHA256 are in WINDOWS-DEPENDENCIES.json.

# Bundled Windows third-party software

Hall Presenter invokes the following unmodified external programs as separate
processes. Their licenses remain in force independently of Hall Presenter's MIT
license. The full archive-provided licenses and notices are retained under
`tools/LibreOffice`, `tools/licenses`, and `tools/share/poppler`.

Supplementary upstream dependency license texts and their original download
URLs/SHA256 values are retained in `tools/licenses/windows-licenses/`.
`DLL-INVENTORY.json` identifies exact binary SHA256s, PE architectures, embedded
file versions and copyright strings (some upstream DLLs do not embed a version).
Generic upstream license texts do not replace archive-specific notices.

| Component | Exact version | Origin | License |
| --- | --- | --- | --- |
| LibreOffice x86-64 | 26.8.4.1, build 5c56e20be6e87f32decd2f2b2a1193561a2fb49b | The Document Foundation: https://download.documentfoundation.org/libreoffice/stable/26.8.4/win/x86_64/LibreOffice_26.8.4_Win_x86-64.msi | MPL-2.0; included components have their own terms in `LibreOffice/LICENSE.html` and `license.txt` |
| Poppler for Windows x86-64 | 26.09.0-0 | https://github.com/oschwartz10612/poppler-windows/releases/tag/v26.09.0-0 (packages conda-forge binaries; not an upstream Poppler Windows release) | Poppler GPL-2.0-or-later; associated libraries retain their respective licenses |
| Poppler data | 0.4.12 | https://poppler.freedesktop.org/ | Adobe data license and GPL-2.0/GPL-3.0 as indicated in `share/poppler/COPYING*` |
| FFmpeg / FFprobe x86-64 LGPL shared | N-131092-gd54a7f7220, autobuild-2026-12-29-12-42 | https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/tag/autobuild-2026-12-29-12-42 | LGPL-3.0-or-later (`licenses/FFmpeg/LICENSE.txt`), built with --enable-version3; shared libraries remain replaceable; not the GPL/nonfree build |
| Microsoft Visual C++ runtime DLLs (Poppler) | 14.51.36247.0 | Microsoft, redistributed with conda-forge package | Microsoft Visual Studio redistributable terms; app-local deployment only |
| Microsoft Visual C++ runtime DLLs (LibreOffice) | 14.51.36247.0, x64 DLLs copied from pinned Poppler archive | Microsoft, redistributed with conda-forge package | Microsoft Visual Studio redistributable terms; app-local deployment only |
| Microsoft Edge WebView2 Evergreen x64 runtime | Exact downloaded installer identified by SHA256 in build handoff; Tauri-managed evergreen release | https://developer.microsoft.com/microsoft-edge/webview2/ | Microsoft Edge WebView2 Runtime distribution terms; included installer presents its terms |
| Tauri / Tauri CLI | Rust versions pinned in Cargo.lock; CLI 2.13.1 | https://github.com/tauri-apps/tauri | MIT OR Apache-2.0 |
| NSIS installer framework | Build host NSIS 3.08 | https://nsis.sourceforge.io/ | zlib/libpng license, with plugin-specific terms |

## Source availability and redistribution

LibreOffice source for this release: https://download.documentfoundation.org/libreoffice/src/26.8.4/

Poppler source: https://poppler.freedesktop.org/poppler-26.09.0.tar.xz ;
packaging recipe: https://github.com/conda-forge/poppler-feedstock .
Poppler dependency source and license information: https://github.com/conda-forge
and the respective upstream projects identified by their package names.

FFmpeg exact source revision: https://github.com/FFmpeg/FFmpeg/tree/d54a7f7220 ;
build scripts and dependency sources:
https://github.com/FFmpeg-Builds/FFmpeg-Builds .
FFmpeg LGPL notices: https://ffmpeg.org/legal.html .
No bundled executable or DLL has been modified or linked into Hall Presenter.

These source links are provided for convenience; redistribution must satisfy
the applicable license's corresponding-source obligations. Retain accompanying
license files when copying the installer or portable tool tree.

## No signing certificate

The application and setup are unsigned. Windows may display an unknown-publisher
or SmartScreen reputation warning. This project does not disable antivirus,
SmartScreen, UAC, or other operating-system protections. Installation is per-user;
it does not require an administrator or install LibreOffice system-wide.
