import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codeRoot } from "./config.ts";
const messages = JSON.parse(
  readFileSync(join(codeRoot, "shared/messages.json"), "utf8"),
) as Record<string, string[]>;
export function translate(language: string, key: string) {
  return (
    messages[key]?.[language === "en" ? 1 : language === "de" ? 2 : 0] || key
  );
}
