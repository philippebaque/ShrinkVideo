export type Language = "fr" | "en" | "de" | "es" | "it";

export interface FfmpegStatus {
  available: boolean;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  ffmpegVersion: string | null;
  source: string;
}

export interface SizePreset {
  id: string;
  targetSizeMb: number;
  estimatedBytes: number;
  estimatedReductionPct: number;
  maxHeight: number;
  outputWidth: number;
  outputHeight: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  recommended: boolean;
}

export interface VideoInfo {
  path: string;
  mediaUrl: string;
  fileName: string;
  sizeBytes: number;
  durationSecs: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  bitrateBps: number;
  hasAudio: boolean;
  formatName: string;
  thumbnailDataUrl: string | null;
  presets: SizePreset[];
}

export interface OriginalPreviewResult {
  batchId: string;
  previewPath: string;
  mediaUrl: string;
  startSecs: number;
  clipDurationSecs: number;
  width: number;
  height: number;
}

export interface PreviewClipResult {
  batchId: string;
  presetId: string;
  targetSizeMb: number;
  previewPath: string;
  mediaUrl: string;
  previewBytes: number;
  estimatedTotalBytes: number;
  estimatedReductionPct: number;
  startSecs: number;
  clipDurationSecs: number;
  width: number;
  height: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
}

export interface CompressionProgress {
  jobId: string;
  phase: "analyzing" | "encoding" | "done";
  pass: number;
  totalPasses: number;
  percent: number;
  outTimeSecs: number;
  speed: string;
  currentSizeBytes: number;
  etaSecs: number | null;
}

export interface CompressionResult {
  jobId: string;
  presetId: string;
  targetSizeMb: number;
  inputPath: string;
  outputPath: string;
  mediaUrl: string;
  suggestedFileName: string;
  originalBytes: number;
  compressedBytes: number;
  reductionPercent: number;
  compressionRatio: number;
  width: number;
  height: number;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  durationSecs: number;
  elapsedSecs: number;
  twoPass: boolean;
  thumbnailDataUrl: string | null;
  savedPath?: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  downloadUrl: string;
  releaseNotes: string;
  publishedAt: string;
}
