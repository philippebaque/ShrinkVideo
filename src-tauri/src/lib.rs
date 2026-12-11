mod ffmpeg;
mod models;

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, State};

use crate::models::{CompressionRequest, CompressionResult, FfmpegStatus, VideoInfo};

struct AppState {
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

#[tauri::command]
fn check_ffmpeg(app: AppHandle) -> FfmpegStatus {
    ffmpeg::locate_binaries(Some(&app))
}

#[tauri::command]
async fn inspect_video(app: AppHandle, path: String) -> Result<VideoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || ffmpeg::probe_video(&app, &path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn compress_video_job(
    app: AppHandle,
    state: State<'_, AppState>,
    request: CompressionRequest,
) -> Result<CompressionResult, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut jobs = state.active_jobs.lock().map_err(|_| "State lock poisoned")?;
        jobs.insert(request.job_id.clone(), cancel_flag.clone());
    }

    let job_id = request.job_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::compress_video(&app, request, cancel_flag)
    })
    .await
    .map_err(|e| format!("Compression task failed: {e}"))?;

    if let Ok(mut jobs) = state.active_jobs.lock() {
        jobs.remove(&job_id);
    }

    result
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
    tauri::Builder::default()
        .manage(AppState {
            active_jobs: Mutex::new(HashMap::new()),
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            check_ffmpeg,
            inspect_video,
            compress_video_job,
            cancel_compression_job,
            save_compressed_file,
            delete_temp_file,
            cleanup_temp_workspace,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ShrinkVideo");
}
