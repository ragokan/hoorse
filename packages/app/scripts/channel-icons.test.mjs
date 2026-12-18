// The channel icons (scripts/channel-icons.mjs) as committed: their sizes and alpha, and, where sips is (macOS), that
// they are what the script makes from the mark.
//   node --test scripts/channel-icons.test.mjs        (run from packages/app, through rb.sh)
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { ASSETS, CHANNEL_ICONS, writeChannelIcons } from "./channel-icons.mjs";

/** A PNG the script wrote (8-bit RGB or RGBA, every row filter 0): its size, channels and rows. */
function readPng(path) {
  const png = readFileSync(path);
  assert.equal(png.toString("latin1", 1, 4), "PNG", path);
  let at = 8;
  let header;
  const data = [];
  while (at < png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], colorType: body[9] };
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  const channels = header.colorType === 6 ? 4 : 3;
  return { ...header, channels, raw: inflateSync(Buffer.concat(data)) };
}

const dirOf = (channel) => new URL(`../assets/images/${CHANNEL_ICONS[channel].dir}/`, import.meta.url).pathname;

test("each channel's PNGs have their sizes, opaque only for iOS's icon and the web's install icons", () => {
  for (const channel of Object.keys(CHANNEL_ICONS)) {
    for (const [name, asset] of Object.entries(ASSETS)) {
      const png = readPng(join(dirOf(channel), name));
      assert.deepEqual([name, png.width, png.height, png.depth], [name, asset.size, asset.size, 8]);
      // iOS refuses an icon with an alpha channel, and the web's are full tiles; everything else is drawn on its own
      // background.
      assert.equal(png.colorType, asset.opaque ? 2 : 6, name);
    }
  }
});

test("the committed PNGs are what the script makes from the mark", { skip: process.platform !== "darwin" && "sips is macOS's" }, () => {
  for (const channel of Object.keys(CHANNEL_ICONS)) {
    const out = mkdtempSync(join(tmpdir(), "channel-icons-"));
    try {
      writeChannelIcons(channel, out);
      for (const name of Object.keys(ASSETS)) {
        const committed = readPng(join(dirOf(channel), name));
        const made = readPng(join(out, name));
        assert.equal(made.raw.length, committed.raw.length, name);
        // macOS releases may anti-alias an edge pixel a step differently; a changed mark or frame moves far more.
        let worst = 0;
        for (let i = 0; i < made.raw.length; i++) worst = Math.max(worst, Math.abs(made.raw[i] - committed.raw[i]));
        assert.ok(worst <= 16, `${channel} ${name}: a pixel differs by ${worst}; run node scripts/channel-icons.mjs ${channel}`);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
});