mod ffmpeg;
mod models;

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, State};

use crate::models::{
    CompressionRequest, CompressionResult, FfmpegStatus, PreviewClipResult, PreviewPresetTarget,
    VideoInfo,
};

struct AppState {
    active_jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
    preview_cancel: Mutex<Option<Arc<AtomicBool>>>,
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
async fn inspect_video(app: AppHandle, path: String) -> Result<VideoInfo, String> {
    tauri::async_runtime::spawn_blocking(move || ffmpeg::probe_video(&app, &path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn generate_previews_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    batch_id: String,
    video_info: VideoInfo,
    targets: Vec<PreviewPresetTarget>,
) -> Result<(), String> {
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

    tauri::async_runtime::spawn_blocking(move || {
        enum PreviewTask {
            Original,
            Compressed(PreviewPresetTarget),
        }

        let mut tasks: Vec<PreviewTask> = Vec::with_capacity(targets.len() + 1);
        // Put original reference clip and first (recommended) compressed preset at the front
        // so both side-by-side players become ready immediately in parallel
        let mut iter = targets.into_iter();
        if let Some(first) = iter.next() {
            tasks.push(PreviewTask::Compressed(first));
        }
        tasks.push(PreviewTask::Original);
        for t in iter {
            tasks.push(PreviewTask::Compressed(t));
        }

        let queue = Mutex::new(VecDeque::from(tasks));
        let worker_count = 2usize;

        std::thread::scope(|scope| {
            for _ in 0..worker_count {
                let app_ref = &app;
                let info_ref = &video_info;
                let batch_ref = &batch_id;
                let queue_ref = &queue;
                let cancel_ref = &cancel_flag;

                scope.spawn(move || loop {
                    if cancel_ref.load(Ordering::Relaxed) {
                        break;
                    }
                    let next_task = {
                        let mut q = match queue_ref.lock() {
                            Ok(g) => g,
                            Err(_) => break,
                        };
                        q.pop_front()
                    };
                    let Some(task) = next_task else {
                        break;
                    };

                    match task {
                        PreviewTask::Original => {
                            if let Ok(orig) = ffmpeg::generate_original_preview_clip(
                                app_ref, info_ref, batch_ref, cancel_ref,
                            ) {
                                if !cancel_ref.load(Ordering::Relaxed) {
                                    let _ = app_ref.emit("original-preview-ready", orig);
                                }
                            }
                        }
                        PreviewTask::Compressed(target) => {
                            if let Ok(result) = ffmpeg::generate_preview_clip(
                                app_ref, info_ref, batch_ref, &target, cancel_ref,
                            ) {
                                if !cancel_ref.load(Ordering::Relaxed) {
                                    let _ = app_ref.emit("preview-ready", result);
                                }
                            }
                        }
                    }
                });
            }
        });

        if !cancel_flag.load(Ordering::Relaxed) {
            let _ = app.emit("preview-batch-done", batch_id);
        }
    })
    .await
    .map_err(|e| format!("Preview task failed: {e}"))?;

    Ok(())
}

#[tauri::command]
async fn generate_single_preview(
    app: AppHandle,
    batch_id: String,
    video_info: VideoInfo,
    target: PreviewPresetTarget,
) -> Result<PreviewClipResult, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::generate_preview_clip(&app, &video_info, &batch_id, &target, &cancel_flag)
    })
    .await
    .map_err(|e| format!("Single preview task failed: {e}"))?
}

#[tauri::command]
fn cancel_previews(state: State<'_, AppState>) {
    if let Ok(mut guard) = state.preview_cancel.lock() {
        if let Some(flag) = guard.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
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
            preview_cancel: Mutex::new(None),
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_platform,
            quit_app,
            check_ffmpeg,
            inspect_video,
            generate_previews_batch,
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
