#!/usr/bin/env node
// A channel's raster icons, made from its mark: one white line in Hoorse's 1024 icon frame (assets/images/source/).
//
//   node scripts/channel-icons.mjs trustme       write assets/images/trustme/*.png (macOS: sips renders the SVGs)
//   node --test scripts/channel-icons.test.mjs    the checks of the committed files
//
// Each file is the composition Hoorse's own PNG of that name has, measured from assets/images/*.png: the 1024 frame on
// the same tile at the same scale, so a channel's assets relate to its icon as Hoorse's do to Hoorse's, line weight
// included. Notification icon and favicon are glyphs: Hoorse fits the horse into a centred 75% box there, so the mark's
// ink is fitted into the same box. The Android monochrome (themed) icon is the foreground itself (the manifest names it
// twice). Hoorse's and the beta's PNGs were made by hand before this script and stay as they are.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

/** The channels whose icons this script makes: the mark, the tile colour and the output folder (under assets/images). */
export const CHANNEL_ICONS = {
  trustme: { mark: "source/trustme-mark.svg", fill: "#1A73E8", dir: "trustme" },
};

const TILES = {
  /** Full bleed: nsh's icon.ios (hoorse-icon.svg). */
  square: (fill) => `<rect width="1024" height="1024" fill="${fill}"/>`,
  /** The Mac's inset rounded square (hoorse-icon-macos.svg). */
  macos: (fill) => `<rect x="61.44" y="61.44" width="901.12" height="901.12" rx="201.6" fill="${fill}"/>`,
  /** Full bleed with round corners: the splash and the favicon. */
  rounded: (fill) => `<rect width="1024" height="1024" rx="230" fill="${fill}"/>`,
};

/** The files, by name: pixel size, tile, and the mark's scale about the frame's centre or the share of the size its ink fills. */
export const ASSETS = {
  "icon.png": { size: 1024, tile: "square", scale: 1, opaque: true },
  "icon-macos.png": { size: 512, tile: "macos", scale: 0.88 },
  "android-icon-foreground.png": { size: 1024, scale: 0.577 },
  "notification-icon.png": { size: 96, fit: 0.75 },
  "favicon.png": { size: 48, tile: "rounded", fit: 0.75 },
  "splash-icon-3x.png": { size: 600, tile: "rounded", scale: 1 },
  // The web shell's install icons (trustme/web/build.mjs): icon.png at each size browsers and iOS ask for, and the
  // maskable ones with the mark at 0.8, inside the circle of 80% that Android and Chrome keep when they mask.
  ...Object.fromEntries(
    [48, 72, 96, 120, 128, 144, 152, 167, 180, 192, 256, 384, 512].map((size) => [`web/icon-${size}.png`, { size, tile: "square", scale: 1, opaque: true }]),
  ),
  "web/maskable-192.png": { size: 192, tile: "square", scale: 0.8, opaque: true },
  "web/maskable-512.png": { size: 512, tile: "square", scale: 0.8, opaque: true },
};

const app = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** The inside of the mark's <svg>; the frame must be Hoorse's 1024 one. */
export function markBody(svg) {
  const open = /<svg\b[^>]*>/.exec(svg);
  if (!open || !/viewBox="0 0 1024 1024"/.test(open[0])) throw new Error("channel-icons: the mark must be an <svg> with viewBox 0 0 1024 1024");
  return svg.slice(open.index + open[0].length, svg.lastIndexOf("</svg>"));
}

/** The SVG of one asset: the tile, then the mark scaled about `center` (the frame's, or its ink's) onto the frame's centre. */
export function assetSvg(asset, body, fill, scale, center = [512, 512]) {
  const tile = asset.tile ? TILES[asset.tile](fill) : "";
  const transform = `translate(512 512) scale(${scale}) translate(${-center[0]} ${-center[1]})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${asset.size}" height="${asset.size}" viewBox="0 0 1024 1024">${tile}<g transform="${transform}">${body}</g></svg>`;
}

