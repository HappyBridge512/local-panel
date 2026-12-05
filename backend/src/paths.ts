import { lstat, mkdir, realpath } from "node:fs/promises";
import { resolve, relative, isAbsolute, sep, dirname } from "node:path";
import { AppError } from "./errors.ts";
export const isEnvironmentSecret = (name: string) =>
  /(^|\/)\.env(?:$|\.(?!example$|sample$)[^/]+)/i.test(
    name.replaceAll("\\", "/"),
  );
export function childPath(root: string, name: string) {
  if (
    name.includes("\0") ||
    name.includes("\\") ||
    isAbsolute(name) ||
    /^[a-z]:/i.test(name)
  )
    throw new AppError("invalidPath");
  const target = resolve(root, name),
    rel = relative(root, target);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))
    throw new AppError("invalidPath");
  return target;
}
export async function safePath(
  root: string,
  name: string,
  allowMissing = false,
) {
  const target = childPath(root, name),
    base = await realpath(root),
    parts = relative(root, target).split(sep).filter(Boolean);
  let current = base;
  for (let i = 0; i < parts.length; i++) {
    current = resolve(current, parts[i]);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new AppError("invalidPath");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT" && allowMissing)
        return childPath(base, parts.join("/"));
      throw e;
    }
  }
  return current;
}
export async function makeDirectory(root: string, name: string) {
  const target = await safePath(root, name, true);
  await mkdir(target, { recursive: true, mode: 0o700 });
  return target;
}
