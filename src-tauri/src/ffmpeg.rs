use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::models::{
    CompressionProgress, CompressionRequest, CompressionResult, FfmpegStatus,
    OriginalPreviewResult, PreviewClipResult, PreviewPresetTarget, SizePreset, VideoInfo,
};

const MIB: f64 = 1024.0 * 1024.0;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn configure_command(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    let _ = cmd;
}

fn exe_name(base: &str) -> String {
    if cfg!(target_os = "windows") {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

pub fn locate_binaries(app: Option<&AppHandle>) -> FfmpegStatus {
    let ffmpeg_name = exe_name("ffmpeg");
    let ffprobe_name = exe_name("ffprobe");

    let mut search_dirs: Vec<(PathBuf, &str)> = Vec::new();

    if let Some(handle) = app {
        if let Ok(res_dir) = handle.path().resource_dir() {
            search_dirs.push((res_dir.join("bin"), "bundled"));
            search_dirs.push((res_dir, "bundled"));
        }
        if let Ok(data_dir) = handle.path().app_local_data_dir() {
            search_dirs.push((data_dir.join("bin"), "app-data"));
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            search_dirs.push((exe_dir.join("bin"), "bundled"));
            search_dirs.push((exe_dir.to_path_buf(), "bundled"));
            #[cfg(target_os = "macos")]
            if let Some(contents_dir) = exe_dir.parent() {
                search_dirs.push((contents_dir.join("Resources").join("bin"), "bundled"));
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        search_dirs.push((PathBuf::from("/opt/homebrew/bin"), "homebrew"));
        search_dirs.push((PathBuf::from("/usr/local/bin"), "system"));
        search_dirs.push((PathBuf::from("/opt/local/bin"), "system"));
        search_dirs.push((PathBuf::from("/usr/bin"), "system"));
    }

    #[cfg(target_os = "linux")]
    {
        search_dirs.push((PathBuf::from("/usr/local/bin"), "system"));
        search_dirs.push((PathBuf::from("/usr/bin"), "system"));
        search_dirs.push((PathBuf::from("/bin"), "system"));
        search_dirs.push((PathBuf::from("/snap/bin"), "system"));
        search_dirs.push((PathBuf::from("/home/linuxbrew/.linuxbrew/bin"), "homebrew"));
    }

    #[cfg(target_os = "windows")]
    {
        search_dirs.push((PathBuf::from(r"C:\ffmpeg\bin"), "system"));
        search_dirs.push((PathBuf::from(r"C:\Program Files\ffmpeg\bin"), "system"));
        search_dirs.push((PathBuf::from(r"C:\ProgramData\chocolatey\bin"), "system"));
        if let Ok(profile) = std::env::var("USERPROFILE") {
            search_dirs.push((PathBuf::from(profile).join("scoop").join("shims"), "system"));
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            search_dirs.push((
                PathBuf::from(local_app)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links"),
                "system",
            ));
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            search_dirs.push((dir, "path"));
        }
    }

    let mut found_ffmpeg: Option<(PathBuf, &str)> = None;
    let mut found_ffprobe: Option<PathBuf> = None;

    for (dir, source) in search_dirs {
        let f_candidate = dir.join(&ffmpeg_name);
        let p_candidate = dir.join(&ffprobe_name);

        if found_ffmpeg.is_none() && f_candidate.is_file() {
            found_ffmpeg = Some((f_candidate, source));
        }
        if found_ffprobe.is_none() && p_candidate.is_file() {
            found_ffprobe = Some(p_candidate);
        }
        if found_ffmpeg.is_some() && found_ffprobe.is_some() {
            break;
        }
    }

    match (found_ffmpeg, found_ffprobe) {
        (Some((ffmpeg, source)), Some(ffprobe)) => {
            let version = read_ffmpeg_version(&ffmpeg);
            FfmpegStatus {
                available: true,
                ffmpeg_path: Some(ffmpeg.to_string_lossy().to_string()),
                ffprobe_path: Some(ffprobe.to_string_lossy().to_string()),
                ffmpeg_version: version,
                source: source.to_string(),
            }
        }
        (Some((ffmpeg, source)), None) => FfmpegStatus {
            available: false,
            ffmpeg_path: Some(ffmpeg.to_string_lossy().to_string()),
            ffprobe_path: None,
            ffmpeg_version: read_ffmpeg_version(&ffmpeg),
            source: source.to_string(),
        },
        _ => FfmpegStatus {
            available: false,
            ffmpeg_path: None,
            ffprobe_path: None,
            ffmpeg_version: None,
            source: "missing".to_string(),
        },
    }
}

fn read_ffmpeg_version(ffmpeg: &Path) -> Option<String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.arg("-version");
    configure_command(&mut cmd);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout.lines().next().map(|l| l.trim().to_string())
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn extract_thumbnail_data_url(
    ffmpeg_path: &Path,
    video_path: &Path,
    duration_secs: f64,
) -> Option<String> {
    let seek_secs = if duration_secs > 6.0 {
        (duration_secs * 0.12).min(30.0)
    } else if duration_secs > 1.0 {
        duration_secs * 0.25
    } else {
        0.0
    };

    let mut cmd = Command::new(ffmpeg_path);
    cmd.args([
        "-ss",
        &format!("{seek_secs:.2}"),
        "-i",
    ])
    .arg(video_path)
    .args([
        "-vframes",
        "1",
        "-vf",
        "scale=480:-2",
        "-f",
        "image2pipe",
        "-vcodec",
        "mjpeg",
        "-q:v",
        "6",
        "pipe:1",
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    configure_command(&mut cmd);

    let output = cmd.output().ok()?;
    if !output.status.success() || output.stdout.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/jpeg;base64,{}",
        encode_base64(&output.stdout)
    ))
}

pub fn parse_fps(raw: &str) -> f64 {
    if let Some((num_str, den_str)) = raw.split_once('/') {
        let num = num_str.trim().parse::<f64>().unwrap_or(0.0);
        let den = den_str.trim().parse::<f64>().unwrap_or(1.0);
        if den > 0.0 {
            return (num / den * 100.0).round() / 100.0;
        }
    }
    raw.trim().parse::<f64>().unwrap_or(0.0)
}

pub fn compute_output_dimensions(
    src_width: u32,
    src_height: u32,
    max_short_side: u32,
) -> (u32, u32) {
    if src_width == 0 || src_height == 0 {
        return (1280, 720);
    }
    let short_side = src_width.min(src_height);
    let scale = if max_short_side > 0 && short_side > max_short_side {
        max_short_side as f64 / short_side as f64
    } else {
        1.0
    };
    let mut w = ((src_width as f64 * scale).round() as u32).max(2);
    let mut h = ((src_height as f64 * scale).round() as u32).max(2);
    if w % 2 != 0 {
        w -= 1;
    }
    if h % 2 != 0 {
        h -= 1;
    }
    (w.max(2), h.max(2))
}

pub fn compute_bitrates(
    target_size_mb: u64,
    duration_secs: f64,
    has_audio: bool,
) -> (u64, u64) {
    let safe_duration = duration_secs.max(1.0);
    // Reserve ~5% for MP4 muxing overhead and VBV variance so output does not exceed target
    let target_bits = (target_size_mb as f64) * MIB * 8.0 * 0.95;
    let total_kbps = (target_bits / safe_duration / 1000.0).max(120.0);

    let audio_kbps = if !has_audio {
        0
    } else if total_kbps < 260.0 {
        64
    } else if total_kbps < 650.0 {
        96
    } else {
        128
    };

    let video_kbps = (total_kbps as u64).saturating_sub(audio_kbps).max(80);
    (video_kbps, audio_kbps)
}

pub fn recommend_max_height(video_kbps: u64, src_short_side: u32) -> u32 {
    let cap = if video_kbps < 420 {
        480
    } else if video_kbps < 1100 {
        720
    } else {
        1080
    };
    if src_short_side > 0 {
        cap.min(src_short_side)
    } else {
        cap
    }
}

pub fn build_presets(
    original_bytes: u64,
    duration_secs: f64,
    src_width: u32,
    src_height: u32,
    has_audio: bool,
) -> Vec<SizePreset> {
    let original_mb = (original_bytes as f64 / MIB).max(1.0);
    let src_short = src_width.min(src_height);

    let candidate_mbs: Vec<u64> = if original_mb > 800.0 {
        vec![25, 50, 100, 250, 500]
    } else if original_mb > 300.0 {
        vec![25, 50, 100, 200]
    } else if original_mb > 120.0 {
        vec![15, 25, 50, 100]
    } else if original_mb > 40.0 {
        vec![10, 20, 35, 50]
    } else {
        let p1 = ((original_mb * 0.15).round() as u64).max(1);
        let p2 = ((original_mb * 0.30).round() as u64).max(p1 + 1);
        let p3 = ((original_mb * 0.50).round() as u64).max(p2 + 1);
        let p4 = ((original_mb * 0.70).round() as u64).max(p3 + 1);
        vec![p1, p2, p3, p4]
    };

    let mut filtered: Vec<u64> = candidate_mbs
        .into_iter()
        .filter(|&mb| (mb as f64) < original_mb * 0.90)
        .collect();

    if filtered.is_empty() {
        let fallback = ((original_mb * 0.5).floor() as u64).max(1);
        filtered.push(fallback);
    }

    let recommended_idx = if filtered.len() >= 3 {
        filtered.len() / 2
    } else {
        filtered.len() - 1
    };

    filtered
        .into_iter()
        .enumerate()
        .map(|(idx, target_mb)| {
            let (video_kbps, audio_kbps) = compute_bitrates(target_mb, duration_secs, has_audio);
            let max_h = recommend_max_height(video_kbps, src_short);
            let (out_w, out_h) = compute_output_dimensions(src_width, src_height, max_h);
            let est_bytes = (target_mb as f64 * MIB) as u64;
            let reduction = if original_bytes > 0 {
                ((1.0 - (est_bytes as f64 / original_bytes as f64)) * 100.0).clamp(0.0, 99.9)
            } else {
                0.0
            };

            SizePreset {
                id: format!("preset_{target_mb}mb"),
                target_size_mb: target_mb,
                estimated_bytes: est_bytes,
                estimated_reduction_pct: (reduction * 10.0).round() / 10.0,
                max_height: max_h,
                output_width: out_w,
                output_height: out_h,
                video_bitrate_kbps: video_kbps,
                audio_bitrate_kbps: audio_kbps,
                recommended: idx == recommended_idx,
            }
        })
        .collect()
}

pub fn probe_video(app: &AppHandle, input_path: &str) -> Result<VideoInfo, String> {
    let status = locate_binaries(Some(app));
    let ffprobe_str = status
        .ffprobe_path
        .ok_or_else(|| "FFPROBE_MISSING: ffprobe binary not found".to_string())?;
    let ffmpeg_str = status
        .ffmpeg_path
        .ok_or_else(|| "FFMPEG_MISSING: ffmpeg binary not found".to_string())?;

    let path = Path::new(input_path);
    if !path.is_file() {
        return Err(format!("File not found: {input_path}"));
    }

    let metadata = fs::metadata(path).map_err(|e| format!("Cannot read file metadata: {e}"))?;
    let size_bytes = metadata.len();
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "video".to_string());

    let mut cmd = Command::new(&ffprobe_str);
    cmd.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
    ])
    .arg(path);
    configure_command(&mut cmd);

    let output = cmd
        .output()
        .map_err(|e| format!("Failed to execute ffprobe: {e}"))?;

    if !output.status.success() {
        return Err("ffprobe failed to inspect this video file".to_string());
    }

    let parsed: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Failed to parse ffprobe output: {e}"))?;

    let format_obj = parsed.get("format");
    let duration_secs = format_obj
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let bitrate_bps = format_obj
        .and_then(|f| f.get("bit_rate"))
        .and_then(|b| b.as_str())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or_else(|| {
            if duration_secs > 0.0 {
                ((size_bytes as f64 * 8.0) / duration_secs) as u64
            } else {
                0
            }
        });

    let format_name = format_obj
        .and_then(|f| f.get("format_name"))
        .and_then(|n| n.as_str())
        .unwrap_or("unknown")
        .to_string();

    let streams = parsed
        .get("streams")
        .and_then(|s| s.as_array())
        .ok_or_else(|| "No media streams found in file".to_string())?;

    let video_stream = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|t| t.as_str()) == Some("video"))
        .ok_or_else(|| "No video stream found in this file".to_string())?;

    let audio_stream = streams
        .iter()
        .find(|s| s.get("codec_type").and_then(|t| t.as_str()) == Some("audio"));

    let width = video_stream
        .get("width")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;
    let height = video_stream
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as u32;

    let stream_duration = video_stream
        .get("duration")
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let final_duration = if duration_secs > 0.0 {
        duration_secs
    } else {
        stream_duration
    };

    let fps_raw = video_stream
        .get("avg_frame_rate")
        .or_else(|| video_stream.get("r_frame_rate"))
        .and_then(|v| v.as_str())
        .unwrap_or("30/1");
    let fps = parse_fps(fps_raw);

    let video_codec = video_stream
        .get("codec_name")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string();

    let audio_codec = audio_stream
        .and_then(|s| s.get("codec_name"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let has_audio = audio_stream.is_some();

    let thumbnail_data_url =
        extract_thumbnail_data_url(Path::new(&ffmpeg_str), path, final_duration);

    let presets = build_presets(size_bytes, final_duration, width, height, has_audio);

    Ok(VideoInfo {
        path: input_path.to_string(),
        media_url: String::new(),
        file_name,
        size_bytes,
        duration_secs: final_duration,
        width,
        height,
        fps,
        video_codec,
        audio_codec,
        bitrate_bps,
        has_audio,
        format_name,
        thumbnail_data_url,
        presets,
    })
}

pub fn temp_workspace_dir() -> PathBuf {
    std::env::temp_dir().join("shrinkvideo")
}

fn null_device() -> &'static str {
    if cfg!(target_os = "windows") {
        "NUL"
    } else {
        "/dev/null"
    }
}

