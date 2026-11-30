import { useLocale } from "./context";
import type { ReactNode } from "react";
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
}: {
  error?: string;
  message?: string;
}) {
  const { t } = useLocale();
  return error || message ? (
    <div
      role={error ? "alert" : "status"}
      className={`notice ${error ? "error" : ""}`}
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
export const bytes = (n: number) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(1) + " GB"
    : n >= 1048576
      ? (n / 1048576).toFixed(1) + " MB"
      : n >= 1024
        ? (n / 1024).toFixed(1) + " KB"
        : Math.round(n) + " B";