/** Render `svg` with sips into straight RGBA rows (sips writes a top-down 32-bit BMP, B G R A in memory). */
function render(svg, work) {
  const input = join(work, "in.svg");
  const output = join(work, "out.bmp");
  writeFileSync(input, svg);
  execFileSync("sips", ["-s", "format", "bmp", input, "--out", output], { stdio: "ignore" });
  const bmp = readFileSync(output);
  const width = bmp.readInt32LE(18);
  const height = bmp.readInt32LE(22);
  const masks = [54, 58, 62, 66].map((at) => bmp.readUInt32LE(at));
  if (bmp.readUInt16LE(28) !== 32 || bmp.readUInt32LE(30) !== 3 || masks.join() !== [0xff0000, 0xff00, 0xff, 0xff000000].join()) {
    throw new Error("channel-icons: sips wrote a BMP other than 32-bit BGRA");
  }
  const rows = Math.abs(height);
  const rgba = Buffer.alloc(width * rows * 4);
  const start = bmp.readUInt32LE(10);
  for (let y = 0; y < rows; y++) {
    const from = start + (height < 0 ? y : rows - 1 - y) * width * 4;
    for (let x = 0; x < width; x++) {
      const i = from + x * 4;
      const o = (y * width + x) * 4;
      rgba[o] = bmp[i + 2];
      rgba[o + 1] = bmp[i + 1];
      rgba[o + 2] = bmp[i];
      rgba[o + 3] = bmp[i + 3];
    }
  }
  return { width, height: rows, rgba };
}

/** The bounding box of the pixels with any ink (alpha), as [minX, minY, maxX + 1, maxY + 1]. */
export function inkBox({ width, height, rgba }) {
  let box = [width, height, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] === 0) continue;
      box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)];
    }
  }
  return box;
}

/** A PNG of `image`: RGB when `opaque` (iOS's icon has no alpha channel; any transparency is an error), else RGBA. */
export function encodePng({ width, height, rgba }, opaque = false) {
  const channels = opaque ? 3 : 4;
  const raw = Buffer.alloc((width * channels + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * channels + 1);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (opaque && rgba[i + 3] !== 255) throw new Error("channel-icons: an opaque icon has a transparent pixel");
      rgba.copy(raw, row + 1 + x * channels, i, i + channels);
    }
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Write every asset of `channel` into `out` (default: assets/images/<dir>/). */
export function writeChannelIcons(channel, out) {
  const icons = CHANNEL_ICONS[channel];
  if (!icons) throw new Error(`channel-icons: no channel ${JSON.stringify(channel)} (one of ${Object.keys(CHANNEL_ICONS).join(", ")})`);
  const body = markBody(readFileSync(app(`assets/images/${icons.mark}`), "utf8"));
  out ??= app(`assets/images/${icons.dir}`);
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "channel-icons-"));
  try {
    // The ink of the mark alone in the frame, for the glyphs that fit it.
    const [x0, y0, x1, y1] = inkBox(render(assetSvg({ size: 1024 }, body, icons.fill, 1), work));
    for (const [name, asset] of Object.entries(ASSETS)) {
      const scale = asset.fit ? (asset.fit * 1024) / Math.max(x1 - x0, y1 - y0) : asset.scale;
      const center = asset.fit ? [(x0 + x1) / 2, (y0 + y1) / 2] : undefined;
      const image = render(assetSvg(asset, body, icons.fill, scale, center), work);
      if (image.width !== asset.size || image.height !== asset.size) throw new Error(`channel-icons: ${name} rendered at ${image.width}×${image.height}`);
      mkdirSync(dirname(join(out, name)), { recursive: true });
      writeFileSync(join(out, name), encodePng(image, asset.opaque));
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const out = writeChannelIcons(process.argv[2]);
    console.log(`wrote ${Object.keys(ASSETS).join(", ")} into ${out}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}