import { createContext, useContext } from "react";
import type { Language } from "./i18n";
export const Locale = createContext<{
  language: Language;
  setLanguage: (value: Language) => void;
  t: (key: string) => string;
}>({ language: "uk", setLanguage: () => {}, t: (k) => k });
export const useLocale = () => useContext(Locale);
