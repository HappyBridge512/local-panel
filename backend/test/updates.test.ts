import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  checkUpdates,
  hasUpdateOrigin,
  parseRemoteVersions,
} from "../src/updates.ts";
const exec = promisify(execFile);

test("version parser sorts numeric tags, ignores prereleases and peeled annotated refs", () => {
  const hash = "a".repeat(40);
  const parsed = parseRemoteVersions(
    [
      "ref: refs/heads/main\tHEAD",
      `${hash}\trefs/heads/main`,
      ...["v1.9.9", "v1.10.0", "v2.0.0-rc.1", "docs", "v1.10.0^{}"].map(
        (tag) => `${hash}\trefs/tags/${tag}`,
      ),
    ].join("\n"),
  );
  assert.equal(parsed.latest, "v1.10.0");
  assert.deepEqual(parsed.branch, { name: "main", commit: hash });
  assert.ok(!parsed.refs.some((ref) => ref.endsWith("^{}")));
});

test("real Git origin without tags reports branch commits, then changes and a stable tag", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-updates-")),
    remote = join(root, "remote"),
    local = join(root, "local");
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(remote);
  const git = async (cwd: string, args: string[]) =>
    (
      await exec(
        "git",
        [
          "-c",
          "safe.directory=" + cwd.replaceAll("\\", "/"),
          "-c",
          "user.name=Update test",
          "-c",
          "user.email=update@example.invalid",
          ...args,
        ],
        { cwd, windowsHide: true },
      )
    ).stdout.trim();
  await git(remote, ["init", "-b", "main"]);
  await writeFile(join(remote, "file.txt"), "initial");
  await git(remote, ["add", "file.txt"]);
  await git(remote, ["commit", "-m", "initial"]);
  await git(root, ["clone", "--", remote, local]);
  let result = await checkUpdates(local, "0.1.0");
  assert.equal(result.configured, true);
  assert.equal(result.latest, null);
  assert.equal(result.branch?.name, "main");
  assert.equal(result.branch?.matchesCurrent, true);
  assert.equal(result.dirty, false);
  await writeFile(join(remote, "file.txt"), "next");
  await git(remote, ["commit", "-am", "next"]);
  result = await checkUpdates(local, "0.1.0");
  assert.equal(result.branch?.matchesCurrent, false);
  assert.equal(result.latest, null);
  await writeFile(join(local, "file.txt"), "local changes");
  result = await checkUpdates(local, "0.1.0");
  assert.equal(result.dirty, true);
  await git(remote, ["tag", "-a", "v0.2.0", "-m", "test release"]);
  result = await checkUpdates(local, "0.1.0");
  assert.equal(result.latest, "v0.2.0");
  await git(local, ["remote", "remove", "origin"]);
  assert.equal(await hasUpdateOrigin(local), false);
  assert.equal((await checkUpdates(local, "0.1.0")).configured, false);
});

test("missing repository and failed remote checks are distinct from no release tags", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "panel-update-errors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal((await checkUpdates(root, "0.1.0")).configured, false);
  await mkdir(join(root, ".git"));
  await assert.rejects(
    () =>
      checkUpdates(root, "0.1.0", async (args) => {
        if (args[0] === "remote") return "https://example.invalid/repository";
        if (args[0] === "ls-remote") throw new Error("offline");
        if (args[0] === "rev-parse") return "a".repeat(40);
        return "";
      }),
    /updateCheckFailed/,
  );
  assert.deepEqual(parseRemoteVersions(""), {
    latest: null,
    refs: [],
    branch: null,
  });
});
