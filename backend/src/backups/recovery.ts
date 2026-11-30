import { open, readFile, writeFile, rename, rm, stat } from "node:fs/promises";
import { join, relative, isAbsolute, sep } from "node:path";
import type { Paths } from "../config.ts";
import type { Store } from "../db.ts";
import { safePath } from "../paths.ts";
import { AppError } from "../errors.ts";
export type JournalHeader = {
  ids: string[];
  projects: Record<string, any>[];
  settings: Record<string, any>[];
  restoreSettings: boolean;
  settingKeys: string[];
};
export type JournalEntry =
  | { type: "file"; target: string; old: string | null }
  | { type: "directory"; target: string };
async function durable(path: string, text: string, append = false) {
  const file = await open(path, append ? "a" : "w", 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
}
export async function beginJournal(root: string, header: JournalHeader) {
  await durable(join(root, "journal.json"), JSON.stringify(header));
  await durable(join(root, "changes.jsonl"), "");
  await rm(join(root, "ROLLED_BACK"), { force: true });
  await rm(join(root, "COMMITTED"), { force: true });
}
export async function recordChange(root: string, entry: JournalEntry) {
  await durable(
    join(root, "changes.jsonl"),
    JSON.stringify(entry) + "\n",
    true,
  );
}
export async function finishJournal(
  root: string,
  state: "COMMITTED" | "ROLLED_BACK",
) {
  await durable(join(root, state), state);
}
export async function journalPending(root: string) {
  try {
    await stat(join(root, "journal.json"));
  } catch {
    return false;
  }
  for (const state of ["COMMITTED", "ROLLED_BACK"])
    try {
      await stat(join(root, state));
      return false;
    } catch {}
  return true;
}
const inside = (root: string, target: string) => {
  const r = relative(root, target);
  return r !== "" && !isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep);
};
async function validateTarget(paths: Paths, target: string) {
  const root = inside(paths.projects, target)
    ? paths.projects
    : inside(paths.config, target)
      ? paths.config
      : null;
  if (!root) throw new AppError("restoreRecoveryRequired");
  return safePath(root, relative(root, target).split(sep).join("/"), true);
}
export async function rollbackJournal(
  root: string,
  paths: Paths,
  store: Store,
) {
  const header = JSON.parse(
    await readFile(join(root, "journal.json"), "utf8"),
  ) as JournalHeader;
  let data = "";
  try {
    data = await readFile(join(root, "changes.jsonl"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const entries: JournalEntry[] = [];
  for (const line of data.split("\n").slice(0, -1)) {
    if (line) entries.push(JSON.parse(line));
  }
  let failure: unknown = null;
  for (const entry of [...entries].reverse()) {
    try {
      const target = await validateTarget(paths, entry.target);
      if (entry.type === "directory") {
        await rm(target, { recursive: true, force: true });
        continue;
      }
      if (entry.type !== "file") throw new AppError("restoreRecoveryRequired");
      if (entry.old) {
        if (!inside(join(root, "undo"), entry.old)) {
          const error = new AppError("restoreRecoveryRequired");
          error.cause = {
            root,
            old: entry.old,
            relative: relative(join(root, "undo"), entry.old),
          };
          throw error;
        }
        const previous = await safePath(
          root,
          relative(root, entry.old).split(sep).join("/"),
          true,
        );
        try {
          await stat(previous);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw e;
        }
        await rm(target, { force: true });
        await rename(previous, target);
      } else await rm(target, { force: true });
    } catch (error) {
      failure = error;
    }
  }
  if (failure) {
    const error = new AppError("restoreRecoveryRequired");
    error.cause = failure;
    throw error;
  }
  store.transaction(() => {
    for (const id of header.ids)
      store.db.prepare("DELETE FROM projects WHERE id=?").run(id);
    for (const p of header.projects)
      store.db
        .prepare(
          "INSERT INTO projects(id,name,config,created,status) VALUES(?,?,?,?,?)",
        )
        .run(p.id, p.name, p.config, p.created, p.status);
    if (header.restoreSettings) {
      for (const key of header.settingKeys)
        store.db.prepare("DELETE FROM settings WHERE key=?").run(key);
      for (const setting of header.settings)
        store.db
          .prepare("INSERT OR REPLACE INTO settings VALUES(?,?)")
          .run(setting.key, setting.value);
    }
  });
  await finishJournal(root, "ROLLED_BACK");
}
