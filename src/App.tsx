import { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  FolderOpen,
  Globe,
  HelpCircle,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";

import { HelpModal } from "./components/HelpModal";
import { detectInitialLanguage, translations } from "./i18n";
import {
  CompressionProgress,
  CompressionResult,
  FfmpegStatus,
  Language,
  VideoInfo,
} from "./types";
import { formatBitrate, formatBytes, formatDuration, parentDir } from "./utils/format";

const VIDEO_EXTENSIONS = [
  "mp4",
  "mov",
  "mkv",
  "avi",
  "webm",
  "m4v",
  "mts",
  "m2ts",
  "ts",
  "flv",
  "wmv",
  "3gp",
];

function createJobId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function App() {
  const [lang, setLang] = useState<Language>(detectInitialLanguage);
  const t = translations[lang];

  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [useCustom, setUseCustom] = useState(false);
  const [customMb, setCustomMb] = useState<number>(100);
  const [maxHeight, setMaxHeight] = useState<string>("auto");
  const [twoPass, setTwoPass] = useState<boolean>(true);
  const [speedPreset, setSpeedPreset] = useState<string>("medium");

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<CompressionProgress | null>(null);

  const [variants, setVariants] = useState<CompressionResult[]>([]);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<"compressed" | "original">("compressed");

  const refreshFfmpeg = useCallback(async () => {
    try {
      const status = await invoke<FfmpegStatus>("check_ffmpeg");
      setFfmpegStatus(status);
    } catch (err) {
      setErrorMsg(String(err));
    }
  }, []);

  useEffect(() => {
    refreshFfmpeg();
    return () => {
      invoke("cleanup_temp_workspace").catch(() => {});
    };
  }, [refreshFfmpeg]);

  useEffect(() => {
    const unlistenPromise = listen<CompressionProgress>("compression-progress", (event) => {
      setProgress(event.payload);
    });
    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  const loadVideoPath = useCallback(async (path: string) => {
    setErrorMsg(null);
    setInspecting(true);
    try {
      const info = await invoke<VideoInfo>("inspect_video", { path });
      setVideoInfo(info);
      setVariants([]);
      setActiveVariantId(null);
      setPreviewTab("original");
      const rec = info.presets.find((p) => p.recommended) ?? info.presets[0];
      if (rec) {
        setSelectedPresetId(rec.id);
        setUseCustom(false);
        setCustomMb(rec.targetSizeMb);
      } else {
        setUseCustom(true);
        setCustomMb(Math.max(10, Math.round(info.sizeBytes / (1024 * 1024) / 4)));
      }
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setInspecting(false);
    }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === "over" || event.payload.type === "enter") {
          setIsDragging(true);
        } else if (event.payload.type === "leave") {
          setIsDragging(false);
        } else if (event.payload.type === "drop") {
          setIsDragging(false);
          const dropped = event.payload.paths?.[0];
          if (dropped) {
            loadVideoPath(dropped);
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, [loadVideoPath]);

  const handleBrowseVideo = async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Video", extensions: VIDEO_EXTENSIONS }],
    });
    if (typeof selected === "string") {
      await loadVideoPath(selected);
    }
  };

  const selectedPreset = useMemo(() => {
    if (!videoInfo) return null;
    return videoInfo.presets.find((p) => p.id === selectedPresetId) ?? null;
  }, [videoInfo, selectedPresetId]);

  const effectiveTargetMb = useMemo(() => {
    if (useCustom) {
      return Math.max(1, Math.round(customMb || 1));
    }
    return selectedPreset?.targetSizeMb ?? 100;
  }, [useCustom, customMb, selectedPreset]);

  const activeVariant = useMemo(() => {
    if (!variants.length) return null;
    return variants.find((v) => v.jobId === activeVariantId) ?? variants[variants.length - 1];
  }, [variants, activeVariantId]);

  const handleCompress = async () => {
    if (!videoInfo || activeJobId) return;
    setErrorMsg(null);
    const jobId = createJobId();
    setActiveJobId(jobId);
    setProgress({
      jobId,
      phase: twoPass ? "analyzing" : "encoding",
      pass: 1,
      totalPasses: twoPass ? 2 : 1,
      percent: 0,
      outTimeSecs: 0,
      speed: "—",
      currentSizeBytes: 0,
      etaSecs: null,
    });

    const parsedMaxHeight =
      maxHeight === "auto"
        ? null
        : maxHeight === "original"
          ? 0
          : Number(maxHeight);

    try {
      const result = await invoke<CompressionResult>("compress_video_job", {
        request: {
          jobId,
          presetId: useCustom ? `custom_${effectiveTargetMb}mb` : (selectedPreset?.id ?? "custom"),
          inputPath: videoInfo.path,
          targetSizeMb: effectiveTargetMb,
          maxHeight: parsedMaxHeight,
          twoPass,
          speedPreset,
        },
      });
      setVariants((prev) => [...prev, result]);
      setActiveVariantId(result.jobId);
      setPreviewTab("compressed");
    } catch (err) {
      const msg = String(err);
      if (msg.includes("CANCELLED")) {
        setErrorMsg(t.cancelledMessage);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setActiveJobId(null);
      setProgress(null);
    }
  };

  const handleCancel = async () => {
    if (!activeJobId) return;
    try {
      await invoke("cancel_compression_job", { jobId: activeJobId });
    } catch {
      // ignore
    }
  };

  const handleSaveVariant = async (variant: CompressionResult) => {
    const dir = parentDir(variant.inputPath);
    const defaultPath = dir ? `${dir}/${variant.suggestedFileName}` : variant.suggestedFileName;
    const destination = await save({
      defaultPath,
      filters: [{ name: "MP4 Video", extensions: ["mp4"] }],
    });
    if (!destination) return;
    try {
      await invoke("save_compressed_file", {
        sourcePath: variant.outputPath,
        destinationPath: destination,
      });
      setVariants((prev) =>
        prev.map((v) => (v.jobId === variant.jobId ? { ...v, savedPath: destination } : v)),
      );
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const handleRemoveVariant = async (variant: CompressionResult) => {
    try {
      await invoke("delete_temp_file", { path: variant.outputPath });
    } catch {
      // ignore
    }
    setVariants((prev) => {
      const next = prev.filter((v) => v.jobId !== variant.jobId);
      if (activeVariantId === variant.jobId) {
        setActiveVariantId(next.length ? next[next.length - 1].jobId : null);
        if (!next.length) setPreviewTab("original");
      }
      return next;
    });
  };

  const previewVideoSrc = useMemo(() => {
    if (previewTab === "compressed" && activeVariant) {
      return convertFileSrc(activeVariant.outputPath);
    }
    if (videoInfo) {
      return convertFileSrc(videoInfo.path);
    }
    return "";
  }, [previewTab, activeVariant, videoInfo]);

  const previewPoster = useMemo(() => {
    if (previewTab === "compressed" && activeVariant?.thumbnailDataUrl) {
      return activeVariant.thumbnailDataUrl;
    }
    return videoInfo?.thumbnailDataUrl ?? undefined;
  }, [previewTab, activeVariant, videoInfo]);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-logo">
            <Scissors size={20} />
          </div>
          <div className="brand-text">
            <h1>
              {t.appName}
              <span className="version-pill">v0.1.0</span>
            </h1>
            <p>{t.tagline}</p>
          </div>
        </div>

        <div className="header-actions">
          {ffmpegStatus && (
            <span className={`status-pill ${ffmpegStatus.available ? "ok" : "warn"}`}>
              {ffmpegStatus.available ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              {ffmpegStatus.available ? t.ffmpegReady : "FFmpeg"}
            </span>
          )}

          <div className="lang-select-wrap">
            <Globe size={14} />
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value as Language)}
              aria-label="Language"
            >
              {(Object.keys(t.languageNames) as Language[]).map((code) => (
                <option key={code} value={code}>
                  {t.languageNames[code]}
                </option>
              ))}
            </select>
          </div>

          <button type="button" className="btn-secondary" onClick={() => setHelpOpen(true)}>
            <HelpCircle size={15} />
            <span>{t.helpButton}</span>
          </button>
        </div>
      </header>

      <main className="app-main">
        {ffmpegStatus && !ffmpegStatus.available && (
          <div className="alert-banner warning">
            <div className="alert-content">
              <AlertTriangle size={18} />
              <div>
                <strong>{t.ffmpegMissingTitle}</strong>
                <span>{t.ffmpegMissingDesc}</span>
              </div>
            </div>
            <button type="button" className="btn-secondary" onClick={refreshFfmpeg}>
              <RefreshCw size={14} />
              <span>{t.ffmpegRecheck}</span>
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="alert-banner error">
            <div className="alert-content">
              <XCircle size={18} />
              <div>
                <strong>{t.errorTitle}</strong>
                <span>{errorMsg}</span>
              </div>
            </div>
            <button type="button" className="icon-btn" onClick={() => setErrorMsg(null)}>
              <XCircle size={16} />
            </button>
          </div>
        )}

        {!videoInfo ? (
          <div className="dropzone-container">
            <div className={`dropzone ${isDragging ? "dragging" : ""}`}>
              <div className="dropzone-icon">
                {inspecting ? <Loader2 size={32} className="spin" /> : <UploadCloud size={32} />}
              </div>
              <h2>{inspecting ? t.analyzingVideo : t.dropTitle}</h2>
              <p>{t.dropSubtitle}</p>
              <button
                type="button"
                className="btn-primary"
                onClick={handleBrowseVideo}
                disabled={inspecting || !ffmpegStatus?.available}
              >
                <Film size={16} />
                <span>{t.chooseVideo}</span>
              </button>
              <span className="dropzone-formats">{t.dropFormats}</span>
            </div>
          </div>
        ) : (
          <div className="workspace-grid">
            {/* Left panel: source info + size proposals + options */}
            <section className="panel left-panel">
              <div className="source-card">
                {videoInfo.thumbnailDataUrl ? (
                  <img
                    src={videoInfo.thumbnailDataUrl}
                    alt={videoInfo.fileName}
                    className="source-thumb"
                  />
                ) : (
                  <div className="source-thumb" />
                )}
                <div className="source-meta">
                  <div className="source-title-row">
                    <span className="source-filename" title={videoInfo.path}>
                      {videoInfo.fileName}
                    </span>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleBrowseVideo}
                      disabled={Boolean(activeJobId)}
                    >
                      {t.changeVideo}
                    </button>
                  </div>
                  <div className="source-stats">
                    <span className="chip highlight">{formatBytes(videoInfo.sizeBytes)}</span>
                    <span className="chip">
                      {videoInfo.width}×{videoInfo.height}
                    </span>
                    <span className="chip">{formatDuration(videoInfo.durationSecs)}</span>
                    <span className="chip">
                      {videoInfo.videoCodec.toUpperCase()}
                      {videoInfo.audioCodec ? ` + ${videoInfo.audioCodec.toUpperCase()}` : ""}
                    </span>
                    <span className="chip">{formatBitrate(videoInfo.bitrateBps)}</span>
                    {videoInfo.fps > 0 && <span className="chip">{videoInfo.fps} fps</span>}
                  </div>
                </div>
              </div>

              <div className="section-header">
                <h2>{t.targetSizesTitle}</h2>
                <p>{t.targetSizesSubtitle}</p>
              </div>

              <div className="preset-list">
                {videoInfo.presets.map((preset) => {
                  const isSelected = !useCustom && selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`preset-card ${isSelected ? "selected" : ""}`}
                      onClick={() => {
                        setUseCustom(false);
                        setSelectedPresetId(preset.id);
                      }}
                      disabled={Boolean(activeJobId)}
                    >
                      <div className="preset-main">
                        <div className="preset-title-line">
                          <span>
                            ~{preset.targetSizeMb} {t.customSizeUnit}
                          </span>
                          {preset.recommended && (
                            <span className="pod-badge">{t.recommendedBadge}</span>
                          )}
                        </div>
                        <span className="preset-sub">
                          {preset.outputWidth}×{preset.outputHeight} • {preset.videoBitrateKbps} kbps
                          {preset.audioBitrateKbps > 0 ? ` + ${preset.audioBitrateKbps}k AAC` : ""}
                        </span>
                      </div>
                      <span className="preset-reduction">-{preset.estimatedReductionPct}%</span>
                    </button>
                  );
                })}

                <div
                  className={`custom-size-row ${useCustom ? "selected" : ""}`}
                  onClick={() => !activeJobId && setUseCustom(true)}
                >
                  <div>
                    <strong style={{ fontSize: "13px" }}>{t.customSizeLabel}</strong>
                    <div className="preset-sub">{t.useCustomSize}</div>
                  </div>
                  <div className="custom-input-group">
                    <input
                      type="number"
                      min={1}
                      max={4000}
                      value={customMb}
                      disabled={Boolean(activeJobId)}
                      onFocus={() => setUseCustom(true)}
                      onChange={(e) => {
                        setUseCustom(true);
                        setCustomMb(Math.max(1, Number(e.target.value) || 1));
                      }}
                    />
                    <span style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                      {t.customSizeUnit}
                    </span>
                  </div>
                </div>
              </div>

              <div className="options-box">
                <div className="option-row">
                  <span>{t.resolutionCapLabel}</span>
                  <select
                    value={maxHeight}
                    onChange={(e) => setMaxHeight(e.target.value)}
                    disabled={Boolean(activeJobId)}
                  >
                    <option value="auto">{t.resAuto}</option>
                    <option value="1080">1080p (Full HD)</option>
                    <option value="720">720p (HD POD)</option>
                    <option value="480">480p (Compact)</option>
                    <option value="original">{t.resOriginal}</option>
                  </select>
                </div>

                <div className="option-row">
                  <span>{t.speedLabel}</span>
                  <select
                    value={speedPreset}
                    onChange={(e) => setSpeedPreset(e.target.value)}
                    disabled={Boolean(activeJobId)}
                  >
                    <option value="fast">{t.speedFast}</option>
                    <option value="medium">{t.speedMedium}</option>
                    <option value="slow">{t.speedSlow}</option>
                  </select>
                </div>

                <label className="toggle-label">
                  <div>
                    <span>{t.twoPassLabel}</span>
                    <small>{t.twoPassHint}</small>
                  </div>
                  <input
                    type="checkbox"
                    checked={twoPass}
                    onChange={(e) => setTwoPass(e.target.checked)}
                    disabled={Boolean(activeJobId)}
                  />
                </label>
              </div>

              {activeJobId && progress ? (
                <div className="progress-card">
                  <div className="progress-top">
                    <span>
                      {progress.phase === "analyzing" ? t.phaseAnalyzing : t.phaseEncoding} (
                      {t.passLabel} {progress.pass}/{progress.totalPasses})
                    </span>
                    <span>{progress.percent.toFixed(1)}%</span>
                  </div>
                  <div className="progress-bar-track">
                    <div
                      className="progress-bar-fill"
                      style={{ width: `${Math.min(100, progress.percent)}%` }}
                    />
                  </div>
                  <div className="progress-meta">
                    <span>
                      {t.speedMetric}: {progress.speed}
                    </span>
                    <span>
                      {t.etaMetric}:{" "}
                      {progress.etaSecs !== null ? formatDuration(progress.etaSecs) : "—"}
                    </span>
                  </div>
                  <button type="button" className="btn-danger" onClick={handleCancel}>
                    <XCircle size={14} />
                    <span>{t.cancelButton}</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={handleCompress}
                  disabled={!ffmpegStatus?.available}
                  style={{ padding: "12px 16px" }}
                >
                  <Play size={16} />
                  <span>
                    {t.compressButton} {effectiveTargetMb} {t.customSizeUnit}
                  </span>
                </button>
              )}
            </section>

            {/* Right panel: preview & results */}
            <section className="panel right-panel">
              <div className="preview-header">
                <div className="section-header">
                  <h2>{t.previewTitle}</h2>
                </div>
                <div className="tab-group">
                  <button
                    type="button"
                    className={`tab-btn ${previewTab === "compressed" ? "active" : ""}`}
                    onClick={() => setPreviewTab("compressed")}
                    disabled={!activeVariant}
                  >
                    {t.previewCompressedTab}
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${previewTab === "original" ? "active" : ""}`}
                    onClick={() => setPreviewTab("original")}
                  >
                    {t.previewOriginalTab}
                  </button>
                </div>
              </div>

              {variants.length > 0 && (
                <div className="variants-shelf" aria-label={t.variantsTitle}>
                  {variants.map((variant) => {
                    const isCurrent = activeVariant?.jobId === variant.jobId;
                    return (
                      <button
                        key={variant.jobId}
                        type="button"
                        className={`variant-pill ${isCurrent ? "active" : ""}`}
                        onClick={() => {
                          setActiveVariantId(variant.jobId);
                          setPreviewTab("compressed");
                        }}
                      >
                        <span>{formatBytes(variant.compressedBytes)}</span>
                        <span className="variant-pct">-{variant.reductionPercent}%</span>
                        <span style={{ color: "var(--text-muted)", fontWeight: 500 }}>
                          ({variant.width}×{variant.height})
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {activeVariant ? (
                <div className="metrics-grid">
                  <div className="metric-box">
                    <span className="metric-label">{t.originalSize}</span>
                    <span className="metric-value">{formatBytes(activeVariant.originalBytes)}</span>
                    <span className="metric-sub">
                      {videoInfo.width}×{videoInfo.height}
                    </span>
                  </div>
                  <div className="metric-box accent-box">
                    <span className="metric-label">{t.compressedSizeLabel}</span>
                    <span className="metric-value green">
                      {formatBytes(activeVariant.compressedBytes)}
                    </span>
                    <span className="metric-sub">
                      {activeVariant.width}×{activeVariant.height} • {activeVariant.videoBitrateKbps}{" "}
                      kbps
                    </span>
                  </div>
                  <div className="metric-box accent-box">
                    <span className="metric-label">{t.reductionLabel}</span>
                    <span className="metric-value green">-{activeVariant.reductionPercent}%</span>
                    <span className="metric-sub">
                      {t.ratioLabel}: {activeVariant.compressionRatio}×
                    </span>
                  </div>
                  <div className="metric-box">
                    <span className="metric-label">{t.encodingTimeLabel}</span>
                    <span className="metric-value">{activeVariant.elapsedSecs}s</span>
                    <span className="metric-sub">
                      MP4 H.264 / AAC {activeVariant.twoPass ? "• 2-pass" : ""}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="empty-preview-hint">
                  <strong>{t.noPreviewYetTitle}</strong>
                  <span>{t.noPreviewYetDesc}</span>
                </div>
              )}

              <div className="video-stage">
                <video
                  key={previewVideoSrc}
                  controls
                  playsInline
                  preload="metadata"
                  src={previewVideoSrc}
                  poster={previewPoster}
                />
              </div>

              <div className="video-caption">
                <span>{t.playbackFallbackHint}</span>
              </div>

              {activeVariant && (
                <div className="save-bar">
                  <div className="save-actions">
                    <button
                      type="button"
                      className="btn-success"
                      onClick={() => handleSaveVariant(activeVariant)}
                    >
                      <Download size={16} />
                      <span>{t.saveAsButton}</span>
                    </button>
                    {activeVariant.savedPath && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => revealItemInDir(activeVariant.savedPath!)}
                      >
                        <FolderOpen size={15} />
                        <span>{t.revealInFolder}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => handleRemoveVariant(activeVariant)}
                      title={t.removeVariant}
                    >
                      <Trash2 size={15} />
                      <span>{t.removeVariant}</span>
                    </button>
                  </div>

                  {activeVariant.savedPath && (
                    <span className="saved-badge" title={activeVariant.savedPath}>
                      {t.savedSuccess} {activeVariant.savedPath}
                    </span>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <footer className="app-footer">
        <span>{t.footerMeta}</span>
        <span>H.264 / AAC • MP4 +faststart</span>
      </footer>

      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} t={t} />
    </div>
  );
}

export default App;
