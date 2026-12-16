// The bundled font files as assets (`?url` imports ship them): Geist, Inter and Geist Mono, with their OFL licences.
// Sources, versions and hashes: assets/fonts/SOURCES.md. The macOS and desktop web builds resolve `#bundled-font-files`
// (package.json "imports") here; the iOS and Android packages resolve it to font-files-none.ts and ship none of them.
import geistUrl from "../../../assets/fonts/Geist-Variable.woff2?url";
import geistMonoUrl from "../../../assets/fonts/GeistMono-Variable.woff2?url";
import interUrl from "../../../assets/fonts/Inter-Variable.woff2?url";
import geistLicense from "../../../assets/fonts/OFL-Geist.txt?url";
import interLicense from "../../../assets/fonts/OFL-Inter.txt?url";

/** The bundled font files' asset URLs, by Settings › Appearance choice id. */
export const BUNDLED_FONT_URLS: Record<string, string> = {
  geist: geistUrl,
  inter: interUrl,
  "geist-mono": geistMonoUrl,
};

/** The bundled fonts' licence files, shipped with the app (their asset URLs). */
export const BUNDLED_FONT_LICENSES: Record<string, string> = { geist: geistLicense, inter: interLicense };
