// The app's bundled variable fonts (Geist, Inter, Geist Mono) on the Mac and in the desktop web app: sources, versions,
// hashes and licences in assets/fonts/SOURCES.md. The font files ship as assets (font-files.ts); the chosen ones are
// registered before the root mounts (store.prepareBundledFonts), and other choices are registered on demand from Settings.
// iOS and Android bundle no font: they draw the system font, and their packages hold no font file (font-files-none.ts).
import { registerFont, signal } from "nsh";
import { BUNDLED_FONT_URLS, BUNDLED_FONT_LICENSES } from "#bundled-font-files";
import { isMobilePlatform } from "../../app/platform/form-factor";

export { BUNDLED_FONT_URLS, BUNDLED_FONT_LICENSES };

/** The Mac and the desktop web draw the bundled fonts; iOS, Android and a browser in the phone idiom draw the system font. */
export const BUNDLED_FONTS_SUPPORTED: boolean = !isMobilePlatform;

/** The family each bundled font file registers under, by Settings › Appearance choice id. */
export const BUNDLED_FONT_FAMILIES: Record<string, string> = {
  geist: "Geist",
  inter: "Inter Variable",
  "geist-mono": "Geist Mono",
};

/** The families NSH reported for registered choices; the expected family stands in when registration fails. */
export const bundledFontRegistry = signal<Record<string, string>>({});
const pending: Record<string, Promise<string>> = {};

/** Registers one bundled font file (once) and resolves with its NSH family name ("" for an id with no file, as on iOS and Android). */
export function registerBundledFont(
  id: string,
  register: (source: string) => Promise<{ family: string }> = registerFont,
): Promise<string> {
  const done = bundledFontRegistry()[id];
  if (done) return Promise.resolve(done);
  const waiting = pending[id];
  if (waiting) return waiting;
  const url = BUNDLED_FONT_URLS[id];
  const expected = BUNDLED_FONT_FAMILIES[id];
  if (!url || !expected) return Promise.resolve("");
  const next = register(url)
    .then((font) => {
      bundledFontRegistry.set({ ...bundledFontRegistry(), [id]: font.family });
      return font.family;
    })
    .catch((error) => {
      console.error(`bundled font ${id} did not register:`, error);
      bundledFontRegistry.set({ ...bundledFontRegistry(), [id]: expected });
      return expected;
    })
    .finally(() => {
      delete pending[id];
    });
  pending[id] = next;
  return next;
}

/** The family currently registered for a choice id, or undefined when it is not registered yet. */
export function registeredBundledFamily(id: string): string | undefined {
  return bundledFontRegistry()[id];
}
