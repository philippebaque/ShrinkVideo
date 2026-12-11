import { Language } from "../types";
import { de } from "./de";
import { en } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { it } from "./it";
import { Translations } from "./types";

export const translations: Record<Language, Translations> = {
  fr,
  en,
  de,
  es,
  it,
};

export function detectInitialLanguage(): Language {
  const nav = (navigator.language || "fr").toLowerCase().slice(0, 2);
  if (nav === "fr" || nav === "en" || nav === "de" || nav === "es" || nav === "it") {
    return nav;
  }
  return "en";
}
