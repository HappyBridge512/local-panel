import dictionary from "../../shared/messages.json";
export type Language = "uk" | "en" | "de";
export const messages = dictionary as Record<string, string[]>;
export function translate(language: Language, key: string): string {
  return messages[key]?.[{ uk: 0, en: 1, de: 2 }[language]] || key;
}
