import { Download, ExternalLink, Sparkles, X } from "lucide-react";
import { Translations } from "../i18n/types";
import { UpdateInfo } from "../types";

interface UpdateModalProps {
  update: UpdateInfo | null;
  onDownloadAndQuit: () => void;
  onOpenReleasePage: () => void;
  onClose: () => void;
  t: Translations;
}

export function UpdateModal({
  update,
  onDownloadAndQuit,
  onOpenReleasePage,
  onClose,
  t,
}: UpdateModalProps) {
  if (!update) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card update-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <Sparkles size={20} className="accent-icon" />
            <h2>{t.updateAvailableTitle}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t.closeButton}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <p className="update-desc">{t.updateAvailableBody}</p>

          <div className="update-versions-row">
            <div className="update-version-box">
              <span className="about-label">{t.updateCurrentLabel}</span>
              <strong>v{update.currentVersion}</strong>
            </div>
            <div className="update-version-box new-version">
              <span className="about-label">{t.updateLatestLabel}</span>
              <strong>v{update.latestVersion}</strong>
            </div>
          </div>

          <div className="update-link-preview">
            <span className="about-label">{t.updateDownloadLinkLabel}</span>
            <button type="button" className="link-btn" onClick={onOpenReleasePage}>
              <span>{update.downloadUrl}</span>
              <ExternalLink size={13} />
            </button>
          </div>
        </div>

        <div className="modal-footer update-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t.updateLater}
          </button>
          <button type="button" className="btn-primary" onClick={onDownloadAndQuit}>
            <Download size={15} />
            <span>{t.updateDownloadQuit}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
