// Colour maths of the theme builder (`flattenColorOver`, `contrastRatio`, `oklabLightness`, `translucentStep`,
// `opaqueStep`, `hexColorWithAlpha`, `parseHexColor`). The file icons' colours are toned in their SVGs, not here.
interface Oklab {
  L: number;
  a: number;
  b: number;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearRgbToOklab(r: number, g: number, b: number): Oklab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Parses `#rgb` and `#rrggbb` into 0–1 sRGB channels. Anything else is not a colour we own. */
export function parseHexColor(hex: string): [number, number, number] | null {
  const body = hex.startsWith("#") ? hex.slice(1) : hex;
  if (!/^[0-9a-fA-F]+$/.test(body)) return null;

  let expanded: string;
  if (body.length === 3) {
    expanded = `${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`;
  } else if (body.length === 6) {
    expanded = body;
  } else {
    return null;
  }

  return [
    Number.parseInt(expanded.slice(0, 2), 16) / 255,
    Number.parseInt(expanded.slice(2, 4), 16) / 255,
    Number.parseInt(expanded.slice(4, 6), 16) / 255,
  ];
}

/** Adds alpha to a theme-owned hex color in a format accepted by Canvas and Skia. */
export function hexColorWithAlpha(hex: string, alpha: number): string {
  const rgb = parseHexColor(hex);
  if (!rgb) throw new TypeError(`Expected a hex color, received ${hex}`);
  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    throw new RangeError(`Color alpha must be between 0 and 1, received ${alpha}`);
  }
  const [r, g, b] = rgb.map((channel) => Math.round(channel * 255));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Parses `#rgb`, `#rrggbb`, `#rrggbbaa` and `rgb()`/`rgba()` into 0–1 sRGB channels and an alpha.
 */
function parseColorWithAlpha(color: string): { rgb: [number, number, number]; alpha: number } {
  const rgba = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/.exec(color);
  if (rgba) {
    return {
      rgb: [Number(rgba[1]) / 255, Number(rgba[2]) / 255, Number(rgba[3]) / 255],
      alpha: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  const body = color.startsWith("#") ? color.slice(1) : color;
  if (body.length === 8 && /^[0-9a-fA-F]+$/.test(body)) {
    const rgb = parseHexColor(body.slice(0, 6));
    if (rgb) return { rgb, alpha: Number.parseInt(body.slice(6), 16) / 255 };
  }
  const rgb = parseHexColor(color);
  if (!rgb) throw new TypeError(`Expected a hex or rgba() color, received ${color}`);
  return { rgb, alpha: 1 };
}

/** An opaque hex colour for `color` painted over the hex `surface`, as the renderers blend it. */
export function flattenColorOver(surface: string, color: string): string {
  const { rgb, alpha } = parseColorWithAlpha(color);
  return blendHexColors(surface, `#${rgb.map(toHexChannel).join("")}`, alpha);
}

/** OKLab lightness of a hex colour, 0 for black and 1 for white. */
export function oklabLightness(hex: string): number {
  const rgb = parseHexColor(hex);
  if (!rgb) throw new TypeError(`Expected a hex color, received ${hex}`);
  const [r, g, b] = rgb.map(srgbToLinear);
  return linearRgbToOklab(r, g, b).L;
}

function oklabOf(hex: string): Oklab {
  const rgb = parseHexColor(hex);
  if (!rgb) throw new TypeError(`Expected a hex color, received ${hex}`);
  const [r, g, b] = rgb.map(srgbToLinear);
  return linearRgbToOklab(r, g, b);
}

/** OKLab ΔE (Euclidean) between two hex colours: 0 identical, ~0.02 a barely visible step, 0.08 a clear one. */
export function oklabDistance(first: string, second: string): number {
  const a = oklabOf(first);
  const b = oklabOf(second);
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

/** WCAG contrast ratio between two hex colours, from 1 (identical) to 21. */
export function contrastRatio(first: string, second: string): number {
  const luminance = (hex: string) => {
    const rgb = parseHexColor(hex);
    if (!rgb) throw new TypeError(`Expected a hex color, received ${hex}`);
    const [r, g, b] = rgb.map(srgbToLinear);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** `ink` painted over `surface` at `alpha`, as the browser and native renderers blend it (in sRGB). */
function blendHexColors(surface: string, ink: string, alpha: number): string {
  const under = parseHexColor(surface);
  const over = parseHexColor(ink);
  if (!under || !over) throw new TypeError(`Expected hex colors, received ${surface} and ${ink}`);
  const blended = under.map((channel, index) => channel + (over[index] - channel) * alpha);
  return `#${blended.map(toHexChannel).join("")}`;
}

/**
 * `ink` made translucent enough to sit at `ratio` WCAG contrast from `surface` once painted on it.
 * The result follows whatever it is painted over, so it keeps its weight on neighbouring surfaces
 * and row fills too.
 */
export function translucentStep(surface: string, ink: string, ratio: number): string {
  let low = 0;
  let high = 1;
  for (let step = 0; step < 10; step += 1) {
    const middle = (low + high) / 2;
    if (contrastRatio(surface, blendHexColors(surface, ink, middle)) < ratio) low = middle;
    else high = middle;
  }
  return hexColorWithAlpha(ink, Number(high.toFixed(3)));
}

/**
 * `color` mixed toward `toward` just enough to sit at `ratio` WCAG contrast on `surface`, opaque; `color` itself
 * when it already does. The theme builder lifts a palette's dim text tone to AA with it.
 */
export function opaqueStep(surface: string, color: string, toward: string, ratio: number): string {
  if (contrastRatio(surface, color) >= ratio) return color;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 12; step += 1) {
    const middle = (low + high) / 2;
    if (contrastRatio(surface, blendHexColors(color, toward, middle)) < ratio) low = middle;
    else high = middle;
  }
  return blendHexColors(color, toward, high);
}

function toHexChannel(channel: number): string {
  const clamped = Math.min(255, Math.max(0, Math.round(channel * 255)));
  return clamped.toString(16).padStart(2, "0");
}
