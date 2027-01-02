// Writes theme.json (the build-time fallback theme) from the code defaults:
//   bun src/ui/appearance/generate-theme-json.ts
//   bun --conditions hoorse-trustme src/ui/appearance/generate-theme-json.ts    Trustme's, trustme-theme.json (scripts/channel.mjs)
// Monokai Pro Darker with the pointer's sizes: UI 15, content 15.5, code 15 (the phone's are in `DEFAULT_APPEARANCE_SETTINGS.touch`).
import { buildNshTheme } from "./theme";

declare const Bun: { write(path: URL, data: string): Promise<number> };
import { DEFAULT_APPEARANCE_SETTINGS } from "./settings";
import { trustme } from "#trustme";

const theme = buildNshTheme({
  settings: DEFAULT_APPEARANCE_SETTINGS.pointer,
  uiFamily: "system-ui",
  monoFamily: "ui-monospace, monospace", // `DEFAULT_MONO_FONT` (fonts.ts imports nsh, which Bun cannot load)
});
const out = new URL(trustme ? "../../../trustme-theme.json" : "../../../theme.json", import.meta.url);
await Bun.write(out, JSON.stringify(theme, null, 2) + "\n");
console.log(`wrote ${out.pathname}: ${Object.keys(theme.cssVars.theme).length} tokens`);