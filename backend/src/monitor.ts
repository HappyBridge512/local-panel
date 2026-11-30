import os from "node:os";
import { readFile, statfs, readdir } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./db.ts";
import type { Paths } from "./config.ts";
import { version } from "./config.ts";
const exec = promisify(execFile);
type Counters = { time: number; received: number; sent: number };
export class Monitor {
  cooldown = new Map<string, number>();
  store: Store;
  paths: Paths;
  timer: NodeJS.Timeout | undefined;
  latest: any = null;
  previousCpu: { idle: number; total: number } | null = null;
  previousNetwork: Counters | null = null;
  sampling = false;
  constructor(store: Store, paths: Paths) {
    this.store = store;
    this.paths = paths;
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS metrics(time INTEGER PRIMARY KEY,data TEXT NOT NULL)",
    );
  }
  async sample() {
    const now = Date.now();
    let storage = null,
      cpu: number | null = null,
      network: any = null,
      battery: any = null,
      temperature: number | null = null;
    let interfaces: ReturnType<typeof os.networkInterfaces> = {};
    try {
      const s = await statfs(this.paths.root);
      storage = { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    } catch {}
    try {
      interfaces = os.networkInterfaces();
    } catch {}
    try {
      const cpus = os.cpus();
      if (cpus.length) {
        const total = cpus.reduce(
            (sum, c) => sum + Object.values(c.times).reduce((a, b) => a + b, 0),
            0,
          ),
          idle = cpus.reduce((sum, c) => sum + c.times.idle, 0);
        if (this.previousCpu && total > this.previousCpu.total)
          cpu = Math.max(
            0,
            Math.min(
              100,
              100 *
                (1 -
                  (idle - this.previousCpu.idle) /
                    (total - this.previousCpu.total)),
            ),
          );
        this.previousCpu = { total, idle };
      }
    } catch {}
    try {
      const data = await readFile("/proc/net/dev", "utf8");
      let received = 0,
        sent = 0;
      for (const line of data.split("\n").slice(2)) {
        const [name, raw] = line.split(":");
        if (!raw || name.trim() === "lo") continue;
        const values = raw.trim().split(/\s+/).map(Number);
        received += values[0];
        sent += values[8];
      }
      const seconds = this.previousNetwork
        ? (now - this.previousNetwork.time) / 1000
        : 0;
      network = {
        received,
        sent,
        download:
          this.previousNetwork && seconds > 0
            ? Math.max(0, (received - this.previousNetwork.received) / seconds)
            : null,
        upload:
          this.previousNetwork && seconds > 0
            ? Math.max(0, (sent - this.previousNetwork.sent) / seconds)
            : null,
      };
      this.previousNetwork = { time: now, received, sent };
    } catch {}
    if (process.platform === "android") {
      try {
        const result = await exec("termux-battery-status", [], {
          timeout: 2500,
          maxBuffer: 32000,
        });
        const raw = JSON.parse(result.stdout);
        battery = {
          percentage: raw.percentage,
          status: raw.status,
          temperature: raw.temperature,
        };
      } catch {}
      try {
        for (const zone of (await readdir("/sys/class/thermal")).filter((n) =>
          n.startsWith("thermal_zone"),
        )) {
          const root = join("/sys/class/thermal", zone);
          const type = await readFile(join(root, "type"), "utf8");
          if (/cpu|soc/i.test(type)) {
            const value = Number(await readFile(join(root, "temp"), "utf8"));
            if (Number.isFinite(value))
              temperature = value > 1000 ? value / 1000 : value;
            break;
          }
        }
      } catch {}
    }
    let totalMemory: number | null = null,
      freeMemory: number | null = null;
    try {
      const total = os.totalmem(),
        free = os.freemem();
      if (total > 0 && free >= 0) {
        totalMemory = total;
        freeMemory = free;
      }
    } catch {}
    return {
      time: now,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      totalMemory,
      freeMemory,
      deviceUptime: os.uptime(),
      panelUptime: process.uptime(),
      storage,
      interfaces,
      cpu,
      battery,
      temperature,
      network,
      internet: null,
      version,
    };
  }
  start() {
    const tick = async () => {
      if (this.sampling) return;
      this.sampling = true;
      try {
        this.latest = await this.sample();
        this.store.db
          .prepare("INSERT OR REPLACE INTO metrics VALUES(?,?)")
          .run(this.latest.time, JSON.stringify(this.latest));
        const s = this.latest,
          conditions: Record<string, boolean> = {
            lowMemory: s.freeMemory != null && s.freeMemory < 200 * 1048576,
            highMemory: s.totalMemory > 0 && s.freeMemory / s.totalMemory < 0.1,
            lowStorage: !!s.storage && s.storage.free / s.storage.total < 0.05,
            highCpu: s.cpu != null && s.cpu > 90,
          };
        for (const [key, active] of Object.entries(conditions))
          if (active && Date.now() - (this.cooldown.get(key) || 0) > 600000) {
            this.store.event("monitor", key, "WARNING");
            this.cooldown.set(key, Date.now());
          }
        const limit = this.store.get("historySamples", 720);
        this.store.db
          .prepare(
            "DELETE FROM metrics WHERE time NOT IN (SELECT time FROM metrics ORDER BY time DESC LIMIT ?)",
          )
          .run(limit);
      } catch {
        this.store.event("monitor", "monitorFailed", "WARNING");
      } finally {
        this.sampling = false;
        if (this.timer)
          this.timer = setTimeout(
            () => void tick(),
            this.store.get("monitorSeconds", 10) * 1000,
          );
      }
    };
    this.timer = setTimeout(() => void tick(), 0);
  }
  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