#[allow(clippy::too_many_arguments)]
fn run_ffmpeg_pass(
    app: &AppHandle,
    ffmpeg_path: &Path,
    job_id: &str,
    args: Vec<String>,
    duration_secs: f64,
    pass: u8,
    total_passes: u8,
    cancel_flag: &Arc<AtomicBool>,
    started_at: Instant,
) -> Result<(), String> {
    let mut cmd = Command::new(ffmpeg_path);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_command(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg: {e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture ffmpeg progress stdout".to_string())?;
    let stderr = child.stderr.take();

    let stderr_handle = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(err_stream) = stderr {
            let reader = BufReader::new(err_stream);
            for line in reader.lines().map_while(Result::ok) {
                if buf.len() < 4096 {
                    buf.push_str(&line);
                    buf.push('\n');
                }
            }
        }
        buf
    });

    let reader = BufReader::new(stdout);
    let mut kv: HashMap<String, String> = HashMap::new();
    let safe_duration = duration_secs.max(0.1);

    for line in reader.lines().map_while(Result::ok) {
        if cancel_flag.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("CANCELLED".to_string());
        }

        if let Some((k, v)) = line.split_once('=') {
            kv.insert(k.trim().to_string(), v.trim().to_string());
            if k.trim() == "progress" {
                let out_time_us = kv
                    .get("out_time_us")
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(0.0)
                    .max(0.0);
                let out_time_secs = out_time_us / 1_000_000.0;
                let pass_fraction = (out_time_secs / safe_duration).clamp(0.0, 1.0);
                let overall_fraction = if total_passes == 2 {
                    if pass == 1 {
                        pass_fraction * 0.45
                    } else {
                        0.45 + pass_fraction * 0.55
                    }
                } else {
                    pass_fraction
                };

                let percent = (overall_fraction * 100.0).clamp(0.0, 99.5);
                let speed = kv
                    .get("speed")
                    .cloned()
                    .unwrap_or_else(|| "—".to_string());
                let current_size_bytes = kv
                    .get("total_size")
                    .and_then(|s| s.parse::<u64>().ok())
                    .unwrap_or(0);

                let elapsed = started_at.elapsed().as_secs_f64();
                let eta_secs = if overall_fraction > 0.02 {
                    Some(((elapsed / overall_fraction) - elapsed).max(0.0))
                } else {
                    None
                };

                let _ = app.emit(
                    "compression-progress",
                    CompressionProgress {
                        job_id: job_id.to_string(),
                        phase: if total_passes == 2 && pass == 1 {
                            "analyzing".to_string()
                        } else {
                            "encoding".to_string()
                        },
                        pass,
                        total_passes,
                        percent: (percent * 10.0).round() / 10.0,
                        out_time_secs,
                        speed,
                        current_size_bytes,
                        eta_secs,
                    },
                );
            }
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("Failed waiting for ffmpeg: {e}"))?;
    let stderr_text = stderr_handle.join().unwrap_or_default();

    if cancel_flag.load(Ordering::Relaxed) {
        return Err("CANCELLED".to_string());
    }

    if !status.success() {
        return Err(format!(
            "ffmpeg exited with status {}: {}",
            status,
            stderr_text.lines().rev().take(6).collect::<Vec<_>>().join(" | ")
        ));
    }

    Ok(())
}

