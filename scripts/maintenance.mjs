import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { resolve, relative, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { resolveCommand } from "../backend/src/projects/commands.ts";
const root = realpathSync(process.cwd());
function run(command, args, capture = false) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: capture ? "pipe" : "inherit",
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  if (result.status !== 0) throw new Error(command + " failed");
  return result.stdout?.trim() || "";
}
function git(args, capture = true) {
  return run("git", args, capture);
}
function npm(args) {
  const command = resolveCommand(
    { executable: "npm", args },
    { type: "custom" },
    root,
  );
  return run(command.executable, command.args);
}
function verifyRoot() {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  if (pkg.name !== "termux-hosting-panel" || root === resolve(root, ".."))
    throw new Error("Refusing maintenance outside a verified panel directory.");
}
async function ask(question) {
  if (!process.stdin.isTTY)
    throw new Error("This command requires an interactive terminal.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
export async function updatePanel({ stop, start, runtime }) {
  verifyRoot();
  if (!existsSync(resolve(root, ".git")))
    throw new Error(
      "No update repository configured. Install from your own Git repository first.",
    );
  if (git(["status", "--porcelain", "--untracked-files=no"]))
    throw new Error("Commit or preserve local code changes before updating.");
  git(["fetch", "--tags", "origin"], false);
  console.log(
    git([
      "for-each-ref",
      "--sort=-version:refname",
      "--format=%(refname:short)",
      "refs/tags",
      "refs/remotes/origin",
    ]),
  );
  const ref = (
    await ask("Release tag or remote branch to install (blank cancels): ")
  ).trim();
  if (!ref) return;
  if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/.test(ref))
    throw new Error("Invalid release reference.");
  const target = git(["rev-parse", "--verify", ref + "^{commit}"]),
    previous = git(["rev-parse", "HEAD"]);
  for (const commit of [target, previous]) {
    const files = git(["ls-tree", "-r", "--name-only", commit]).split("\n");
    if (
      files.some(
        (file) =>
          /^(projects|database|config|logs|temp|backups)\//i.test(file) &&
          !file.endsWith("/.gitkeep"),
      ) ||
      files.some((file) => /(^|\/)\.env$/i.test(file))
    )
      throw new Error(
        "Repository tracks user data or secrets; update refused.",
      );
  }
  console.log("Current: " + previous + "\nSelected: " + target);
  if ((await ask("Type UPDATE to install this version: ")) !== "UPDATE") return;
  const wasRunning = !!runtime();
  if (wasRunning) await stop();
  try {
    git(["checkout", "--detach", target], false);
    npm(["ci"]);
    npm(["run", "check"]);
    npm(["run", "build"]);
    npm(["test"]);
    npm(["run", "smoke"]);
  } catch (error) {
    console.error("Update failed. Restoring previous code.");
    git(["checkout", "--detach", previous], false);
    npm(["ci"]);
    npm(["run", "build"]);
    if (wasRunning) await start();
    throw error;
  }
  if (wasRunning) await start();
  console.log(
    "Update verified. Projects, databases and configuration were preserved.",
  );
}
export async function uninstallPanel({ stop, runtime }) {
  verifyRoot();
  if (
    (await ask("Remove panel code? Type UNINSTALL to continue: ")) !==
    "UNINSTALL"
  )
    return;
  const purge =
    (await ask(
      "User data is preserved by default. Type DELETE ALL DATA to remove it too, or press Enter: ",
    )) === "DELETE ALL DATA";
  if (runtime()) await stop();
  if (purge) {
    const { readdir } = await import("node:fs/promises");
    for (const name of await readdir(resolve(root, "config"))) {
      if (!/^process-[a-f0-9-]+\.json$/.test(name)) continue;
      const state = JSON.parse(
        readFileSync(resolve(root, "config", name), "utf8"),
      );
      try {
        const result = await fetch(
          "http://127.0.0.1:" + state.port + "/shutdown",
          {
            method: "POST",
            headers: { "X-Control-Token": state.token },
            signal: AbortSignal.timeout(10000),
          },
        );
        if (!result.ok) throw new Error("Supervisor refused shutdown.");
      } catch {
        try {
          process.kill(state.pid, 0);
          throw new Error(
            "Cannot safely stop a supervisor. Full removal refused.",
          );
        } catch (e) {
          if (e.code !== "ESRCH") throw e;
        }
        if (state.childPid) {
          try {
            process.kill(state.childPid, 0);
            throw new Error(
              "A project process may still be running. Full removal refused.",
            );
          } catch (e) {
            if (e.code !== "ESRCH") throw e;
          }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  const code = [
    "backend",
    "frontend",
    "scripts",
    "shared",
    "node_modules",
    "docs",
    "package.json",
    "package-lock.json",
    "install.sh",
    "keep-alive.sh",
    "README.md",
    ".gitignore",
    ".gitattributes",
    ".git",
  ];
  const targets = [
    ...code,
    ...(purge
      ? ["projects", "database", "config", "logs", "temp", "backups"]
      : []),
  ].map((name) => resolve(root, name));
  // Resolve and validate the entire whitelist before any recursive removal.
  for (const target of targets) {
    const rel = relative(root, target);
    if (
      !rel ||
      rel === ".." ||
      rel.startsWith(".." + sep) ||
      resolve(target, "..") !== root
    )
      throw new Error("Unsafe uninstall target.");
  }
  for (const target of targets)
    rmSync(target, { recursive: true, force: true });
  console.log(
    purge
      ? "Panel and user data removed."
      : "Panel code removed. Projects, databases and configuration preserved.",
  );
}
