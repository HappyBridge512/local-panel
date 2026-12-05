const shapes: Record<string, string> = {
  copy: "M9 9h12v12H9z M15 9V3H3v12h6",
  edit: "M4 20l5-1L21 7l-4-4L5 15z M14 6l4 4",
  search: "M10 3a7 7 0 100 14 7 7 0 000-14 M15 15l6 6",
  parent: "M12 21V3 M5 10l7-7 7 7",
  start: "M8 4l12 8-12 8z",
  stop: "M5 5h14v14H5z",
  restart: "M20 7v5h-5 M20 12a8 8 0 10-2 6",
  delete: "M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7",
  external: "M14 3h7v7 M21 3L10 14 M10 3H3v18h18v-7",
  check: "M4 12l5 5L20 6",
  checks: "M2 12l5 5L18 6 M12 17l9-9",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  projects: "M3 7V4h6l3 3h9v13H3z",
  terminal: "M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4",
  files: "M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6",
  databases:
    "M4 6c0-4 16-4 16 0s-16 4-16 0v12c0 4 16 4 16 0V6 M4 12c0 4 16 4 16 0",
  backups: "M12 3v12 M7 10l5 5 5-5 M4 15v6h16v-6",
  monitoring: "M2 12h5l3-8 4 16 3-8h5",
  network: "M9 3h6v6H9z M3 17h6v5H3z M15 17h6v5h-6z M12 9v4 M6 17v-4h12v4",
  ngrok: "M8 15l7-7 M7 11l-3 3a4 4 0 006 6l3-3 M11 7l3-3a4 4 0 016 6l-3 3",
  notifications: "M6 9a6 6 0 0112 0v6l2 3H4l2-3z M10 21h4",
  settings:
    "M12 8a4 4 0 100 8 4 4 0 000-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2",
  server: "M3 3h18v7H3z M3 14h18v7H3z M7 6h1 M7 17h1 M12 6h5 M12 17h5",
};
export function Icon({ name }: { name: string }) {
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={shapes[name] || shapes.server} />
    </svg>
  );
}
