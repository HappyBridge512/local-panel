import { useLocale } from "./context";
import { Icon } from "./Icon";
import type { ButtonHTMLAttributes } from "react";

export function IconButton({
  icon,
  label,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: string; label: string }) {
  return (
    <button
      {...props}
      className={"icon-button " + className}
      aria-label={label}
      title={label}
    >
      <Icon name={icon} />
    </button>
  );
}
import type { ReactNode } from "react";
import { useState } from "react";
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const { t } = useLocale();
  return (
    <label className="field">
      <span>{t(label)}</span>
      {children}
    </label>
  );
}
export function Notice({
  error,
  message,
  tone = "success",
}: {
  error?: string;
  message?: string;
  tone?: "success" | "info" | "warning";
}) {
  const { t } = useLocale();
  return error || message ? (
    <div
      role={error ? "alert" : "status"}
      className={`notice ${error ? "error" : message ? tone : ""}`}
    >
      {t(error || message || "")}
    </div>
  ) : null;
}
export function LanguagePicker() {
  const { language, setLanguage, t } = useLocale();
  return (
    <select
      aria-label={t("language")}
      value={language}
      onChange={(e) => setLanguage(e.target.value as typeof language)}
    >
      <option value="uk">Українська</option>
      <option value="en">English</option>
      <option value="de">Deutsch</option>
    </select>
  );
}
export function DeleteProjectDialog({
  name,
  busy,
  onCancel,
  onConfirm,
}: {
  name: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useLocale();
  const [confirmation, setConfirmation] = useState("");
  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <section
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-project-title"
        aria-describedby="delete-project-description"
      >
        <h2 id="delete-project-title">
          {t("deleteProject")}: {name}
        </h2>
        <p id="delete-project-description">{t("deleteProjectWarning")}</p>
        <label className="field">
          <span>
            {t("typeProjectName")}: <strong>{name}</strong>
          </span>
          <input
            autoFocus
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            aria-label={t("typeProjectName")}
          />
        </label>
        <div className="button-row dialog-actions">
          <button onClick={onCancel} disabled={busy}>
            {t("cancel")}
          </button>
          <button
            className="danger"
            onClick={onConfirm}
            disabled={busy || confirmation !== name}
          >
            {t(busy ? "deleting" : "deleteProject")}
          </button>
        </div>
      </section>
    </div>
  );
}
export const bytes = (n: number) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(1) + " GB"
    : n >= 1048576
      ? (n / 1048576).toFixed(1) + " MB"
      : n >= 1024
        ? (n / 1024).toFixed(1) + " KB"
        : Math.round(n) + " B";
