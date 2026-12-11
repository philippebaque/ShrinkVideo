import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  ArrowLeftRight,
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
  VolumeX,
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
  SizePreset,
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

  // On-demand 20s preview state (only encodes the clicked target size!)
  const activeBatchIdRef = useRef<string>("");
  const [previewsById, setPreviewsById] = useState<Record<string, PreviewClipResult>>({});
  const [encodingPreviewId, setEncodingPreviewId] = useState<string | null>(null);
  const [originalPreview, setOriginalPreview] = useState<OriginalPreviewResult | null>(null);
  const [encodingOriginal, setEncodingOriginal] = useState(false);
  const originalPromiseRef = useRef<Promise<OriginalPreviewResult | null> | null>(null);

  // Alternating A/B playback state (strictly one video plays at a time)
  const compressedVideoRef = useRef<HTMLVideoElement | null>(null);
  const originalVideoRef = useRef<HTMLVideoElement | null>(null);
  const [activeSide, setActiveSide] = useState<"compressed" | "original">("compressed");
  const [activePlaying, setActivePlaying] = useState(false);
  const [playTime, setPlayTime] = useState(0);
  const [playDuration, setPlayDuration] = useState(20);
  const [muted, setMuted] = useState(false);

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
    return () => {
      unlistenProgress.then((fn) => fn());
    };
  }, []);

  const ensureOriginalPreview = useCallback(
    (info: VideoInfo, batchId: string): Promise<OriginalPreviewResult | null> => {
      if (originalPreview && originalPreview.batchId === batchId) {
        return Promise.resolve(originalPreview);
      }
      if (originalPromiseRef.current) {
        return originalPromiseRef.current;
      }

      setEncodingOriginal(true);
      const promise = invoke<OriginalPreviewResult>("generate_original_preview", {
        batchId,
        videoInfo: info,
      })
        .then((orig) => {
          if (activeBatchIdRef.current === batchId) {
            setOriginalPreview(orig);
            setPlayDuration(orig.clipDurationSecs);
          }
          return orig;
        })
        .catch(() => null)
        .finally(() => {
          if (activeBatchIdRef.current === batchId) {
            setEncodingOriginal(false);
          }
          originalPromiseRef.current = null;
        });

      originalPromiseRef.current = promise;
      return promise;
    },
    [originalPreview],
  );

  const requestTargetPreview = useCallback(
    async (info: VideoInfo, presetId: string, targetSizeMb: number, heightOpt: string) => {
      const batchId = activeBatchIdRef.current || createId("prev");
      activeBatchIdRef.current = batchId;

      setErrorMsg(null);
      setEncodingPreviewId(presetId);

      // Ensure the single 20s original reference clip exists for side-by-side A/B comparison
      void ensureOriginalPreview(info, batchId);

      try {
        const clip = await invoke<PreviewClipResult>("generate_single_preview", {
          batchId,
          videoInfo: info,
          target: {
            presetId,
            targetSizeMb,
            maxHeight: parseMaxHeightOption(heightOpt),
          },
        });
        if (activeBatchIdRef.current === batchId) {
          setPreviewsById((prev) => ({ ...prev, [presetId]: clip }));
          setPlayDuration(clip.clipDurationSecs);
        }
      } catch (err) {
        const msg = String(err);
        if (!msg.includes("CANCELLED")) {
          setErrorMsg(msg);
        }
      } finally {
        setEncodingPreviewId((curr) => (curr === presetId ? null : curr));
      }
    },
    [ensureOriginalPreview],
  );

  const loadVideoPath = useCallback(async (path: string) => {
    setErrorMsg(null);
    setInspecting(true);
    await invoke("cancel_previews").catch(() => {});
    originalPromiseRef.current = null;

    try {
      const info = await invoke<VideoInfo>("inspect_video", { path });
      const newBatchId = createId("prev");
      activeBatchIdRef.current = newBatchId;

      setVideoInfo(info);
      setPreviewsById({});
      setOriginalPreview(null);
      setEncodingPreviewId(null);
      setEncodingOriginal(false);
      setVariants([]);
      setActiveVariantId(null);
      setMaxHeight("auto");
      setActiveSide("compressed");
      setActivePlaying(false);
      setPlayTime(0);
      setPlayDuration(Math.min(20, info.durationSecs || 20));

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

  const handleSelectPreset = (preset: SizePreset) => {
    if (!videoInfo || activeJobId) return;
    setUseCustom(false);
    setSelectedPresetId(preset.id);
    setPreviewTab("quick");

    if (!previewsById[preset.id]) {
      void requestTargetPreview(videoInfo, preset.id, preset.targetSizeMb, maxHeight);
    }
  };

  const handleMaxHeightChange = (nextHeight: string) => {
    setMaxHeight(nextHeight);
    // Clear cached compressed previews since resolution cap changed; keep originalPreview!
    setPreviewsById({});
    setEncodingPreviewId(null);
    if (videoInfo && !activeJobId && !useCustom && selectedPresetId) {
      const targetPreset = videoInfo.presets.find((p) => p.id === selectedPresetId);
      if (targetPreset && previewsById[selectedPresetId]) {
        void requestTargetPreview(videoInfo, targetPreset.id, targetPreset.targetSizeMb, nextHeight);
      }
    }
  };

  const handlePreviewCustomSize = async () => {
    if (!videoInfo || activeJobId) return;
    setUseCustom(true);
    setPreviewTab("quick");
    const targetMb = Math.max(1, Math.round(customMb || 1));
    await requestTargetPreview(videoInfo, `custom_${targetMb}mb`, targetMb, maxHeight);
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

  const activePreviewKey = useMemo(() => {
    if (useCustom) {
      return `custom_${Math.max(1, Math.round(customMb || 1))}mb`;
    }
    return selectedPresetId;
  }, [useCustom, customMb, selectedPresetId]);

  const activeQuickPreview = useMemo(() => {
    return previewsById[activePreviewKey] ?? null;
  }, [previewsById, activePreviewKey]);

  const activeVariant = useMemo(() => {
    if (!variants.length) return null;
    return variants.find((v) => v.jobId === activeVariantId) ?? variants[variants.length - 1];
  }, [variants, activeVariantId]);

  const quickCompressedSrc = activeQuickPreview?.mediaUrl ?? "";
  const quickOriginalSrc = originalPreview?.mediaUrl ?? "";

  useEffect(() => {
    if (compressedVideoRef.current) {
      compressedVideoRef.current.muted = muted;
    }
    if (originalVideoRef.current) {
      originalVideoRef.current.muted = muted;
    }
  }, [muted, quickCompressedSrc, quickOriginalSrc, previewTab]);

  // Ensure original clip is generated if user switches directly to "Originale"
  const switchPlaybackSide = async (
    nextSide: "compressed" | "original",
    shouldPlay?: boolean,
  ) => {
    if (nextSide === "original" && videoInfo && !originalPreview && !encodingOriginal) {
      const batchId = activeBatchIdRef.current || createId("prev");
      activeBatchIdRef.current = batchId;
      void ensureOriginalPreview(videoInfo, batchId);
    }

    const comp = compressedVideoRef.current;
    const orig = originalVideoRef.current;
    const prevEl = activeSide === "compressed" ? comp : orig;
    const nextEl = nextSide === "compressed" ? comp : orig;
    const resumeTime = prevEl ? prevEl.currentTime : playTime;
    const wantPlay = shouldPlay !== undefined ? shouldPlay : activePlaying;

    // Strictly pause the other video first so both never play simultaneously
    prevEl?.pause();
    setActiveSide(nextSide);

    if (nextEl) {
      if (Number.isFinite(resumeTime)) {
        nextEl.currentTime = Math.min(resumeTime, nextEl.duration || resumeTime);
      }
      if (wantPlay) {
        try {
          await nextEl.play();
          setActivePlaying(true);
        } catch {
          setActivePlaying(false);
        }
      } else {
        setActivePlaying(false);
      }
    } else {
      setActivePlaying(false);
    }
  };

  const toggleActivePlay = async () => {
    const activeEl =
      activeSide === "compressed" ? compressedVideoRef.current : originalVideoRef.current;
    const otherEl =
      activeSide === "compressed" ? originalVideoRef.current : compressedVideoRef.current;
    if (!activeEl) return;

    otherEl?.pause();

    if (activePlaying) {
      activeEl.pause();
      setActivePlaying(false);
    } else {
      if (activeEl.ended) {
        activeEl.currentTime = 0;
      }
      try {
        await activeEl.play();
        setActivePlaying(true);
      } catch {
        setActivePlaying(false);
      }
    }
  };

  const handleRestartActive = async () => {
    const activeEl =
      activeSide === "compressed" ? compressedVideoRef.current : originalVideoRef.current;
    const otherEl =
      activeSide === "compressed" ? originalVideoRef.current : compressedVideoRef.current;
    otherEl?.pause();
    if (activeEl) {
      activeEl.currentTime = 0;
    }
    if (otherEl) {
      otherEl.currentTime = 0;
    }
    setPlayTime(0);
    if (activePlaying && activeEl) {
      await activeEl.play().catch(() => {});
    }
  };

  const handleSeekActive = (nextTime: number) => {
    setPlayTime(nextTime);
    if (compressedVideoRef.current) {
      compressedVideoRef.current.currentTime = nextTime;
    }
    if (originalVideoRef.current) {
      originalVideoRef.current.currentTime = nextTime;
    }
  };

  const handleVideoNativePlay = (side: "compressed" | "original") => {
    const otherEl = side === "compressed" ? originalVideoRef.current : compressedVideoRef.current;
    otherEl?.pause();
    setActiveSide(side);
    setActivePlaying(true);
  };

  const handleVideoNativePause = (side: "compressed" | "original") => {
    if (activeSide === side) {
      setActivePlaying(false);
    }
  };

  const handleVideoTimeUpdate = (side: "compressed" | "original") => {
    if (activeSide !== side) return;
    const el = side === "compressed" ? compressedVideoRef.current : originalVideoRef.current;
    if (!el) return;
    setPlayTime(el.currentTime);
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setPlayDuration(el.duration);
    }
  };

  const handleCompress = async () => {
    if (!videoInfo || activeJobId) return;
    // Pause any preview video before full compression
    compressedVideoRef.current?.pause();
    originalVideoRef.current?.pause();
    setActivePlaying(false);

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
      return activeVariant.mediaUrl;
    }
    if (videoInfo) {
      return videoInfo.mediaUrl;
    }
    return "";
  }, [previewTab, activeVariant, videoInfo]);

  const singlePoster = useMemo(() => {
    if (previewTab === "full" && activeVariant?.thumbnailDataUrl) {
      return activeVariant.thumbnailDataUrl;
    }
    return videoInfo?.thumbnailDataUrl ?? undefined;
  }, [previewTab, activeVariant, videoInfo]);

  const canPlayActiveSide =
    activeSide === "compressed" ? Boolean(quickCompressedSrc) : Boolean(quickOriginalSrc);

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
            {/* Left panel: source info + on-demand 20s size proposals + options */}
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
                  const isEncodingThis = encodingPreviewId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`preset-card ${isSelected ? "selected" : ""}`}
                      onClick={() => handleSelectPreset(preset)}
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
                        ) : isEncodingThis ? (
                          <span className="preview-state-pill">
                            <Loader2 size={11} className="spin" />
                            <span>{t.previewGenerating}</span>
                          </span>
                        ) : (
                          <span className="preview-state-pill">
                            <Eye size={11} />
                            <span>{t.previewClickHint}</span>
                          </span>
                        )}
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
                      disabled={
                        Boolean(activeJobId) ||
                        encodingPreviewId === `custom_${Math.max(1, Math.round(customMb || 1))}mb`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePreviewCustomSize();
                      }}
                    >
                      {encodingPreviewId ===
                      `custom_${Math.max(1, Math.round(customMb || 1))}mb` ? (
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

            {/* Right panel: side-by-side alternating A/B 20s comparison (left: compressed, right: original) */}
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
                    onClick={() => {
                      compressedVideoRef.current?.pause();
                      originalVideoRef.current?.pause();
                      setActivePlaying(false);
                      setPreviewTab("full");
                    }}
                    disabled={!activeVariant}
                  >
                    {t.previewFullTab}
                  </button>
                  <button
                    type="button"
                    className={`tab-btn ${previewTab === "original" ? "active" : ""}`}
                    onClick={() => {
                      compressedVideoRef.current?.pause();
                      originalVideoRef.current?.pause();
                      setActivePlaying(false);
                      setPreviewTab("original");
                    }}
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
                    <div className="ab-toggle-group" role="group" aria-label={t.playSourceLabel}>
                      <button
                        type="button"
                        className={`ab-btn ${activeSide === "compressed" ? "active-compressed" : ""}`}
                        onClick={() => void switchPlaybackSide("compressed")}
                      >
                        {t.audioCompressed}
                      </button>
                      <button
                        type="button"
                        className={`ab-btn ${activeSide === "original" ? "active-original" : ""}`}
                        onClick={() => void switchPlaybackSide("original")}
                      >
                        {t.audioOriginal}
                      </button>
                    </div>

                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void toggleActivePlay()}
                      disabled={!canPlayActiveSide}
                      style={{ padding: "7px 12px", fontSize: "12.5px" }}
                    >
                      {activePlaying ? <Pause size={14} /> : <Play size={14} />}
                      <span>
                        {activePlaying
                          ? t.syncPause
                          : `${t.syncPlay} (${
                              activeSide === "compressed" ? t.audioCompressed : t.audioOriginal
                            })`}
                      </span>
                    </button>

                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        void switchPlaybackSide(
                          activeSide === "compressed" ? "original" : "compressed",
                          true,
                        )
                      }
                      disabled={!quickCompressedSrc && !quickOriginalSrc}
                      style={{ padding: "6px 10px", fontSize: "12px" }}
                    >
                      <ArrowLeftRight size={13} />
                      <span>{t.switchABLabel}</span>
                    </button>

                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void handleRestartActive()}
                      disabled={!canPlayActiveSide}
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
                        max={Math.max(1, playDuration)}
                        step={0.1}
                        value={Math.min(playTime, Math.max(1, playDuration))}
                        onChange={(e) => handleSeekActive(Number(e.target.value))}
                        disabled={!quickCompressedSrc && !quickOriginalSrc}
                      />
                      <span className="sync-time">
                        {formatDuration(playTime)} / {formatDuration(playDuration)}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setMuted((m) => !m)}
                      title={t.audioSourceLabel}
                    >
                      {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
                    </button>
                  </div>

                  <div className="side-by-side-grid">
                    {/* LEFT: Compressed 20s preview */}
                    <div
                      className={`compare-pane ${
                        activeSide === "compressed" ? "active-compressed" : ""
                      }`}
                    >
                      <div className="compare-pane-header">
                        <span className="compare-badge compressed">
                          {t.sideBySideCompressedLabel}
                          {activeSide === "compressed" && activePlaying && (
                            <span className="active-pill compressed">{t.activePlaybackTag}</span>
                          )}
                        </span>
                        <span className="compare-pane-meta">
                          {activeQuickPreview
                            ? `~${formatBytes(activeQuickPreview.estimatedTotalBytes)} (-${activeQuickPreview.estimatedReductionPct}%) • ${activeQuickPreview.width}×${activeQuickPreview.height}`
                            : encodingPreviewId
                              ? t.previewGenerating
                              : t.previewClickHint}
                        </span>
                      </div>
                      <div className="compare-video-box">
                        {quickCompressedSrc ? (
                          <video
                            ref={compressedVideoRef}
                            key={quickCompressedSrc}
                            controls
                            playsInline
                            preload="metadata"
                            src={quickCompressedSrc}
                            poster={videoInfo.thumbnailDataUrl ?? undefined}
                            onTimeUpdate={() => handleVideoTimeUpdate("compressed")}
                            onPlay={() => handleVideoNativePlay("compressed")}
                            onPause={() => handleVideoNativePause("compressed")}
                            onEnded={() => setActivePlaying(false)}
                          />
                        ) : (
                          <div className="compare-loading">
                            {encodingPreviewId ? (
                              <>
                                <Loader2 size={24} className="spin" />
                                <span>{t.previewGenerating}</span>
                              </>
                            ) : (
                              <>
                                <Eye size={24} />
                                <span>{t.previewClickHint}</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* RIGHT: Original 20s clip */}
                    <div
                      className={`compare-pane ${
                        activeSide === "original" ? "active-original" : ""
                      }`}
                    >
                      <div className="compare-pane-header">
                        <span className="compare-badge original">
                          {t.sideBySideOriginalLabel}
                          {activeSide === "original" && activePlaying && (
                            <span className="active-pill">{t.activePlaybackTag}</span>
                          )}
                        </span>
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
                            preload="metadata"
                            src={quickOriginalSrc}
                            poster={videoInfo.thumbnailDataUrl ?? undefined}
                            onTimeUpdate={() => handleVideoTimeUpdate("original")}
                            onPlay={() => handleVideoNativePlay("original")}
                            onPause={() => handleVideoNativePause("original")}
                            onEnded={() => setActivePlaying(false)}
                          />
                        ) : (
                          <div className="compare-loading">
                            {encodingOriginal ? (
                              <>
                                <Loader2 size={24} className="spin" />
                                <span>{t.preparingClip}</span>
                              </>
                            ) : (
                              <>
                                <Film size={24} />
                                <span>{t.previewClickHint}</span>
                              </>
                            )}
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
