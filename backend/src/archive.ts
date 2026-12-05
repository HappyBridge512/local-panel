import yauzl from "yauzl";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { safePath, isEnvironmentSecret } from "./paths.ts";
import { AppError } from "./errors.ts";
import yazl from "yazl";
import { readdir, lstat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
export async function createZip(
  source: string,
  destination: string,
  options: { excludeEnvironment?: boolean } = {},
) {
  const zip = new yazl.ZipFile();
  let count = 0,
    total = 0;
  const output = pipeline(
    zip.outputStream,
    createWriteStream(destination, { flags: "wx", mode: 0o600 }),
  );
  // Handle stream failures immediately, including while walking the source.
  void output.catch(() => {});
  async function add(path: string, prefix: string) {
    if (
      options.excludeEnvironment &&
      isEnvironmentSecret(prefix || basename(path))
    )
      return;
    const s = await lstat(path);
    if (s.isSymbolicLink()) throw new AppError("invalidPath");
    if (
      ++count > 10000 ||
      (total += s.isFile() ? s.size : 0) > 128 * 1024 * 1024
    )
      throw new AppError("archiveTooLarge");
    if (s.isDirectory()) {
      if (prefix) zip.addEmptyDirectory(prefix);
      for (const name of await readdir(path))
        await add(join(path, name), prefix ? prefix + "/" + name : name);
    } else if (s.isFile()) zip.addFile(path, prefix, { mode: 0o100600 });
  }
  try {
    const s = await lstat(source);
    await add(source, s.isDirectory() ? "" : basename(source));
    zip.end();
    await output;
  } catch (e) {
    (zip.outputStream as Readable).destroy();
    await output.catch(() => {});
    throw e;
  }
}
export async function extractZip(buffer: Buffer, root: string) {
  if (buffer.length > 16 * 1024 * 1024) throw new AppError("archiveTooLarge");
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(
      buffer,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (e, z) => (e ? reject(e) : resolve(z!)),
    ),
  );
  let count = 0,
    total = 0;
  const names = new Set<string>();
  return new Promise<void>((resolve, reject) => {
    const fail = (e: unknown) => {
      zip.close();
      reject(e instanceof AppError ? e : new AppError("invalidArchive"));
    };
    zip.on("error", fail);
    zip.on("end", resolve);
    zip.on("entry", (entry: yauzl.Entry) => {
      void (async () => {
        if (
          ++count > 10000 ||
          (total += entry.uncompressedSize) > 128 * 1024 * 1024
        )
          throw new AppError("archiveTooLarge");
        const name = entry.fileName,
          normalized = name.toLowerCase();
        if (
          names.has(normalized) ||
          entry.isEncrypted() ||
          ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000
        )
          throw new AppError("invalidArchive");
        names.add(normalized);
        if (
          name
            .split("/")
            .some((p) => p === ".." || p === "." || p.includes(":")) ||
          name.startsWith("/") ||
          name.includes("\\")
        )
          throw new AppError("invalidArchive");
        const target = await safePath(root, name, true);
        if (name.endsWith("/"))
          await mkdir(target, { recursive: true, mode: 0o700 });
        else {
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          const stream = await new Promise<NodeJS.ReadableStream>((res, rej) =>
            zip.openReadStream(entry, (e, s) => (e ? rej(e) : res(s!))),
          );
          let size = 0,
            crc = 0;
          const validate = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              size += chunk.length;
              crc = crc32(chunk, crc);
              if (size > entry.uncompressedSize)
                return done(new AppError("invalidArchive"));
              done(null, chunk);
            },
          });
          await pipeline(
            stream,
            validate,
            createWriteStream(target, { flags: "wx", mode: 0o600 }),
          );
          if (size !== entry.uncompressedSize || crc !== entry.crc32)
            throw new AppError("invalidArchive");
        }
        zip.readEntry();
      })().catch(fail);
    });
    zip.readEntry();
  });
}
