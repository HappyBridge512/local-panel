import { mkdirSync, chmodSync, readFileSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

export const codeRoot = fileURLToPath(new URL("../..", import.meta.url));
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
if (nodeMajor < 24 || (nodeMajor === 24 && nodeMinor < 13))
  throw new Error(
    "Node.js 24.13 or newer is required. Install nodejs-lts from Termux.",
  );
export const version = JSON.parse(
  readFileSync(join(codeRoot, "package.json"), "utf8"),
).version as string;
export function paths(root = process.env.PANEL_ROOT || codeRoot) {
  root = resolve(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  root = realpathSync.native(root);
  for (const name of [
    "database",
    "config",
    "logs",
    "projects",
    "temp",
    "backups",
  ]) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") chmodSync(dir, 0o700);
  }
  return {
    root,
    database: join(root, "database", "panel.sqlite"),
    config: join(root, "config"),
    logs: join(root, "logs"),
    projects: join(root, "projects"),
    temp: join(root, "temp"),
    backups: join(root, "backups"),
  };
}
export type Paths = ReturnType<typeof paths>;
