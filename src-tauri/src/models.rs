use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegStatus {
    pub available: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoInfo {
    pub path: String,
    #[serde(default)]
    pub media_url: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_codec: String,
    pub audio_codec: Option<String>,
    pub bitrate_bps: u64,
    pub has_audio: bool,
    pub format_name: String,
    pub thumbnail_data_url: Option<String>,
    pub presets: Vec<SizePreset>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SizePreset {
    pub id: String,
    pub target_size_mb: u64,
    pub estimated_bytes: u64,
    pub estimated_reduction_pct: f64,
    pub max_height: u32,
    pub output_width: u32,
    pub output_height: u32,
    pub video_bitrate_kbps: u64,
    pub audio_bitrate_kbps: u64,
    pub recommended: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewPresetTarget {
    pub preset_id: String,
    pub target_size_mb: u64,
    pub max_height: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OriginalPreviewResult {
    pub batch_id: String,
    pub preview_path: String,
    #[serde(default)]
    pub media_url: String,
    pub start_secs: f64,
    pub clip_duration_secs: f64,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewClipResult {
    pub batch_id: String,
    pub preset_id: String,
    pub target_size_mb: u64,
    pub preview_path: String,
    #[serde(default)]
    pub media_url: String,
    pub preview_bytes: u64,
    pub estimated_total_bytes: u64,
    pub estimated_reduction_pct: f64,
    pub start_secs: f64,
    pub clip_duration_secs: f64,
    pub width: u32,
    pub height: u32,
    pub video_bitrate_kbps: u64,
    pub audio_bitrate_kbps: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionRequest {
    pub job_id: String,
    pub preset_id: String,
    pub input_path: String,
    pub target_size_mb: u64,
    pub max_height: Option<u32>,
    pub two_pass: bool,
    pub speed_preset: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionProgress {
    pub job_id: String,
    pub phase: String,
    pub pass: u8,
    pub total_passes: u8,
    pub percent: f64,
    pub out_time_secs: f64,
    pub speed: String,
    pub current_size_bytes: u64,
    pub eta_secs: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressionResult {
    pub job_id: String,
    pub preset_id: String,
    pub target_size_mb: u64,
    pub input_path: String,
    pub output_path: String,
    #[serde(default)]
    pub media_url: String,
    pub suggested_file_name: String,
    pub original_bytes: u64,
    pub compressed_bytes: u64,
    pub reduction_percent: f64,
    pub compression_ratio: f64,
    pub width: u32,
    pub height: u32,
    pub video_bitrate_kbps: u64,
    pub audio_bitrate_kbps: u64,
    pub duration_secs: f64,
    pub elapsed_secs: f64,
    pub two_pass: bool,
    pub thumbnail_data_url: Option<String>,
}
