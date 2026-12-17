// `#bundled-font-files` in the iOS packages (the `hoorse-no-bundled-fonts` resolve condition, which
// scripts/package-mobile.sh adds to an iOS target's nsh.json): no font file is imported, so none ships; the iPad draws
// the system font. See font-files.ts.

/** No bundled font files. */
export const BUNDLED_FONT_URLS: Record<string, string> = {};

/** No licence files: there are no fonts to go with. */
export const BUNDLED_FONT_LICENSES: Record<string, string> = {};
