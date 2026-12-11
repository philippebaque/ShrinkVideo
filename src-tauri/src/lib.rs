mod ffmpeg;
mod media_server;
mod models;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, State};

use crate::media_server::MediaServer;
use crate::models::{
    CompressionRequest, CompressionResult, FfmpegStatus, OriginalPreviewResult, PreviewClipResult,
    PreviewPresetTarget, VideoInfo,
};

struct AppState {
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    preview_cancel: Mutex<Option<Arc<AtomicBool>>>,
    original_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

#[tauri::command]
fn get_platform() -> &'static str {
    std::env::consts::OS
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn check_ffmpeg(app: AppHandle) -> FfmpegStatus {
    ffmpeg::locate_binaries(Some(&app))
}

#[tauri::command]
fn get_media_url(server: State<'_, Arc<MediaServer>>, path: String) -> String {
    server.register_path(Path::new(&path))
}

#[tauri::command]
async fn inspect_video(
    app: AppHandle,
    server: State<'_, Arc<MediaServer>>,
    path: String,
) -> Result<VideoInfo, String> {
    let media_server = server.inner().clone();
    let mut info = tauri::async_runtime::spawn_blocking(move || ffmpeg::probe_video(&app, &path))
        .await
        .map_err(|e| format!("Task join error: {e}"))??;
    info.media_url = media_server.register_path(Path::new(&info.path));
    Ok(info)
}

#[tauri::command]
async fn generate_original_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    server: State<'_, Arc<MediaServer>>,
    batch_id: String,
    video_info: VideoInfo,
) -> Result<OriginalPreviewResult, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state
            .original_cancel
            .lock()
            .map_err(|_| "State lock poisoned")?;
        if let Some(prev) = guard.replace(cancel_flag.clone()) {
            prev.store(true, Ordering::Relaxed);
        }
    }

    let media_server = server.inner().clone();
    let mut orig = tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::generate_original_preview_clip(&app, &video_info, &batch_id, &cancel_flag)
    })
    .await
    .map_err(|e| format!("Original preview task failed: {e}"))??;
    orig.media_url = media_server.register_path(Path::new(&orig.preview_path));
    Ok(orig)
}

#[tauri::command]
async fn generate_single_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    server: State<'_, Arc<MediaServer>>,
    batch_id: String,
    video_info: VideoInfo,
    target: PreviewPresetTarget,
) -> Result<PreviewClipResult, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state
            .preview_cancel
            .lock()
            .map_err(|_| "State lock poisoned")?;
        if let Some(prev) = guard.replace(cancel_flag.clone()) {
            prev.store(true, Ordering::Relaxed);
        }
    }

    let media_server = server.inner().clone();
    let mut result = tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::generate_preview_clip(&app, &video_info, &batch_id, &target, &cancel_flag)
    })
    .await
    .map_err(|e| format!("Single preview task failed: {e}"))??;
    result.media_url = media_server.register_path(Path::new(&result.preview_path));
    Ok(result)
}

#[tauri::command]
fn cancel_previews(state: State<'_, AppState>) {
    if let Ok(mut guard) = state.preview_cancel.lock() {
        if let Some(flag) = guard.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    if let Ok(mut guard) = state.original_cancel.lock() {
        if let Some(flag) = guard.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

#[tauri::command]
async fn compress_video_job(
    app: AppHandle,
    state: State<'_, AppState>,
    server: State<'_, Arc<MediaServer>>,
    request: CompressionRequest,
) -> Result<CompressionResult, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = state.active_jobs.lock().map_err(|_| "State lock poisoned")?;
        jobs.insert(request.job_id.clone(), cancel_flag.clone());
    }

    let media_server = server.inner().clone();
    let job_id = request.job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::compress_video(&app, request, cancel_flag)
    })
    .await
    .map_err(|e| format!("Compression task failed: {e}"))?;

    if let Ok(mut jobs) = state.active_jobs.lock() {
        jobs.remove(&job_id);
    }

    result.map(|mut res| {
        res.media_url = media_server.register_path(Path::new(&res.output_path));
        res
    })
}

#[tauri::command]
fn cancel_compression_job(state: State<'_, AppState>, job_id: String) -> Result<bool, String> {
    let jobs = state.active_jobs.lock().map_err(|_| "State lock poisoned")?;
    if let Some(flag) = jobs.get(&job_id) {
        flag.store(true, Ordering::Relaxed);
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
fn save_compressed_file(source_path: String, destination_path: String) -> Result<u64, String> {
    let src = Path::new(&source_path);
    if !src.is_file() {
        return Err("Compressed temporary file no longer exists".to_string());
    }
    let dst = Path::new(&destination_path);
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot create destination directory: {e}"))?;
    }
    fs::copy(src, dst).map_err(|e| format!("Failed to save file: {e}"))?;
    let meta = fs::metadata(dst).map_err(|e| format!("Cannot read saved file size: {e}"))?;
    Ok(meta.len())
}

#[tauri::command]
fn delete_temp_file(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    let temp_root = ffmpeg::temp_workspace_dir();
    if target.starts_with(&temp_root) && target.is_file() {
        fs::remove_file(target).map_err(|e| format!("Cannot remove temp file: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
fn cleanup_temp_workspace() {
    let temp_root = ffmpeg::temp_workspace_dir();
    if temp_root.is_dir() {
        let _ = fs::remove_dir_all(temp_root);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let media_server = Arc::new(
        MediaServer::start().expect("failed to start local media streaming server"),
    );

    tauri::Builder::default()
        .manage(AppState {
            active_jobs: Mutex::new(HashMap::new()),
            preview_cancel: Mutex::new(None),
            original_cancel: Mutex::new(None),
        })
        .manage(media_server)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_platform,
            quit_app,
            check_ffmpeg,
            get_media_url,
            inspect_video,
            generate_original_preview,
            generate_single_preview,
            cancel_previews,
            compress_video_job,
            cancel_compression_job,
            save_compressed_file,
            delete_temp_file,
            cleanup_temp_workspace,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ShrinkVideo");
}
