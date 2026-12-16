// Generates the icon assets and src/ui/icons/registry.ts:
//   bun src/ui/icons/generate-icons.mjs        (run in packages/app)
// Reads the `lucide` devDependency's icon nodes for ICONS. A new Lucide icon goes in ICONS (its canonical
// lucide file name; a lucide named import can be an alias). The imported brand marks in CUSTOM_FILES are kept
// as hand-maintained SVGs in assets/icons/custom/; the generator writes the rest of that folder (CUSTOM_LOCAL).
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { icons } from "lucide";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const lucideVersion = createRequire(import.meta.url)("lucide/package.json").version;

// The Lucide icons the app uses, canonical names, sorted. Glyphs the Ink & Signal mockup draws with marks of its
// own are in CUSTOM_LOCAL instead (`dots`, `dots-vertical`, `sidebar`, `panel`, `chat`, `gauge`, `code`).
const ICONS = [
  "apple", "archive", "archive-restore", "arrow-down", "arrow-left", "arrow-left-to-line", "arrow-right", "arrow-up",
  "bell", "bot", "boxes", "brain", "calendar-clock", "check", "check-check", "chevron-down", "chevron-left",
  "chevron-right", "chevron-up", "circle", "circle-alert", "circle-check", "circle-dot", "circle-minus",
  "circle-question-mark", "circle-x", "clipboard-paste", "copy", "corner-down-left", "cpu", "diff", "download",
  "external-link", "eye", "eye-off", "file", "file-diff", "file-exclamation-point", "file-symlink", "file-text",
  "files", "flag", "focus", "folder", "folder-git-2", "folder-minus", "folder-open", "folder-plus", "git-branch", "git-commit-horizontal", "git-pull-request", "globe",
  "hash", "house", "image", "image-off", "info", "keyboard", "laptop", "layers", "link-2", "list-tree", "maximize-2",
  "message-square", "message-square-plus", "minimize-2", "monitor", "monitor-smartphone", "palette", "paperclip",
  "pencil", "pin", "pin-off", "play", "plug", "plus", "puzzle", "refresh-cw", "rotate-ccw-clock", "rotate-cw",
  "scan", "scissors", "scroll-text", "search", "send", "server", "settings", "shield", "shield-off", "sparkles",
  "split", "square", "square-check-big", "square-pen", "square-terminal", "star", "summary", "terminal", "trash",
  "triangle-alert", "type", "undo-2", "upload", "wrench", "x", "zoom-in", "zoom-out",
];
const names = [...new Set(ICONS)].sort();

// Every glyph's stroke: the Ink & Signal mockup's `.i` (1.7 in a 24 box).
const BASE_STROKE = "1.7";

// Stroke exceptions: name → widths besides BASE_STROKE.
const STROKE_EXCEPTIONS = {
  "2.4": ["plus"],
  "2.2": ["folder-plus", "keyboard", "folder", "check", "x"],
  "2": ["chevron-right"],
};

// Glyphs also filled with their color (`fill: theme.colors.foreground`): the pinned usage pin, and
// ComposerCancelButton's Square (`fill="white"`). Drawn filled with `<Icon filled />`.
const FILLED = ["pin", "square"];

// Lucide keys its icons (and aliases) by PascalCase name: `arrow-left` is `ArrowLeft`.
function iconNode(name) {
  const node = icons[name.replace(/(^|-)([a-z0-9])/g, (_, __, c) => c.toUpperCase())];
  if (!node) throw new Error(`lucide ${lucideVersion} has no icon ${name}`);
  return node;
}

