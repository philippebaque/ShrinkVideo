import {
  HelpCircle,
  Mail,
  User,
  Calendar,
  Tag,
  X,
  Sparkles,
  CheckCircle2,
  RefreshCw,
} from "lucide-react";
import { Translations } from "../i18n/types";
import { APP_RELEASE_DATE, APP_VERSION } from "../utils/updater";

interface HelpModalProps {
  open: boolean;
  onClose: () => void;
  onCheckUpdates: () => void;
  checkingUpdates: boolean;
  upToDateNotice: boolean;
  t: Translations;
}

export function HelpModal({
  open,
  onClose,
  onCheckUpdates,
  checkingUpdates,
  upToDateNotice,
  t,
}: HelpModalProps) {
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <HelpCircle size={20} className="accent-icon" />
            <h2>{t.helpModalTitle}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t.closeButton}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <section className="help-section">
            <h3>{t.helpWhatTitle}</h3>
            <p>{t.helpWhatBody}</p>
          </section>

          <section className="help-section">
            <h3>{t.helpHowTitle}</h3>
            <ol className="help-steps">
              {t.helpSteps.map((step, index) => (
                <li key={index}>
                  <CheckCircle2 size={15} className="step-icon" />
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="help-section pod-tip">
            <div className="pod-tip-title">
              <Sparkles size={16} />
              <h3>{t.helpPodTitle}</h3>
            </div>
            <p>{t.helpPodBody}</p>
          </section>

          <section className="help-section about-box">
            <h3>{t.aboutTitle}</h3>
            <div className="about-grid">
              <div className="about-item">
                <User size={15} />
                <div>
                  <span className="about-label">{t.authorLabel}</span>
                  <strong>Philippe BAQUÉ</strong>
                </div>
              </div>
              <div className="about-item">
                <Mail size={15} />
                <div>
                  <span className="about-label">{t.emailLabel}</span>
                  <a href="mailto:philippe@baque.fr">philippe@baque.fr</a>
                </div>
              </div>
              <div className="about-item">
                <Tag size={15} />
                <div>
                  <span className="about-label">{t.versionLabel}</span>
                  <strong>{APP_VERSION}</strong>
                </div>
              </div>
              <div className="about-item">
                <Calendar size={15} />
                <div>
                  <span className="about-label">{t.releaseDateLabel}</span>
                  <strong>{APP_RELEASE_DATE}</strong>
                </div>
              </div>
            </div>
          </section>
        </div>

        <div className="modal-footer help-footer">
          <div className="help-update-row">
            <button
              type="button"
              className="btn-secondary"
              onClick={onCheckUpdates}
              disabled={checkingUpdates}
            >
              <RefreshCw size={14} className={checkingUpdates ? "spin" : ""} />
              <span>{checkingUpdates ? t.checkingUpdates : t.checkUpdatesButton}</span>
            </button>
            {upToDateNotice && <span className="up-to-date-text">{t.upToDateMessage}</span>}
          </div>
          <button type="button" className="btn-primary" onClick={onClose}>
            {t.closeButton}
          </button>
        </div>
      </div>
    </div>
  );
}
