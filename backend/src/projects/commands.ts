import { spawn } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { AppError } from "../errors.ts";
import type { Command, Project } from "./model.ts";
export function resolveCommand(
  command: Command,
  project: Project,
  cwd: string,
): Command {
  if (
    project.type === "python" &&
    ["python", "python3", "pip"].includes(command.executable)
  ) {
    const python = join(
      cwd,
      ".venv",
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    );
    if (!existsSync(python)) throw new AppError("venvMissing");
    return command.executable === "pip"
      ? { executable: python, args: ["-m", "pip", ...command.args] }
      : { ...command, executable: python };
  }
  return command;
}
export async function runCommand(
  command: Command,
  cwd: string,
  timeout = 120000,
  onOutput?: (data: Buffer) => void,
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command.executable, command.args, {
      cwd,
      windowsHide: true,
      shell: false,
      detached: process.platform !== "win32",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const collect = (data: Buffer) => {
      output = (output + data.toString()).slice(-64000);
      onOutput?.(data);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const timer = setTimeout(() => {
      try {
        if (child.pid && process.platform !== "win32")
          process.kill(-child.pid, "SIGKILL");
        else child.kill();
      } catch {}
      reject(new AppError("commandTimeout"));
    }, timeout);
    child.on("error", () => {
      clearTimeout(timer);
      reject(new AppError("commandFailed"));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      code === 0 ? resolve(output) : reject(new AppError("commandFailed"));
    });
  });
}
