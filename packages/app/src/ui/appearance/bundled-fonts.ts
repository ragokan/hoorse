// The app's bundled variable fonts (Geist, Inter, Geist Mono): sources, versions, hashes and licences in
// assets/fonts/SOURCES.md. Importing a font registers it before the first frame and evaluates to its family
// name; the licence files ship beside them as assets.
import Geist from "../../../assets/fonts/Geist-Variable.woff2";
import GeistMono from "../../../assets/fonts/GeistMono-Variable.woff2";
import Inter from "../../../assets/fonts/Inter-Variable.woff2";
import geistLicense from "../../../assets/fonts/OFL-Geist.txt?url";
import interLicense from "../../../assets/fonts/OFL-Inter.txt?url";

/** The family each bundled font file registers under, by Settings › Appearance choice id. */
export const BUNDLED_FONT_FAMILIES: Record<string, string> = {
  geist: Geist,
  inter: Inter,
  "geist-mono": GeistMono,
};

/** The bundled fonts' licence files, shipped with the app (their asset URLs). */
export const BUNDLED_FONT_LICENSES = { geist: geistLicense, inter: interLicense };