pub fn compress_video(
    app: &AppHandle,
    req: CompressionRequest,
    cancel_flag: Arc<AtomicBool>,
) -> Result<CompressionResult, String> {
    let status = locate_binaries(Some(app));
    let ffmpeg_str = status
        .ffmpeg_path
        .ok_or_else(|| "FFMPEG_MISSING: ffmpeg binary not found".to_string())?;
    let ffmpeg_path = Path::new(&ffmpeg_str);

    let info = probe_video(app, &req.input_path)?;
    let (video_kbps, audio_kbps) =
        compute_bitrates(req.target_size_mb, info.duration_secs, info.has_audio);
    let src_short = info.width.min(info.height);
    let max_h = req
        .max_height
        .unwrap_or_else(|| recommend_max_height(video_kbps, src_short));
    let (out_w, out_h) = compute_output_dimensions(info.width, info.height, max_h);

    let work_dir = temp_workspace_dir();
    fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Cannot create temporary directory: {e}"))?;

    let input_stem = Path::new(&req.input_path)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "video".to_string());
    let suggested_file_name = format!("{input_stem}_{}MB.mp4", req.target_size_mb);

    let output_path = work_dir.join(format!("{}_{}mb.mp4", req.job_id, req.target_size_mb));
    let passlog_prefix = work_dir.join(format!("passlog_{}", req.job_id));

    let started_at = Instant::now();
    let vf_arg = format!("scale={out_w}:{out_h},setsar=1");
    let x264_preset = match req.speed_preset.as_str() {
        "fast" | "medium" | "slow" => req.speed_preset.clone(),
        _ => "medium".to_string(),
    };

    let video_bitrate_str = format!("{video_kbps}k");
    let maxrate_str = format!("{}k", (video_kbps as f64 * 1.45) as u64);
    let bufsize_str = format!("{}k", video_kbps * 2);
    let audio_bitrate_str = format!("{audio_kbps}k");

    let total_passes = if req.two_pass { 2 } else { 1 };

    let _ = app.emit(
        "compression-progress",
        CompressionProgress {
            job_id: req.job_id.clone(),
            phase: if req.two_pass {
                "analyzing".to_string()
            } else {
                "encoding".to_string()
            },
            pass: 1,
            total_passes,
            percent: 0.0,
            out_time_secs: 0.0,
            speed: "—".to_string(),
            current_size_bytes: 0,
            eta_secs: None,
        },
    );

    if req.two_pass {
        let pass1_args = vec![
            "-y".to_string(),
            "-i".to_string(),
            req.input_path.clone(),
            "-vf".to_string(),
            vf_arg.clone(),
            "-c:v".to_string(),
            "libx264".to_string(),
            "-preset".to_string(),
            x264_preset.clone(),
            "-b:v".to_string(),
            video_bitrate_str.clone(),
            "-maxrate".to_string(),
            maxrate_str.clone(),
            "-bufsize".to_string(),
            bufsize_str.clone(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-pass".to_string(),
            "1".to_string(),
            "-passlogfile".to_string(),
            passlog_prefix.to_string_lossy().to_string(),
            "-an".to_string(),
            "-f".to_string(),
            "mp4".to_string(),
            "-progress".to_string(),
            "pipe:1".to_string(),
            "-nostats".to_string(),
            null_device().to_string(),
        ];

        let pass1_res = run_ffmpeg_pass(
            app,
            ffmpeg_path,
            &req.job_id,
            pass1_args,
            info.duration_secs,
            1,
            2,
            &cancel_flag,
            started_at,
        );
        if let Err(err) = pass1_res {
            cleanup_passlogs(&work_dir, &req.job_id);
            let _ = fs::remove_file(&output_path);
            return Err(err);
        }
    }

    let mut pass2_args = vec![
        "-y".to_string(),
        "-i".to_string(),
        req.input_path.clone(),
        "-vf".to_string(),
        vf_arg,
        "-c:v".to_string(),
        "libx264".to_string(),
        "-profile:v".to_string(),
        "high".to_string(),
        "-level".to_string(),
        "4.1".to_string(),
        "-preset".to_string(),
        x264_preset,
        "-b:v".to_string(),
        video_bitrate_str,
        "-maxrate".to_string(),
        maxrate_str,
        "-bufsize".to_string(),
        bufsize_str,
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
    ];

    if req.two_pass {
        pass2_args.extend([
            "-pass".to_string(),
            "2".to_string(),
            "-passlogfile".to_string(),
            passlog_prefix.to_string_lossy().to_string(),
        ]);
    }

    if info.has_audio && audio_kbps > 0 {
        pass2_args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            audio_bitrate_str,
            "-ac".to_string(),
            "2".to_string(),
        ]);
    } else {
        pass2_args.push("-an".to_string());
    }

    pass2_args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
        output_path.to_string_lossy().to_string(),
    ]);

    let pass2_res = run_ffmpeg_pass(
        app,
        ffmpeg_path,
        &req.job_id,
        pass2_args,
        info.duration_secs,
        total_passes,
        total_passes,
        &cancel_flag,
        started_at,
    );

    cleanup_passlogs(&work_dir, &req.job_id);

    if let Err(err) = pass2_res {
        let _ = fs::remove_file(&output_path);
        return Err(err);
    }

    let compressed_bytes = fs::metadata(&output_path)
        .map_err(|e| format!("Compressed output missing: {e}"))?
        .len();

    let reduction_percent = if info.size_bytes > 0 {
        ((1.0 - (compressed_bytes as f64 / info.size_bytes as f64)) * 100.0 * 10.0).round() / 10.0
    } else {
        0.0
    };
    let compression_ratio = if compressed_bytes > 0 {
        ((info.size_bytes as f64 / compressed_bytes as f64) * 10.0).round() / 10.0
    } else {
        1.0
    };

    let thumbnail_data_url =
        extract_thumbnail_data_url(ffmpeg_path, &output_path, info.duration_secs);

    let elapsed_secs = (started_at.elapsed().as_secs_f64() * 10.0).round() / 10.0;

    let _ = app.emit(
        "compression-progress",
        CompressionProgress {
            job_id: req.job_id.clone(),
            phase: "done".to_string(),
            pass: total_passes,
            total_passes,
            percent: 100.0,
            out_time_secs: info.duration_secs,
            speed: "—".to_string(),
            current_size_bytes: compressed_bytes,
            eta_secs: Some(0.0),
        },
    );

    Ok(CompressionResult {
        job_id: req.job_id,
        preset_id: req.preset_id,
        target_size_mb: req.target_size_mb,
        input_path: req.input_path,
        output_path: output_path.to_string_lossy().to_string(),
        media_url: String::new(),
        suggested_file_name,
        original_bytes: info.size_bytes,
        compressed_bytes,
        reduction_percent,
        compression_ratio,
        width: out_w,
        height: out_h,
        video_bitrate_kbps: video_kbps,
        audio_bitrate_kbps: audio_kbps,
        duration_secs: info.duration_secs,
        elapsed_secs,
        two_pass: req.two_pass,
        thumbnail_data_url,
    })
}

