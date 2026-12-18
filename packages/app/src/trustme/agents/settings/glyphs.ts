// The glyphs an agent's picture can be, and the colours behind them. The daemon renders the chosen glyph on its colour
// to the 256 px PNG that becomes the project icon (trustme/migrate/icons.ts has the same set, from lucide 1.83.0, ISC);
// the app draws the same tile as an SVG for previews, so the picker shows what the daemon will make.
const GLYPHS: Readonly<Record<string, string>> = {
  "heart-pulse":
    '<path d="M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"/><path d="M3.22 13H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
  briefcase:
    '<path d="M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/><rect width="20" height="14" x="2" y="6" rx="2"/>',
  mail: '<path d="m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"/><rect x="2" y="4" width="20" height="16" rx="2"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  "graduation-cap":
    '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  "shopping-basket":
    '<path d="m15 11-1 9"/><path d="m19 11-4-7"/><path d="M2 11h20"/><path d="m3.5 11 1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.7-7.4"/><path d="M4.5 15.5h15"/><path d="m5 11 4-7"/><path d="m9 11 1 9"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  wallet:
    '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
};

export const GLYPH_NAMES: readonly string[] = Object.keys(GLYPHS);

export const GLYPH_LABELS: Readonly<Record<string, string>> = {
  "heart-pulse": "Health",
  briefcase: "Work",
  mail: "Mail",
  bot: "Assistant",
  "graduation-cap": "Learning",
  "shopping-basket": "Shopping",
  clock: "Time",
  wallet: "Money",
};

/** The colours behind a glyph (#rrggbb: the daemon draws them into the picture). */
export const AGENT_COLORS: readonly string[] = [
  "#e8590c",
  "#f08c00",
  "#2f9e44",
  "#0c8599",
  "#1971c2",
  "#6741d9",
  "#c2255c",
  "#495057",
];

export const DEFAULT_APPEARANCE = { glyph: "bot", color: "#1971c2" } as const;

/** The glyph on a rounded tile of its colour, as the SVG data URI a project icon accepts for display. */
export function glyphDataUri(glyph: string, color: string, size = 96): string {
  const nodes = GLYPHS[glyph] ?? GLYPHS.bot!;
  const scale = size / 40;
  const offset = (size - 24 * scale) / 2;
  const radius = Math.round(size * (56 / 256));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="${color}"/>` +
    `<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${nodes}</g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}