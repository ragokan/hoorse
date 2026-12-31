// The colours an agent's face can have. The daemon still draws a glyph on the colour as the agent's project icon
// (trustme/daemon/icons.ts), for the places that read OpenCode's projects; the app shows the face instead.
/** #rrggbb: the daemon draws them into that icon. */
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