const PREVIEW_DURATION_SECS: f64 = 20.0;

pub fn compute_preview_window(duration_secs: f64) -> (f64, f64) {
    if duration_secs <= 0.0 {
        return (0.0, PREVIEW_DURATION_SECS);
    }
    if duration_secs <= PREVIEW_DURATION_SECS + 2.0 {
        return (0.0, duration_secs.min(PREVIEW_DURATION_SECS));
    }
    let start = (duration_secs * 0.15).min((duration_secs - PREVIEW_DURATION_SECS).max(0.0));
    let start_rounded = (start * 10.0).round() / 10.0;
    (start_rounded, PREVIEW_DURATION_SECS)
}

fn run_cancellable_ffmpeg(
    ffmpeg_path: &Path,
    args: &[String],
    output_path: &Path,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<(), String> {
    let mut cmd = Command::new(ffmpeg_path);
    cmd.args(args)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    configure_command(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg preview: {e}"))?;

    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = fs::remove_file(output_path);
            return Err("CANCELLED".to_string());
        }
        match child.try_wait() {
            Ok(Some(exit_status)) => {
                if !exit_status.success() {
                    let _ = fs::remove_file(output_path);
                    return Err(format!("ffmpeg preview exited with status {exit_status}"));
                }
                return Ok(());
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(60)),
            Err(e) => {
                let _ = fs::remove_file(output_path);
                return Err(format!("Error waiting for preview ffmpeg: {e}"));
            }
        }
    }
}

