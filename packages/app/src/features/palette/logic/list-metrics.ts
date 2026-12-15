// SPACING[n] is n × 4 pt.

/**
 * Every vertical size in the Command Center list, in one place. Rows render at exactly the height
 * computed here and center their content.
 */
export const COMMAND_CENTER_LINE_HEIGHT = {
  /** A row with no subtitle. Also the icon slot, so the icon centers on the title. */
  singleLine: 20,
  title: 18,
  subtitle: 16,
  sectionLabel: 16,
} as const;

/** Space around a section's label and around the rule between sections (SPACING[2]). */
export const COMMAND_CENTER_SECTION_GAP = 8;

interface CommandCenterListMetrics {
  singleLineRow: number;
  twoLineRow: number;
  /** A section label and the gaps around it. */
  sectionTitle: number;
}

function listMetrics(rowInset: number): CommandCenterListMetrics {
  const line = COMMAND_CENTER_LINE_HEIGHT;
  return {
    singleLineRow: rowInset + line.singleLine + rowInset,
    twoLineRow: rowInset + line.title + line.subtitle + rowInset,
    sectionTitle: COMMAND_CENTER_SECTION_GAP + line.sectionLabel + COMMAND_CENTER_SECTION_GAP,
  };
}

/**
 * Desktop is dense for a pointer: a 6 pt inset (SPACING[1.5]). Compact keeps single-line rows at the 44 pt touch
 * height (SPACING[3]: 12 + 20 + 12).
 */
export const COMMAND_CENTER_LIST_METRICS = {
  desktop: listMetrics(6),
  compact: listMetrics(12),
} as const satisfies Record<string, CommandCenterListMetrics>;