const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
function attrs(obj) {
  return Object.entries(obj)
    .filter(([k]) => k !== "key")
    .map(([k, v]) => ` ${kebab(k)}="${String(v).replace(/currentColor/g, "#000000")}"`)
    .join("");
}
function lucideSvg(node, strokeWidth, fill = "none") {
  const children = node.map(([tag, a]) => `<${tag}${attrs(a)}/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="${fill}" stroke="#000000" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round">${children}</svg>\n`;
}

const assets = join(root, "assets/icons");
rmSync(join(assets, "lucide"), { recursive: true, force: true });
for (const sw of Object.keys(STROKE_EXCEPTIONS)) rmSync(join(assets, `lucide-${sw}`), { recursive: true, force: true });
mkdirSync(join(assets, "lucide"), { recursive: true });
for (const name of names) writeFileSync(join(assets, "lucide", `${name}.svg`), lucideSvg(iconNode(name), BASE_STROKE));
for (const [sw, list] of Object.entries(STROKE_EXCEPTIONS)) {
  mkdirSync(join(assets, `lucide-${sw}`), { recursive: true });
  for (const name of list) writeFileSync(join(assets, `lucide-${sw}`, `${name}.svg`), lucideSvg(iconNode(name), sw));
}
rmSync(join(assets, "lucide-filled"), { recursive: true, force: true });
mkdirSync(join(assets, "lucide-filled"), { recursive: true });
for (const name of FILLED) writeFileSync(join(assets, "lucide-filled", `${name}.svg`), lucideSvg(iconNode(name), BASE_STROKE, "#000000"));

// Imported brand marks: one-color paths, tinted like lucide icons, kept by hand in assets/icons/custom/<name>.svg.
const CUSTOM_FILES = ["azure", "claude", "gemini", "hoorse-logo", "opencode"];
// Generated marks: OpenDesign's own mark (/favicon.svg from open-design.ai, read 2026-12-08),
// Architect Inference's own mark (/favicon.svg from inference.ai.exchange, read 2026-12-15), Bifrost's own mark
// (docs/favicon.png from github.com/maximhq/bifrost, read 2026-12-16), the
// thinking effort's five bars, `effort-level-N` with N lit (the rest at 14 %), and the Ink & Signal mockup's own
// glyphs (mockups/01 `<symbol id="i-…">`), `stroked` ones at BASE_STROKE like the Lucide glyphs.
const CUSTOM_LOCAL = {
  chat: {
    box: "0 0 24 24",
    stroked: true,
    body:
      '<path d="M4.5 5h9.5a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2H9l-3.5 3v-3h-1a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/>' +
      '<path d="M16 9h3.5a2 2 0 0 1 2 2v5.5a2 2 0 0 1-2 2h-1v2.8L15 18.5h-3a2 2 0 0 1-2-2v-.5"/>',
  },
  code: { box: "0 0 24 24", stroked: true, body: '<path d="M9 7.5L4.5 12 9 16.5M15 7.5l4.5 4.5-4.5 4.5"/>' },
  dots: { box: "0 0 24 24", body: '<circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/>' },
  "dots-vertical": { box: "0 0 24 24", body: '<circle cx="12" cy="6" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="18" r="1.4"/>' },
  gauge: {
    box: "0 0 24 24",
    stroked: true,
    body: '<path d="M4.6 17a8.5 8.5 0 1 1 14.8 0"/><path d="M12 14l3.6-4"/><circle cx="12" cy="14.2" r="1.2" fill="#000000" stroke="none"/>',
  },
  panel: { box: "0 0 24 24", stroked: true, body: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M14.5 4.5v15"/>' },
  sidebar: { box: "0 0 24 24", stroked: true, body: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.5 4.5v15"/>' },
  tasks: { box: "0 0 24 24", stroked: true, body: '<path d="M4 7.2l1.6 1.6L8.4 6M4 15.2l1.6 1.6L8.4 14M11.5 7.5h8.5M11.5 15.5h8.5"/>' },
  // The Work card's widget glyph: a rounded square holding a smaller square at its top right.
  work: { box: "0 0 24 24", stroked: true, body: '<rect x="3" y="3" width="18" height="18" rx="2"/><rect x="12" y="6.5" width="5.5" height="8" rx="1.2"/>' },
  "effort-level-1": { box: "0 0 22 22", body: '<rect x="0" y="13.4" width="2" height="5.6" rx="1"/><rect x="5" y="10.8" width="2" height="8.2" rx="1" fill-opacity="0.14"/><rect x="10" y="8.2" width="2" height="10.8" rx="1" fill-opacity="0.14"/><rect x="15" y="5.6" width="2" height="13.4" rx="1" fill-opacity="0.14"/><rect x="20" y="3" width="2" height="16" rx="1" fill-opacity="0.14"/>' },
  "effort-level-2": { box: "0 0 22 22", body: '<rect x="0" y="13.4" width="2" height="5.6" rx="1"/><rect x="5" y="10.8" width="2" height="8.2" rx="1"/><rect x="10" y="8.2" width="2" height="10.8" rx="1" fill-opacity="0.14"/><rect x="15" y="5.6" width="2" height="13.4" rx="1" fill-opacity="0.14"/><rect x="20" y="3" width="2" height="16" rx="1" fill-opacity="0.14"/>' },
  "effort-level-3": { box: "0 0 22 22", body: '<rect x="0" y="13.4" width="2" height="5.6" rx="1"/><rect x="5" y="10.8" width="2" height="8.2" rx="1"/><rect x="10" y="8.2" width="2" height="10.8" rx="1"/><rect x="15" y="5.6" width="2" height="13.4" rx="1" fill-opacity="0.14"/><rect x="20" y="3" width="2" height="16" rx="1" fill-opacity="0.14"/>' },
  "effort-level-4": { box: "0 0 22 22", body: '<rect x="0" y="13.4" width="2" height="5.6" rx="1"/><rect x="5" y="10.8" width="2" height="8.2" rx="1"/><rect x="10" y="8.2" width="2" height="10.8" rx="1"/><rect x="15" y="5.6" width="2" height="13.4" rx="1"/><rect x="20" y="3" width="2" height="16" rx="1" fill-opacity="0.14"/>' },
  "effort-level-5": { box: "0 0 22 22", body: '<rect x="0" y="13.4" width="2" height="5.6" rx="1"/><rect x="5" y="10.8" width="2" height="8.2" rx="1"/><rect x="10" y="8.2" width="2" height="10.8" rx="1"/><rect x="15" y="5.6" width="2" height="13.4" rx="1"/><rect x="20" y="3" width="2" height="16" rx="1"/>' },

  // Architect Inference's mark: the navy tile with the white prompt, drawn as one evenodd path so
  // the theme tint fills the tile and the prompt stays open. Geometry of /favicon.svg (rounded caps).
  architect: {
    box: "0 0 32 32",
    body:
      '<!-- Architect Inference\'s own mark: https://inference.ai.exchange/favicon.svg (read 2026-12-15); see docs/design.md#provider-marks -->' +
      '<path fill-rule="evenodd" clip-rule="evenodd" d="M7 0H25A7 7 0 0 1 32 7V25A7 7 0 0 1 25 32H7A7 7 0 0 1 0 25V7A7 7 0 0 1 7 0ZM9.919 9.581L15.419 15.081A1.3 1.3 0 0 1 15.419 16.919L9.919 22.419A1.3 1.3 0 0 1 8.081 20.581L12.662 16 8.081 11.419A1.3 1.3 0 0 1 9.919 9.581ZM17 20.7H23.5A1.3 1.3 0 0 1 23.5 23.3H17A1.3 1.3 0 0 1 17 20.7Z"/>',
  },
  opendesign: {
    box: "0 0.726562 82 82",
    body:
      '<!-- OpenDesign\'s own mark: https://open-design.ai/favicon.svg (read 2026-12-08); see docs/design.md#provider-marks -->' +
      '<path d="M41 0.726562C76.5753 0.726562 82 6.15121 82 41.7266C82 77.3019 76.5753 82.7266 41 82.7266C5.42465 82.7266 0 77.3019 0 41.7266C0 6.15121 5.42465 0.726562 41 0.726562ZM40.8906 16.4258C26.9164 16.4258 15.5879 27.7543 15.5879 41.7285C15.5879 46.7757 15.5879 58.0219 15.5879 63.665C15.588 65.5281 17.091 67.0312 18.9541 67.0312H40.8906C54.8647 67.0311 66.1932 55.7026 66.1934 41.7285C66.1934 27.7544 54.8647 16.4259 40.8906 16.4258ZM40.8906 21.4863C52.0699 21.4864 61.1328 30.5492 61.1328 41.7285C61.1327 52.9078 52.0699 61.9706 40.8906 61.9707C29.7113 61.9707 20.6485 52.9078 20.6484 41.7285C20.6484 30.5491 29.7113 21.4863 40.8906 21.4863ZM32.6445 32.2549C31.9921 32.0027 31.3503 32.6469 31.5996 33.3037L39.3145 53.6045C39.6345 54.4468 40.877 54.2162 40.877 53.3145V41.6836H52.665C53.5605 41.6836 53.7908 40.4368 52.9551 40.1133L32.6445 32.2549Z"/>',
  },
  // Bifrost's own mark: the square tile with the five-block glyph cut out, /docs/favicon.png of
  // github.com/maximhq/bifrost (read 2026-12-16), scaled uniformly into the 32 box (the source is 1408 x 1420).
  bifrost: {
    box: "0 0 32 32",
    body:
      '<!-- Bifrost\'s own mark: https://raw.githubusercontent.com/maximhq/bifrost/dev/docs/favicon.png (read 2026-12-16); see docs/design.md#provider-marks -->' +
      '<path fill-rule="evenodd" clip-rule="evenodd" d="M0.135 0H31.865V32H0.135ZM8.654 6.851H19.673V10.524H8.654ZM19.673 10.524H23.346V14.197H19.673ZM12.327 14.197H16V17.893H12.327ZM19.673 17.893H23.346V21.566H19.673ZM8.654 21.566H19.673V25.239H8.654Z"/>',
  },
  // The OpenAI blossom mark, inlined.
  openai: {
    box: "0 0 24 24",
    body:
      '<path d="M21.55 10.004a5.416 5.416 0 00-.478-4.501c-1.217-2.09-3.662-3.166-6.05-2.66A5.59 5.59 0 0010.831 1C8.39.995 6.224 2.546 5.473 4.838A5.553 5.553 0 001.76 7.496a5.487 5.487 0 00.691 6.5 5.416 5.416 0 00.477 4.502c1.217 2.09 3.662 3.165 6.05 2.66A5.586 5.586 0 0013.168 23c2.443.006 4.61-1.546 5.361-3.84a5.553 5.553 0 003.715-2.66 5.488 5.488 0 00-.693-6.497v.001zm-8.381 11.558a4.199 4.199 0 01-2.675-.954c.034-.018.093-.05.132-.074l4.44-2.53a.71.71 0 00.364-.623v-6.176l1.877 1.069c.02.01.033.029.036.05v5.115c-.003 2.274-1.87 4.118-4.174 4.123zM4.192 17.78a4.059 4.059 0 01-.498-2.763c.032.02.09.055.131.078l4.44 2.53c.225.13.504.13.73 0l5.42-3.088v2.138a.068.068 0 01-.027.057L9.9 19.288c-1.999 1.136-4.552.46-5.707-1.51h-.001zM3.023 8.216A4.15 4.15 0 015.198 6.41l-.002.151v5.06a.711.711 0 00.364.624l5.42 3.087-1.876 1.07a.067.067 0 01-.063.005l-4.489-2.559c-1.995-1.14-2.679-3.658-1.53-5.63h.001zm15.417 3.54l-5.42-3.088L14.896 7.6a.067.067 0 01.063-.006l4.489 2.557c1.998 1.14 2.683 3.662 1.529 5.633a4.163 4.163 0 01-2.174 1.807V12.38a.71.71 0 00-.363-.623zm1.867-2.773a6.04 6.04 0 00-.132-.078l-4.44-2.53a.731.731 0 00-.729 0l-5.42 3.088V7.325a.068.068 0 01.027-.057L14.1 4.713c2-1.137 4.555-.46 5.707 1.513.487.833.664 1.809.499 2.757h.001zm-11.741 3.81l-1.877-1.068a.065.065 0 01-.036-.051V6.559c.001-2.277 1.873-4.122 4.181-4.12.976 0 1.92.338 2.671.954-.034.018-.092.05-.131.073l-4.44 2.53a.71.71 0 00-.365.623l-.003 6.173v.002zm1.02-2.168L12 9.25l2.414 1.375v2.75L12 14.75l-2.415-1.375v-2.75z" fill-rule="evenodd" clip-rule="evenodd"/>',
  },
};
const customNames = [...CUSTOM_FILES, ...Object.keys(CUSTOM_LOCAL)].sort();
mkdirSync(join(assets, "custom"), { recursive: true });
for (const [name, local] of Object.entries(CUSTOM_LOCAL)) {
  const { body, box } = local;
  const paint = local.stroked
    ? `fill="none" stroke="#000000" stroke-width="${BASE_STROKE}" stroke-linecap="round" stroke-linejoin="round"`
    : 'fill="#000000"';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="${box}" ${paint}>${body}</svg>\n`;
  writeFileSync(join(assets, "custom", `${name}.svg`), svg);
}

// The registry: static imports, so every asset ships.
const ident = (n) => "i_" + n.replace(/-/g, "_");
let out = `// Generated by src/ui/icons/generate-icons.mjs from lucide ${lucideVersion}: do not edit.\n`;
out += `import type { ImageAsset } from "nsh";\n\n`;
for (const n of names) out += `import ${ident(n)} from "../../../assets/icons/lucide/${n}.svg";\n`;
for (const [sw, list] of Object.entries(STROKE_EXCEPTIONS)) {
  for (const n of list) out += `import ${ident(n)}_${sw.replace(".", "_")} from "../../../assets/icons/lucide-${sw}/${n}.svg";\n`;
}
for (const n of FILLED) out += `import ${ident(n)}_filled from "../../../assets/icons/lucide-filled/${n}.svg";\n`;
for (const n of customNames) out += `import ${ident(n)} from "../../../assets/icons/custom/${n}.svg";\n`;
out += `\n/** The ${names.length} Lucide icons the app uses, canonical names. */\n`;
out += `export const LUCIDE_ICON_NAMES = [\n${names.map((n) => `  "${n}",`).join("\n")}\n] as const;\n\n`;
out += `/** The brand marks and the Ink & Signal mockup's glyphs. */\nexport const CUSTOM_ICON_NAMES = [${customNames.map((n) => `"${n}"`).join(", ")}] as const;\n\n`;
out += `export type LucideIconName = (typeof LUCIDE_ICON_NAMES)[number];\nexport type CustomIconName = (typeof CUSTOM_ICON_NAMES)[number];\nexport type IconName = LucideIconName | CustomIconName;\n\n`;
out += `/** The glyphs' stroke (${BASE_STROKE}, the mockup's) and the widths besides it some icons are drawn with. */\nexport type IconStrokeWidth = ${BASE_STROKE} | ${Object.keys(STROKE_EXCEPTIONS).join(" | ")};\n\n`;
out += `export const ICON_ASSETS: Record<IconName, ImageAsset> = {\n`;
for (const n of [...names, ...customNames]) out += `  "${n}": ${ident(n)},\n`;
out += `};\n\n`;
out += `/** Assets at another stroke width: \`STROKE_VARIANTS[width][name]\`. */\nexport const STROKE_VARIANTS: Partial<Record<IconStrokeWidth, Partial<Record<IconName, ImageAsset>>>> = {\n`;
for (const [sw, list] of Object.entries(STROKE_EXCEPTIONS)) {
  out += `  ${sw}: { ${list.map((n) => `"${n}": ${ident(n)}_${sw.replace(".", "_")}`).join(", ")} },\n`;
}
out += `};\n\n`;
out += `/** Glyphs the source also fills with their color (\`<Icon filled />\`): the pinned usage pin, Stop's square. */\nexport const FILLED_VARIANTS: Partial<Record<IconName, ImageAsset>> = { ${FILLED.map((n) => `"${n}": ${ident(n)}_filled`).join(", ")} };\n`;
writeFileSync(join(here, "registry.ts"), out);
console.log(`lucide ${lucideVersion}: ${names.length} icons, ${Object.values(STROKE_EXCEPTIONS).flat().length} stroke variants, ${customNames.length} custom, ${FILLED.length} filled`);