pub fn generate_original_preview_clip(
    app: &AppHandle,
    info: &VideoInfo,
    batch_id: &str,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<OriginalPreviewResult, String> {
    if cancel_flag.load(Ordering::Relaxed) {
        return Err("CANCELLED".to_string());
    }

    let status = locate_binaries(Some(app));
    let ffmpeg_str = status
        .ffmpeg_path
        .ok_or_else(|| "FFMPEG_MISSING: ffmpeg binary not found".to_string())?;
    let ffmpeg_path = Path::new(&ffmpeg_str);

    let (start_secs, clip_duration_secs) = compute_preview_window(info.duration_secs);
    let (out_w, out_h) = compute_output_dimensions(info.width, info.height, 0);

    let work_dir = temp_workspace_dir().join("previews");
    fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Cannot create preview directory: {e}"))?;

    let preview_path = work_dir.join(format!("{batch_id}_original.mp4"));
    let vf_arg = format!("scale={out_w}:{out_h},setsar=1");

    let mut args = vec![
        "-y".to_string(),
        "-ss".to_string(),
        format!("{start_secs:.2}"),
        "-i".to_string(),
        info.path.clone(),
        "-t".to_string(),
        format!("{clip_duration_secs:.2}"),
        "-vf".to_string(),
        vf_arg,
        "-c:v".to_string(),
        "libx264".to_string(),
        "-preset".to_string(),
        "ultrafast".to_string(),
        "-crf".to_string(),
        "15".to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
    ];

    if info.has_audio {
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "192k".to_string(),
            "-ac".to_string(),
            "2".to_string(),
        ]);
    } else {
        args.push("-an".to_string());
    }

    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        preview_path.to_string_lossy().to_string(),
    ]);

    run_cancellable_ffmpeg(ffmpeg_path, &args, &preview_path, cancel_flag)?;

    Ok(OriginalPreviewResult {
        batch_id: batch_id.to_string(),
        preview_path: preview_path.to_string_lossy().to_string(),
        media_url: String::new(),
        start_secs,
        clip_duration_secs,
        width: out_w,
        height: out_h,
    })
}

