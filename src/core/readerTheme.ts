/**
 * Reader mode themes, as Safari offers them.
 *
 * A theme is three colours. The reader script in the page uses them for the
 * background, the text and the links, so the theme is one value to pass and
 * one value to test.
 */

export type ReaderThemeName = "light" | "sepia" | "grey" | "dark";

export interface ReaderTheme {
  name: ReaderThemeName;
  background: string;
  color: string;
  link: string;
}

export const READER_THEMES: Record<ReaderThemeName, ReaderTheme> = {
  light: { name: "light", background: "#fbfbf8", color: "#1b1b1b", link: "#1d4ed8" },
  sepia: { name: "sepia", background: "#f4ecd8", color: "#3b2f1e", link: "#8a5a1a" },
  grey: { name: "grey", background: "#2b2b2b", color: "#e6e6e6", link: "#8ab4f8" },
  dark: { name: "dark", background: "#121212", color: "#d8d8d8", link: "#8ab4f8" },
};

export function isReaderTheme(name: string): name is ReaderThemeName {
  return Object.prototype.hasOwnProperty.call(READER_THEMES, name);
}

/** A theme by name, or light when the name is unknown. */
export function readerTheme(name: string): ReaderTheme {
  return isReaderTheme(name) ? READER_THEMES[name] : READER_THEMES.light;
}
