// The web shell keeps the browser's bars (theme-color) on the app's surface: a fake page records what is set.
import { expect, test } from "nsh/test";
import { buildInkColors } from "../../../ui/tokens";
import { trustme } from "../../index";
import { paintBars, type BarsPage } from "../page-color";

function fakePage(tags: string[]): { page: BarsPage; set: Record<string, string> } {
  const set: Record<string, string> = {};
  const page: BarsPage = {
    querySelector(selector) {
      const name = /meta\[name="([^"]+)"\]/.exec(selector)?.[1];
      return name && tags.includes(name) ? { setAttribute: (attribute, value) => void (attribute === "content" && (set[name] = value)) } : null;
    },
  };
  return { page, set };
}

test("the bars take the app's surface and scheme", () => {
  const { page, set } = fakePage(["theme-color", "color-scheme"]);
  paintBars(page, "#fbfaf8", "light");
  expect(set).toEqual({ "theme-color": "#fbfaf8", "color-scheme": "light" });
  paintBars(page, "#1b1c1e", "dark");
  expect(set).toEqual({ "theme-color": "#1b1c1e", "color-scheme": "dark" });
});

test("a page without the tags, or no page, is left alone", () => {
  const { page, set } = fakePage([]);
  paintBars(page, "#fbfaf8", "light");
  paintBars(null, "#fbfaf8", "light");
  expect(set).toEqual({});
});

test("the surfaces are the colours the page carries before the app paints (index.html, static/trustme-theme.js)", () => {
  expect(buildInkColors(trustme!.ink).surface0).toBe("#151618");
  expect(buildInkColors(trustme!.lightInk).surface0).toBe("#fbfaf8");
});
