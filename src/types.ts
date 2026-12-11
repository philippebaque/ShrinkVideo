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
