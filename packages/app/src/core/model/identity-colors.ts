// The one identity palette's names, ordered by hue and tone for the picker grids. The ten original names keep their exact
// colours (src/ui/tokens.ts); hosts and projects share this list and its stored values.
export const IDENTITY_COLOR_NAMES = [
  "indigo",
  "periwinkle",
  "violet",
  "mauve",
  "rose",
  "pink",
  "blush",
  "red",
  "coral",
  "orange",
  "stone",
  "amber",
  "gold",
  "lime",
  "forest",
  "mint",
  "emerald",
  "aqua",
  "teal",
  "lagoon",
  "cyan",
  "sky",
  "azure",
  "blue",
] as const;

/** The original ten colours: unpicked Default colours hash over this list only (added colours are picked). */
export const DEFAULT_IDENTITY_COLOR_NAMES = [
  "violet",
  "sky",
  "emerald",
  "orange",
  "pink",
  "indigo",
  "teal",
  "red",
  "amber",
  "blue",
] as const;

export type IdentityColorName = (typeof IDENTITY_COLOR_NAMES)[number];
export type DefaultIdentityColorName = (typeof DEFAULT_IDENTITY_COLOR_NAMES)[number];