pub fn generate_preview_clip(
    app: &AppHandle,
    info: &VideoInfo,
    batch_id: &str,
    target: &PreviewPresetTarget,
    cancel_flag: &Arc<AtomicBool>,
) -> Result<PreviewClipResult, String> {
    if cancel_flag.load(Ordering::Relaxed) {
        return Err("CANCELLED".to_string());
    }

    let status = locate_binaries(Some(app));
    let ffmpeg_str = status
        .ffmpeg_path
        .ok_or_else(|| "FFMPEG_MISSING: ffmpeg binary not found".to_string())?;
    let ffmpeg_path = Path::new(&ffmpeg_str);

    let (video_kbps, audio_kbps) =
        compute_bitrates(target.target_size_mb, info.duration_secs, info.has_audio);
    let src_short = info.width.min(info.height);
    let max_h = target
        .max_height
        .unwrap_or_else(|| recommend_max_height(video_kbps, src_short));
    let (out_w, out_h) = compute_output_dimensions(info.width, info.height, max_h);
    let (start_secs, clip_duration_secs) = compute_preview_window(info.duration_secs);

    let work_dir = temp_workspace_dir().join("previews");
    fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Cannot create preview directory: {e}"))?;

    let preview_path = work_dir.join(format!("{}_{}.mp4", batch_id, target.preset_id));
    let vf_arg = format!("scale={out_w}:{out_h},setsar=1");
    let video_bitrate_str = format!("{video_kbps}k");
    let maxrate_str = format!("{}k", (video_kbps as f64 * 1.45) as u64);
    let bufsize_str = format!("{}k", video_kbps * 2);
    let audio_bitrate_str = format!("{audio_kbps}k");

    let mut args = vec![
        "-y".to_string(),
        "-ss".to_string(),
        format!("{start_secs:.2}"),
        "-i".to_string(),
        info.path.clone(),
        "-t".to_string(),
        format!("{clip_duration_secs:.2}"),
        "-vf".to_string(),
        vf_arg,
        "-c:v".to_string(),
        "libx264".to_string(),
        "-profile:v".to_string(),
        "high".to_string(),
        "-level".to_string(),
        "4.1".to_string(),
        "-preset".to_string(),
        "veryfast".to_string(),
        "-b:v".to_string(),
        video_bitrate_str,
        "-maxrate".to_string(),
        maxrate_str,
        "-bufsize".to_string(),
        bufsize_str,
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
    ];

    if info.has_audio && audio_kbps > 0 {
        args.extend([
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            audio_bitrate_str,
            "-ac".to_string(),
            "2".to_string(),
        ]);
    } else {
        args.push("-an".to_string());
    }

    args.extend([
        "-movflags".to_string(),
        "+faststart".to_string(),
        preview_path.to_string_lossy().to_string(),
    ]);

    run_cancellable_ffmpeg(ffmpeg_path, &args, &preview_path, cancel_flag)?;

    let preview_bytes = fs::metadata(&preview_path)
        .map_err(|e| format!("Preview file missing: {e}"))?
        .len();

    let safe_clip = clip_duration_secs.max(0.5);
    let safe_total = info.duration_secs.max(safe_clip);
    let extrapolated = ((preview_bytes as f64) * (safe_total / safe_clip)) as u64;
    let target_bytes = (target.target_size_mb as f64 * MIB) as u64;
    // Blend target size with observed 20s sample extrapolation for a realistic full-video estimate
    let estimated_total_bytes = if extrapolated > 0 {
        ((extrapolated as f64 * 0.45) + (target_bytes as f64 * 0.55)) as u64
    } else {
        target_bytes
    };

    let estimated_reduction_pct = if info.size_bytes > 0 {
        ((1.0 - (estimated_total_bytes as f64 / info.size_bytes as f64)) * 100.0 * 10.0).round()
            / 10.0
    } else {
        0.0
    }
    .clamp(0.0, 99.9);

    Ok(PreviewClipResult {
        batch_id: batch_id.to_string(),
        preset_id: target.preset_id.clone(),
        target_size_mb: target.target_size_mb,
        preview_path: preview_path.to_string_lossy().to_string(),
        media_url: String::new(),
        preview_bytes,
        estimated_total_bytes,
        estimated_reduction_pct,
        start_secs,
        clip_duration_secs,
        width: out_w,
        height: out_h,
        video_bitrate_kbps: video_kbps,
        audio_bitrate_kbps: audio_kbps,
    })
}

