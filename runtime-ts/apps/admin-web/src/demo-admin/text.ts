import { language } from "./language.js";

export const tr = (chinese: string, english: string): string =>
  language === "en" ? english : chinese;
