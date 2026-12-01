import { z } from "zod";
import type { Store } from "../db.ts";
import { AppError } from "../errors.ts";
export const commandSchema = z.object({
  executable: z.string().min(1).max(512),
  args: z.array(z.string().max(4096)).max(100).default([]),
});
export const projectSchema = z.object({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
  type: z.enum(["node", "python", "static", "custom"]).default("node"),
  command: commandSchema,
  dependencies: commandSchema.nullable().default(null),
  port: z.number().int().min(1024).max(65535).nullable().default(8000),
  autostart: z.boolean().default(false),
  restart: z.boolean().default(true),
  maxRestarts: z.number().int().min(0).max(10).default(3),
  logLimitMb: z.number().int().min(1).max(50).default(5),
});
export type Command = z.infer<typeof commandSchema>;
export type Project = z.infer<typeof projectSchema> & {
  id: string;
  created: number;
  status: string;
};
export function projectTables(store: Store) {
  store.db.exec(
    `CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,config TEXT NOT NULL,created INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'stopped');`,
  );
}
export function project(store: Store, id: string): Project {
  const row = store.db.prepare("SELECT * FROM projects WHERE id=?").get(id);
  if (!row) throw new AppError("notFound", 404);
  return {
    ...JSON.parse(String(row.config)),
    id: String(row.id),
    name: String(row.name),
    created: Number(row.created),
    status: String(row.status),
  };
}
export function allProjects(store: Store): Project[] {
  return store.db
    .prepare("SELECT id FROM projects ORDER BY created DESC")
    .all()
    .map((r) => project(store, String(r.id)));
}
