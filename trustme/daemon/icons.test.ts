import { expect, test } from "bun:test";
import { hasLucideIcon, LUCIDE_ICON_NAMES, lucideIconSvg, renderLucideIconPng } from "./icons";

test("the icon names are known, and each icon draws a white glyph at the requested size", () => {
  expect(hasLucideIcon("heart-pulse")).toBe(true);
  expect(hasLucideIcon("not-an-icon")).toBe(false);
  for (const name of LUCIDE_ICON_NAMES) {
    expect(lucideIconSvg(name, "#112233", 256)).toContain('stroke="#ffffff"');
    expect(lucideIconSvg(name, "#112233", 256)).toContain('width="256"');
  }
});

test("the icon renderer makes a deterministic 256x256 PNG on macOS", () => {
  if (process.platform !== "darwin") return;
  const first = renderLucideIconPng("heart-pulse", "#38bdf8");
  const second = renderLucideIconPng("heart-pulse", "#38bdf8");
  expect(first.equals(second)).toBe(true);
  expect(first.length).toBeLessThan(512 * 1024);
  // The header the app knows a drawn tile by (DRAWN_TILE): 256×256, 8-bit RGBA.
  expect(first.toString("base64")).toStartWith("iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAY");
  expect(lucideIconSvg("heart-pulse", "#38bdf8")).toContain('fill="#38bdf8"');
});
