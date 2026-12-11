import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  Film,
  FolderOpen,
  Globe,
  HelpCircle,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  UploadCloud,
  Volume2,
  XCircle,
} from "lucide-react";

import { HelpModal } from "./components/HelpModal";
import { UpdateModal } from "./components/UpdateModal";
import { detectInitialLanguage, translations } from "./i18n";
import {
  CompressionProgress,
  CompressionResult,
  FfmpegStatus,
  Language,
  OriginalPreviewResult,
  PreviewClipResult,
  UpdateInfo,
  VideoInfo,
} from "./types";
import { formatBitrate, formatBytes, formatDuration, parentDir } from "./utils/format";
import { APP_VERSION, checkLatestRelease } from "./utils/updater";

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

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseMaxHeightOption(value: string): number | null {
  if (value === "auto") return null;
  if (value === "original") return 0;
  return Number(value);
}

export function App() {
  const [lang, setLang] = useState<Language>(detectInitialLanguage);
  const t = translations[lang];

  const [platform, setPlatform] = useState<string>("macos");
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [upToDateNotice, setUpToDateNotice] = useState(false);

  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [useCustom, setUseCustom] = useState(false);
  const [customMb, setCustomMb] = useState<number>(100);
  const [maxHeight, setMaxHeight] = useState<string>("auto");
  const [twoPass, setTwoPass] = useState<boolean>(true);
  const [speedPreset, setSpeedPreset] = useState<string>("medium");

  const activeBatchIdRef = useRef<string>("");
  const [previewsById, setPreviewsById] = useState<Record<string, PreviewClipResult>>({});
  const [originalPreview, setOriginalPreview] = useState<OriginalPreviewResult | null>(null);
  const [generatingPreviews, setGeneratingPreviews] = useState(false);
  const [generatingCustomPreview, setGeneratingCustomPreview] = useState(false);

  // Side-by-side synchronized playback state
  const compressedVideoRef = useRef<HTMLVideoElement | null>(null);
  const originalVideoRef = useRef<HTMLVideoElement | null>(null);
  const syncLockRef = useRef(false);
  const [syncPlaying, setSyncPlaying] = useState(false);
  const [syncTime, setSyncTime] = useState(0);
  const [syncDuration, setSyncDuration] = useState(20);
  const [audioSource, setAudioSource] = useState<"compressed" | "original" | "muted">("compressed");

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<CompressionProgress | null>(null);

  const [variants, setVariants] = useState<CompressionResult[]>([]);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<"quick" | "full" | "original">("quick");

  const refreshFfmpeg = useCallback(async () => {
    try {
      const status = await invoke<FfmpegStatus>("check_ffmpeg");
      setFfmpegStatus(status);
    } catch (err) {
      setErrorMsg(String(err));
    }
  }, []);

  const runUpdateCheck = useCallback(async (detectedPlatform: string, manual: boolean) => {
    setCheckingUpdates(true);
    setUpToDateNotice(false);
    try {
      const update = await checkLatestRelease(detectedPlatform);
      if (update) {
        setAvailableUpdate(update);
        setUpdateModalOpen(true);
      } else if (manual) {
        setUpToDateNotice(true);
      }
    } catch {
      // ignore offline/network errors silently during background check
    } finally {
      setCheckingUpdates(false);
    }
  }, []);

  useEffect(() => {
    refreshFfmpeg();
    invoke<string>("get_platform")
      .then((osName) => {
        setPlatform(osName);
        runUpdateCheck(osName, false);
      })
      .catch(() => {
        runUpdateCheck("macos", false);
      });

    return () => {
      invoke("cancel_previews").catch(() => {});
      invoke("cleanup_temp_workspace").catch(() => {});
    };
  }, [refreshFfmpeg, runUpdateCheck]);

  useEffect(() => {
    const unlistenProgress = listen<CompressionProgress>("compression-progress", (event) => {
      setProgress(event.payload);
    });
    const unlistenOriginal = listen<OriginalPreviewResult>("original-preview-ready", (event) => {
      const orig = event.payload;
      if (orig.batchId !== activeBatchIdRef.current) return;
      setOriginalPreview(orig);
      setSyncDuration(orig.clipDurationSecs);
    });
    const unlistenPreview = listen<PreviewClipResult>("preview-ready", (event) => {
      const clip = event.payload;
      if (clip.batchId !== activeBatchIdRef.current) return;
      setPreviewsById((prev) => ({
        ...prev,
        [clip.presetId]: clip,
      }));
    });
    const unlistenBatchDone = listen<string>("preview-batch-done", (event) => {
      if (event.payload === activeBatchIdRef.current) {
        setGeneratingPreviews(false);
      }
    });

    return () => {
      unlistenProgress.then((fn) => fn());
      unlistenOriginal.then((fn) => fn());
      unlistenPreview.then((fn) => fn());
      unlistenBatchDone.then((fn) => fn());
    };
  }, []);

  const startBatchPreviews = useCallback(
    async (info: VideoInfo, heightOpt: string, keepOriginal: boolean) => {
      const batchId = createId("prev");
      activeBatchIdRef.current = batchId;
      setPreviewsById({});
      if (!keepOriginal) {
        setOriginalPreview(null);
      }
      setSyncPlaying(false);
      setSyncTime(0);
      setGeneratingPreviews(true);

      const cap = parseMaxHeightOption(heightOpt);
      const orderedPresets = [...info.presets].sort(
        (a, b) => Number(b.recommended) - Number(a.recommended),
      );
      const targets = orderedPresets.map((p) => ({
        presetId: p.id,
        targetSizeMb: p.targetSizeMb,
        maxHeight: cap,
      }));

      try {
        await invoke("generate_previews_batch", {
          batchId,
          videoInfo: info,
          targets,
        });
      } catch {
        if (activeBatchIdRef.current === batchId) {
          setGeneratingPreviews(false);
        }
      }
    },
    [],
  );

  const loadVideoPath = useCallback(
    async (path: string) => {
      setErrorMsg(null);
      setInspecting(true);
      await invoke("cancel_previews").catch(() => {});
      try {
        const info = await invoke<VideoInfo>("inspect_video", { path });
        setVideoInfo(info);
        setVariants([]);
        setActiveVariantId(null);
        setMaxHeight("auto");
        setOriginalPreview(null);
        setSyncPlaying(false);
        setSyncTime(0);
        setSyncDuration(Math.min(20, info.durationSecs || 20));

        const rec = info.presets.find((p) => p.recommended) ?? info.presets[0];
        if (rec) {
          setSelectedPresetId(rec.id);
          setUseCustom(false);
          setCustomMb(rec.targetSizeMb);
        } else {
          setUseCustom(true);
          setCustomMb(Math.max(10, Math.round(info.sizeBytes / (1024 * 1024) / 4)));
        }

        setPreviewTab("quick");
        void startBatchPreviews(info, "auto", false);
      } catch (err) {
        setErrorMsg(String(err));
      } finally {
        setInspecting(false);
      }
    },
    [startBatchPreviews],
  );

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
            void loadVideoPath(dropped);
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

  const handleMaxHeightChange = (nextHeight: string) => {
    setMaxHeight(nextHeight);
    if (videoInfo && !activeJobId) {
      void startBatchPreviews(videoInfo, nextHeight, false);
    }
  };

  const handlePreviewCustomSize = async () => {
    if (!videoInfo || generatingCustomPreview || activeJobId) return;
    setUseCustom(true);
    setGeneratingCustomPreview(true);
    setErrorMsg(null);
    const targetMb = Math.max(1, Math.round(customMb || 1));
    const batchId = activeBatchIdRef.current || createId("prev");
    activeBatchIdRef.current = batchId;

    try {
      const clip = await invoke<PreviewClipResult>("generate_single_preview", {
        batchId,
        videoInfo,
        target: {
          presetId: "custom",
          targetSizeMb: targetMb,
          maxHeight: parseMaxHeightOption(maxHeight),
        },
      });
      setPreviewsById((prev) => ({ ...prev, custom: clip }));
      setPreviewTab("quick");
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setGeneratingCustomPreview(false);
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

  const activeQuickPreview = useMemo(() => {
    const key = useCustom ? "custom" : selectedPresetId;
    return previewsById[key] ?? null;
  }, [previewsById, useCustom, selectedPresetId]);

  const activeVariant = useMemo(() => {
    if (!variants.length) return null;
    return variants.find((v) => v.jobId === activeVariantId) ?? variants[variants.length - 1];
  }, [variants, activeVariantId]);

  // Synchronized side-by-side playback controls
  const quickCompressedSrc = useMemo(() => {
    return activeQuickPreview ? convertFileSrc(activeQuickPreview.previewPath) : "";
  }, [activeQuickPreview]);

  const quickOriginalSrc = useMemo(() => {
    return originalPreview ? convertFileSrc(originalPreview.previewPath) : "";
  }, [originalPreview]);

  // Keep audio muted appropriately to prevent echo
  useEffect(() => {
    if (compressedVideoRef.current) {
      compressedVideoRef.current.muted = audioSource !== "compressed";
    }
    if (originalVideoRef.current) {
      originalVideoRef.current.muted = audioSource !== "original";
    }
  }, [audioSource, quickCompressedSrc, quickOriginalSrc, previewTab]);

  // When switching between target sizes in side-by-side mode, re-align left video with right video
  const handleCompressedLoadedData = () => {
    const comp = compressedVideoRef.current;
    const orig = originalVideoRef.current;
    if (!comp) return;
    comp.muted = audioSource !== "compressed";
    if (orig && Number.isFinite(orig.currentTime)) {
      comp.currentTime = orig.currentTime;
      if (!orig.paused) {
        comp.play().catch(() => {});
      }
    }
  };

  const toggleSyncPlay = async () => {
    const comp = compressedVideoRef.current;
    const orig = originalVideoRef.current;
    if (!comp && !orig) return;

    syncLockRef.current = true;
    try {
      if (syncPlaying) {
        comp?.pause();
        orig?.pause();
        setSyncPlaying(false);
      } else {
        const targetTime =
          (comp?.ended || orig?.ended) ? 0 : (orig?.currentTime ?? comp?.currentTime ?? 0);
        if (comp) comp.currentTime = targetTime;
        if (orig) orig.currentTime = targetTime;
        await Promise.allSettled([comp?.play(), orig?.play()]);
        setSyncPlaying(true);
      }
    } finally {
      setTimeout(() => {
        syncLockRef.current = false;
      }, 100);
    }
  };

  const handleSyncRestart = async () => {
    const comp = compressedVideoRef.current;
    const orig = originalVideoRef.current;
    syncLockRef.current = true;
    try {
      if (comp) comp.currentTime = 0;
      if (orig) orig.currentTime = 0;
      setSyncTime(0);
      if (syncPlaying) {
        await Promise.allSettled([comp?.play(), orig?.play()]);
      }
    } finally {
      setTimeout(() => {
        syncLockRef.current = false;
      }, 100);
    }
  };

  const handleSyncSeek = (nextTime: number) => {
    const comp = compressedVideoRef.current;
    const orig = originalVideoRef.current;
    syncLockRef.current = true;
    setSyncTime(nextTime);
    if (comp) comp.currentTime = nextTime;
    if (orig) orig.currentTime = nextTime;
    setTimeout(() => {
      syncLockRef.current = false;
    }, 80);
  };

  const handleLeadTimeUpdate = (source: "compressed" | "original") => {
    const lead = source === "compressed" ? compressedVideoRef.current : originalVideoRef.current;
    const follow = source === "compressed" ? originalVideoRef.current : compressedVideoRef.current;
    if (!lead) return;

    setSyncTime(lead.currentTime);
    if (Number.isFinite(lead.duration) && lead.duration > 0) {
      setSyncDuration(lead.duration);
    }

    if (!syncLockRef.current && follow && Math.abs(follow.currentTime - lead.currentTime) > 0.18) {
      follow.currentTime = lead.currentTime;
    }
  };

  const handleChildPlayPause = (source: "compressed" | "original", playing: boolean) => {
    if (syncLockRef.current) return;
    const other = source === "compressed" ? originalVideoRef.current : compressedVideoRef.current;
    const lead = source === "compressed" ? compressedVideoRef.current : originalVideoRef.current;
    syncLockRef.current = true;
    setSyncPlaying(playing);
    if (other && lead) {
      if (Math.abs(other.currentTime - lead.currentTime) > 0.15) {
        other.currentTime = lead.currentTime;
      }
      if (playing) {
        other.play().catch(() => {});
      } else {
        other.pause();
      }
    }
    setTimeout(() => {
      syncLockRef.current = false;
    }, 100);
  };

  const handleCompress = async () => {
    if (!videoInfo || activeJobId) return;
    setErrorMsg(null);
    const jobId = createId("job");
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

    try {
      const result = await invoke<CompressionResult>("compress_video_job", {
        request: {
          jobId,
          presetId: useCustom ? `custom_${effectiveTargetMb}mb` : (selectedPreset?.id ?? "custom"),
          inputPath: videoInfo.path,
          targetSizeMb: effectiveTargetMb,
          maxHeight: parseMaxHeightOption(maxHeight),
          twoPass,
          speedPreset,
        },
      });
      setVariants((prev) => [...prev, result]);
      setActiveVariantId(result.jobId);
      setPreviewTab("full");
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
        if (!next.length) setPreviewTab("quick");
      }
      return next;
    });
  };

  const handleDownloadAndQuit = async () => {
    if (!availableUpdate) return;
    try {
      await openUrl(availableUpdate.downloadUrl);
    } finally {
      setTimeout(() => {
        invoke("quit_app").catch(() => {});
      }, 250);
    }
  };

  const handleOpenReleasePage = async () => {
    if (!availableUpdate) return;
    await openUrl(availableUpdate.downloadUrl);
  };

  const singleVideoSrc = useMemo(() => {
    if (previewTab === "full" && activeVariant) {
      return convertFileSrc(activeVariant.outputPath);
    }
    if (videoInfo) {
      return convertFileSrc(videoInfo.path);
    }
    return "";
  }, [previewTab, activeVariant, videoInfo]);

  const singlePoster = useMemo(() => {
    if (previewTab === "full" && activeVariant?.thumbnailDataUrl) {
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
              <span className="version-pill">v{APP_VERSION}</span>
            </h1>
            <p>{t.tagline}</p>
          </div>
        </div>

        <div className="header-actions">
          {availableUpdate && (
            <button
              type="button"
              className="update-badge-btn"
              onClick={() => setUpdateModalOpen(true)}
            >
              <Sparkles size={13} />
              <span>
                {t.updateAvailableBadge} (v{availableUpdate.latestVersion})
              </span>
            </button>
          )}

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
            {/* Left panel: source info + size proposals with 20s preview status + options */}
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
                  const readyPreview = previewsById[preset.id];
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`preset-card ${isSelected ? "selected" : ""}`}
                      onClick={() => {
                        setUseCustom(false);
                        setSelectedPresetId(preset.id);
                        setPreviewTab("quick");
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
                          {readyPreview
                            ? `${readyPreview.width}×${readyPreview.height} • ${readyPreview.videoBitrateKbps} kbps`
                            : `${preset.outputWidth}×${preset.outputHeight} • ${preset.videoBitrateKbps} kbps`}
                          {preset.audioBitrateKbps > 0 ? ` + ${preset.audioBitrateKbps}k AAC` : ""}
                        </span>
                      </div>
                      <div className="preset-right-col">
                        <span className="preset-reduction">
                          -
                          {readyPreview
                            ? readyPreview.estimatedReductionPct
                            : preset.estimatedReductionPct}
                          %
                        </span>
                        {readyPreview ? (
                          <span className="preview-state-pill ready">
                            <Eye size={11} />
                            <span>{t.previewReady10s}</span>
                          </span>
                        ) : generatingPreviews ? (
                          <span className="preview-state-pill">
                            <Loader2 size={11} className="spin" />
                            <span>{t.previewGenerating}</span>
                          </span>
                        ) : null}
                      </div>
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
                    <button
                      type="button"
                      className="btn-mini"
                      disabled={Boolean(activeJobId) || generatingCustomPreview}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePreviewCustomSize();
                      }}
                    >
                      {generatingCustomPreview ? (
                        <Loader2 size={12} className="spin" />
                      ) : (
                        <Eye size={12} />
                      )}
                      <span>{t.previewCustom10s}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="options-box">
                <div className="option-row">
                  <span>{t.resolutionCapLabel}</span>
                  <select
                    value={maxHeight}
                    onChange={(e) => handleMaxHeightChange(e.target.value)}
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

            {/* Right panel: side-by-side real-time 20s comparison (left: compressed, right: original) */}
            <section className="panel right-panel">
              <div className="preview-header">
                <div className="section-header">
                  <h2>{t.previewTitle}</h2>
                </div>
                <div className="tab-group">
                  <button
                    type="button"
                    className={`tab-btn ${previewTab === "quick" ? "active" : ""}`}
                    onClick={() => setPreviewTab("quick")}
                  >
                    {t.previewQuickTab}
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${previewTab === "full" ? "active" : ""}`}
                    onClick={() => setPreviewTab("full")}
                    disabled={!activeVariant}
                  >
                    {t.previewFullTab}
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
                        className={`variant-pill ${isCurrent && previewTab === "full" ? "active" : ""}`}
                        onClick={() => {
                          setActiveVariantId(variant.jobId);
                          setPreviewTab("full");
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

              {previewTab === "full" && activeVariant ? (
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
              ) : previewTab === "quick" && activeQuickPreview ? (
                <div className="metrics-grid">
                  <div className="metric-box">
                    <span className="metric-label">{t.originalSize}</span>
                    <span className="metric-value">{formatBytes(videoInfo.sizeBytes)}</span>
                    <span className="metric-sub">
                      {videoInfo.width}×{videoInfo.height}
                    </span>
                  </div>
                  <div className="metric-box accent-box">
                    <span className="metric-label">{t.estimatedSizeLabel}</span>
                    <span className="metric-value green">
                      ~{formatBytes(activeQuickPreview.estimatedTotalBytes)}
                    </span>
                    <span className="metric-sub">
                      {activeQuickPreview.width}×{activeQuickPreview.height} •{" "}
                      {activeQuickPreview.videoBitrateKbps} kbps
                    </span>
                  </div>
                  <div className="metric-box accent-box">
                    <span className="metric-label">{t.estimatedReductionLabel}</span>
                    <span className="metric-value green">
                      -{activeQuickPreview.estimatedReductionPct}%
                    </span>
                    <span className="metric-sub">
                      {t.previewClipBadge}: {formatBytes(activeQuickPreview.previewBytes)}
                    </span>
                  </div>
                  <div className="metric-box">
                    <span className="metric-label">{t.previewClipBadge}</span>
                    <span className="metric-value">
                      {Math.round(activeQuickPreview.clipDurationSecs)}s
                    </span>
                    <span className="metric-sub">
                      {formatDuration(activeQuickPreview.startSecs)} →{" "}
                      {formatDuration(
                        activeQuickPreview.startSecs + activeQuickPreview.clipDurationSecs,
                      )}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="empty-preview-hint">
                  <strong>{t.noPreviewYetTitle}</strong>
                  <span>{t.noPreviewYetDesc}</span>
                </div>
              )}

              {previewTab === "quick" ? (
                <>
                  <div className="sync-transport-bar">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={toggleSyncPlay}
                      disabled={!quickCompressedSrc && !quickOriginalSrc}
                      style={{ padding: "7px 12px", fontSize: "12.5px" }}
                    >
                      {syncPlaying ? <Pause size={14} /> : <Play size={14} />}
                      <span>{syncPlaying ? t.syncPause : t.syncPlay}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={handleSyncRestart}
                      disabled={!quickCompressedSrc && !quickOriginalSrc}
                      style={{ padding: "6px 10px", fontSize: "12px" }}
                    >
                      <RotateCcw size={13} />
                      <span>{t.syncRestart}</span>
                    </button>

                    <div className="sync-seek-wrap">
                      <input
                        type="range"
                        className="sync-seek"
                        min={0}
                        max={Math.max(1, syncDuration)}
                        step={0.1}
                        value={Math.min(syncTime, Math.max(1, syncDuration))}
                        onChange={(e) => handleSyncSeek(Number(e.target.value))}
                        disabled={!quickCompressedSrc && !quickOriginalSrc}
                      />
                      <span className="sync-time">
                        {formatDuration(syncTime)} / {formatDuration(syncDuration)}
                      </span>
                    </div>

                    <div className="audio-switch">
                      <Volume2 size={14} />
                      <span>{t.audioSourceLabel}:</span>
                      <select
                        value={audioSource}
                        onChange={(e) =>
                          setAudioSource(e.target.value as "compressed" | "original" | "muted")
                        }
                      >
                        <option value="compressed">{t.audioCompressed}</option>
                        <option value="original">{t.audioOriginal}</option>
                        <option value="muted">{t.audioMuted}</option>
                      </select>
                    </div>
                  </div>

                  <div className="side-by-side-grid">
                    {/* LEFT: Compressed 20s preview */}
                    <div className="compare-pane compressed-pane">
                      <div className="compare-pane-header">
                        <span className="compare-badge compressed">
                          {t.sideBySideCompressedLabel}
                        </span>
                        <span className="compare-pane-meta">
                          {activeQuickPreview
                            ? `~${formatBytes(activeQuickPreview.estimatedTotalBytes)} (-${activeQuickPreview.estimatedReductionPct}%) • ${activeQuickPreview.width}×${activeQuickPreview.height}`
                            : t.previewGenerating}
                        </span>
                      </div>
                      <div className="compare-video-box">
                        {quickCompressedSrc ? (
                          <video
                            ref={compressedVideoRef}
                            key={quickCompressedSrc}
                            controls
                            playsInline
                            preload="auto"
                            src={quickCompressedSrc}
                            poster={videoInfo.thumbnailDataUrl ?? undefined}
                            onLoadedData={handleCompressedLoadedData}
                            onTimeUpdate={() => handleLeadTimeUpdate("compressed")}
                            onPlay={() => handleChildPlayPause("compressed", true)}
                            onPause={() => handleChildPlayPause("compressed", false)}
                            onEnded={() => setSyncPlaying(false)}
                          />
                        ) : (
                          <div className="compare-loading">
                            <Loader2 size={24} className="spin" />
                            <span>{t.preparingClip}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* RIGHT: Original 20s clip */}
                    <div className="compare-pane">
                      <div className="compare-pane-header">
                        <span className="compare-badge original">{t.sideBySideOriginalLabel}</span>
                        <span className="compare-pane-meta">
                          {formatBytes(videoInfo.sizeBytes)} • {videoInfo.width}×{videoInfo.height} •{" "}
                          {formatBitrate(videoInfo.bitrateBps)}
                        </span>
                      </div>
                      <div className="compare-video-box">
                        {quickOriginalSrc ? (
                          <video
                            ref={originalVideoRef}
                            key={quickOriginalSrc}
                            controls
                            playsInline
                            preload="auto"
                            src={quickOriginalSrc}
                            poster={videoInfo.thumbnailDataUrl ?? undefined}
                            onTimeUpdate={() => handleLeadTimeUpdate("original")}
                            onPlay={() => handleChildPlayPause("original", true)}
                            onPause={() => handleChildPlayPause("original", false)}
                            onEnded={() => setSyncPlaying(false)}
                          />
                        ) : (
                          <div className="compare-loading">
                            <Loader2 size={24} className="spin" />
                            <span>{t.preparingClip}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="video-stage">
                  <video
                    key={singleVideoSrc}
                    controls
                    playsInline
                    preload="metadata"
                    src={singleVideoSrc}
                    poster={singlePoster}
                  />
                </div>
              )}

              <div className="video-caption">
                <span>{t.playbackFallbackHint}</span>
              </div>

              {previewTab === "full" && activeVariant && (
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

      <HelpModal
        open={helpOpen}
        onClose={() => {
          setHelpOpen(false);
          setUpToDateNotice(false);
        }}
        onCheckUpdates={() => runUpdateCheck(platform, true)}
        checkingUpdates={checkingUpdates}
        upToDateNotice={upToDateNotice}
        t={t}
      />

      <UpdateModal
        update={updateModalOpen ? availableUpdate : null}
        onDownloadAndQuit={handleDownloadAndQuit}
        onOpenReleasePage={handleOpenReleasePage}
        onClose={() => setUpdateModalOpen(false)}
        t={t}
      />
    </div>
  );
}

export default App;
