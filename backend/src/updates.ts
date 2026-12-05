import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AppError } from "./errors.ts";

const exec = promisify(execFile);
export type GitReader = (args: string[]) => Promise<string>;
export function updateGit(root: string): GitReader {
  return async (args) => {
    const result = await exec(
      "git",
      ["-c", "safe.directory=" + resolve(root).replaceAll("\\", "/"), ...args],
      {
        cwd: root,
        timeout: 20000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );
    return result.stdout.trim();
  };
}
export async function hasUpdateOrigin(root: string, git = updateGit(root)) {
  if (!existsSync(join(root, ".git"))) return false;
  try {
    return !!(await git(["remote", "get-url", "origin"]));
  } catch {
    return false;
  }
}
export function parseRemoteVersions(output: string) {
  const entries = output.split(/\r?\n/).map((line) => line.trim().split(/\s+/));
  const refs = entries
    .filter(
      ([hash, ref]) =>
        /^[a-f0-9]{40,64}$/.test(hash) &&
        ref?.startsWith("refs/") &&
        !ref.endsWith("^{}"),
    )
    .map(([, ref]) => ref);
  const stable = refs
    .filter((ref) => /^refs\/tags\/v?\d+\.\d+\.\d+$/.test(ref))
    .sort((a, b) => {
      const aa = a
        .replace(/^refs\/tags\/v?/, "")
        .split(".")
        .map(BigInt);
      const bb = b
        .replace(/^refs\/tags\/v?/, "")
        .split(".")
        .map(BigInt);
      for (let i = 0; i < 3; i++)
        if (aa[i] !== bb[i]) return aa[i] > bb[i] ? -1 : 1;
      return a.localeCompare(b);
    });
  const head = entries.find(
    ([prefix, ref, name]) =>
      prefix === "ref:" && ref?.startsWith("refs/heads/") && name === "HEAD",
  )?.[1];
  const hash = head
    ? entries.find(
        ([hash, ref]) => ref === head && /^[a-f0-9]{40,64}$/.test(hash),
      )?.[0]
    : undefined;
  return {
    latest: stable[0]?.replace("refs/tags/", "") || null,
    refs: refs.slice(0, 100),
    branch:
      head && hash
        ? { name: head.slice("refs/heads/".length), commit: hash }
        : null,
  };
}
export async function checkUpdates(
  root: string,
  version: string,
  git = updateGit(root),
) {
  if (!(await hasUpdateOrigin(root, git)))
    return {
      configured: false,
      current: version,
      latest: null,
      refs: [],
      branch: null,
      currentCommit: null,
      dirty: false,
    };
  try {
    const [remote, currentCommit, changes] = await Promise.all([
      git([
        "ls-remote",
        "--symref",
        "origin",
        "HEAD",
        "refs/heads/*",
        "refs/tags/*",
      ]),
      git(["rev-parse", "HEAD"]),
      git(["status", "--porcelain", "--untracked-files=no"]),
    ]);
    if (!/^[a-f0-9]{40,64}$/.test(currentCommit))
      throw new Error("invalid revision");
    const parsed = parseRemoteVersions(remote);
    return {
      configured: true,
      current: version,
      ...parsed,
      currentCommit,
      dirty: !!changes,
      // Different revisions do not establish ancestry without fetching objects.
      branch: parsed.branch
        ? {
            ...parsed.branch,
            matchesCurrent: parsed.branch.commit === currentCommit,
          }
        : null,
    };
  } catch {
    throw new AppError("updateCheckFailed");
  }
}
