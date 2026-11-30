import {
  appendFileSync,
  existsSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
export function appendLog(path: string, data: Buffer | string, limit: number) {
  if (
    existsSync(path) &&
    statSync(path).size + Buffer.byteLength(data) > limit
  ) {
    if (existsSync(path + ".1")) unlinkSync(path + ".1");
    renameSync(path, path + ".1");
  }
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  appendFileSync(path, buffer.subarray(Math.max(0, buffer.length - limit)), {
    mode: 0o600,
  });
}