fn cleanup_passlogs(work_dir: &Path, job_id: &str) {
    let prefix = format!("passlog_{job_id}");
    if let Ok(entries) = fs::read_dir(work_dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&prefix) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_output_dimensions_4k_landscape() {
        assert_eq!(compute_output_dimensions(3840, 2160, 1080), (1920, 1080));
        assert_eq!(compute_output_dimensions(3840, 2160, 720), (1280, 720));
        assert_eq!(compute_output_dimensions(3840, 2160, 480), (852, 480));
    }

    #[test]
    fn test_compute_output_dimensions_portrait_and_no_upscale() {
        assert_eq!(compute_output_dimensions(1080, 1920, 720), (720, 1280));
        assert_eq!(compute_output_dimensions(1280, 720, 1080), (1280, 720));
    }

    #[test]
    fn test_compute_bitrates_respects_audio_and_floor() {
        let (v, a) = compute_bitrates(100, 600.0, true);
        assert_eq!(a, 128);
        assert!(v > 1000 && v < 1400);

        let (v_no_audio, a_none) = compute_bitrates(50, 600.0, false);
        assert_eq!(a_none, 0);
        assert!(v_no_audio > 500);
    }

    #[test]
    fn test_build_presets_for_2gb_video() {
        let two_gb = 2 * 1024 * 1024 * 1024;
        let presets = build_presets(two_gb, 900.0, 3840, 2160, true);
        assert_eq!(presets.len(), 5);
        assert_eq!(presets[0].target_size_mb, 25);
        assert_eq!(presets[4].target_size_mb, 500);
        assert!(presets.iter().any(|p| p.recommended));
        assert!(presets.iter().all(|p| p.estimated_reduction_pct > 70.0));
    }

    #[test]
    fn test_parse_fps() {
        assert!((parse_fps("30000/1001") - 29.97).abs() < 0.01);
        assert!((parse_fps("60/1") - 60.0).abs() < 0.01);
    }

    #[test]
    fn test_compute_preview_window() {
        assert_eq!(compute_preview_window(6.5), (0.0, 6.5));
        assert_eq!(compute_preview_window(20.0), (0.0, 20.0));
        assert_eq!(compute_preview_window(120.0), (18.0, 20.0));
        assert_eq!(compute_preview_window(25.0), (3.8, 20.0));
    }
}
