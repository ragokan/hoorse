// OpenCode desktop's tool-result tiles: 88 px tall at 3:2, cropped to fill and 8 px apart
// (anomalyco/opencode, packages/session-ui/src/components/message-part.css, f91949da).
export type ThumbnailSize = { width: number; height: number };
export const TOOL_IMAGE_TILE: ThumbnailSize = { width: 132, height: 88 };
export const TOOL_IMAGE_GAP = 8;
// Compact layouts fill the column instead: as many 3:2 tiles per row as fit at this width or more.
const TOOL_IMAGE_COMPACT_MIN_WIDTH = 96;

/** The compact layout's tile (a phone, an iPad in Split View); wide layouts use `TOOL_IMAGE_TILE`. */
export function compactToolImageTile(columnWidth: number): ThumbnailSize {
  const columns = Math.max(
    1,
    Math.floor((columnWidth + TOOL_IMAGE_GAP) / (TOOL_IMAGE_COMPACT_MIN_WIDTH + TOOL_IMAGE_GAP)),
  );
  // Whole pixels, so rounding in the row can never push its last tile onto the next one.
  const width = Math.floor((columnWidth - TOOL_IMAGE_GAP * (columns - 1)) / columns);
  return { width, height: (width * TOOL_IMAGE_TILE.height) / TOOL_IMAGE_TILE.width };
}
