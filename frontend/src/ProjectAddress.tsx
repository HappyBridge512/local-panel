import { useLocale } from "./context";
import { Icon } from "./Icon";

export function ProjectAddress({
  project,
}: {
  project: { port: number | null; lanUrls?: string[] };
}) {
  const { t } = useLocale();
  if (!project.port) return null;
  const url = project.lanUrls?.[0];
  return url ? (
    <a
      className="project-lan-link"
      href={url}
      target="_blank"
      rel="noreferrer"
      title={t("projectLanHint")}
    >
      <Icon name="external" />
      <span>{url}</span>
    </a>
  ) : (
    <small className="project-lan-link">{t("lanUnavailable")}</small>
  );
}
