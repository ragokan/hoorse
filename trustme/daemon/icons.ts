// The lucide icons the trustme agents use, from lucide v1.83.0 (ISC), vendored as icon nodes so the daemon
// renders a 256×256 PNG with macOS's sips without a package install. The app knows the PNG by its header and shows the
// agent's face in its place (DRAWN_TILE in packages/app/src/trustme/agents/icon.tsx).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type LucideNode = readonly [tag: string, attrs: Readonly<Record<string, string>>];

const ICONS: Readonly<Record<string, readonly LucideNode[]>> = {
  "heart-pulse": [
    [
      "path",
      {
        d: "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5",
      },
    ],
    ["path", { d: "M3.22 13H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27" }],
  ],
  briefcase: [
    ["path", { d: "M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" }],
    ["rect", { width: "20", height: "14", x: "2", y: "6", rx: "2" }],
  ],
  mail: [
    ["path", { d: "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7" }],
    ["rect", { x: "2", y: "4", width: "20", height: "16", rx: "2" }],
  ],
  bot: [
    ["path", { d: "M12 8V4H8" }],
    ["rect", { width: "16", height: "12", x: "4", y: "8", rx: "2" }],
    ["path", { d: "M2 14h2" }],
    ["path", { d: "M20 14h2" }],
    ["path", { d: "M15 13v2" }],
    ["path", { d: "M9 13v2" }],
  ],
  "graduation-cap": [
    [
      "path",
      {
        d: "M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z",
      },
    ],
    ["path", { d: "M22 10v6" }],
    ["path", { d: "M6 12.5V16a6 3 0 0 0 12 0v-3.5" }],
  ],
  "shopping-basket": [
    ["path", { d: "m15 11-1 9" }],
    ["path", { d: "m19 11-4-7" }],
    ["path", { d: "M2 11h20" }],
    ["path", { d: "m3.5 11 1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.7-7.4" }],
    ["path", { d: "M4.5 15.5h15" }],
    ["path", { d: "m5 11 4-7" }],
    ["path", { d: "m9 11 1 9" }],
  ],
  clock: [
    ["circle", { cx: "12", cy: "12", r: "10" }],
    ["path", { d: "M12 6v6l4 2" }],
  ],
  wallet: [
    [
      "path",
      {
        d: "M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1",
      },
    ],
    ["path", { d: "M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" }],
  ],
};

export const LUCIDE_ICON_NAMES = Object.keys(ICONS).sort();

export function hasLucideIcon(name: string): boolean {
  return Object.hasOwn(ICONS, name);
}

function attrs(values: Readonly<Record<string, string>>): string {
  return Object.entries(values)
    .map(([key, value]) => ` ${key}="${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`)
    .join("");
}

/** The 256×256 SVG: a rounded tile in the agent colour with the white lucide glyph centred on it. */
export function lucideIconSvg(name: string, color: string, size = 256): string {
  if (!/^#[0-9a-fA-F]{6}$/.test(color))
    throw new Error(`invalid icon colour ${JSON.stringify(color)}`);
  const nodes = ICONS[name];
  if (!nodes)
    throw new Error(
      `unknown lucide icon ${JSON.stringify(name)} (known: ${LUCIDE_ICON_NAMES.join(", ")})`,
    );
  const radius = Math.round(size * (56 / 256));
  const scale = size / 40;
  const offset = (size - 24 * scale) / 2;
  const glyph = nodes.map(([tag, values]) => `<${tag}${attrs(values)}/>`).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="${color}"/>` +
    `<g transform="translate(${offset} ${offset}) scale(${scale})" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`
  );
}

/** Render a lucide icon on its colour as a 256×256 RGBA PNG (macOS: sips rasterizes the SVG). */
export function renderLucideIconPng(name: string, color: string, size = 256): Buffer {
  const svg = lucideIconSvg(name, color, size);
  const work = mkdtempSync(join(tmpdir(), "trustme-icon-"));
  try {
    const input = join(work, "icon.svg");
    const output = join(work, "icon.png");
    writeFileSync(input, svg);
    const rendered = Bun.spawnSync(["sips", "-s", "format", "png", input, "--out", output], {
      stdout: "ignore",
      stderr: "ignore",
    });
    if (rendered.exitCode !== 0) throw new Error(`sips exited with code ${rendered.exitCode}`);
    const png = readFileSync(output);
    // The app shows the face only for a PNG with this header: IHDR's size, 8 bits per channel, RGBA.
    const [width, height, depth, type] = [
      png.readUInt32BE(16),
      png.readUInt32BE(20),
      png[24],
      png[25],
    ];
    if (width !== size || height !== size || depth !== 8 || type !== 6)
      throw new Error(
        `icon ${name} rendered at ${width}×${height}, depth ${depth}, colour type ${type}; expected ${size}×${size} RGBA`,
      );
    return png;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
