English | [Français](README.fr.md) | [Deutsch](README.de.md) | [Español](README.es.md) | [Italiano](README.it.md)

# ShrinkVideo

A cross-platform desktop app built with **Rust** and **Tauri** to shrink oversized 4K and bulky videos (2 GB+) down to manageable MP4 files (tens or hundreds of MB), ideal for POD encoding and web sharing.

- **Author:** Philippe BAQUÉ (`philippe@baque.fr`)
- **Version:** `0.3.2`
- **Creation date:** `2026-12-11`

## Features

- Inspects source video metadata (size, resolution, duration, FPS, codecs, bitrate).
- Suggests several tailored target file sizes (e.g. `25 MB`, `50 MB`, `100 MB`, `250 MB`, `500 MB`) plus custom MB input.
- Generates ~20-second preview clips on demand when you select a target size (no wasted background encoding on load), with alternating A/B playback (Compressed on the left, Original on the right) before full-video encoding.
- Uses 2-pass H.264 (`yuv420p`) + AAC encoding with `+faststart` for maximum compatibility with POD and web browsers.
- Checks GitHub Releases for updates and offers a popup to open the download link and quit the app.
- Multilingual interface: French, English, German, Spanish, Italian, with an integrated Help & About dialog.

## Downloads

Installers are available on [GitHub Releases](https://github.com/philippebaque/ShrinkVideo/releases):

- **macOS** (Universal Apple Silicon + Intel): `.dmg` or via Homebrew:
  ```bash
  brew install --cask --no-quarantine philippebaque/tap/shrinkvideo
  ```
- **Windows** (x64): `.msi`, `.exe`, and portable `.zip` (FFmpeg bundled).
- **Linux** (x64): `.AppImage`, `.deb`, `.rpm` (FFmpeg bundled).

## Building from source

Requires Node.js 20+, Rust, and FFmpeg (`ffmpeg` & `ffprobe`). On Linux, install WebKitGTK dev packages (`libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev`, `patchelf`).

```bash
npm install
npm run tauri build
```
