// The Google tools by name: what the plugin offers (tools.ts), an agent's settings turn on (daemon/agent-tools.ts) and
// the sandbox lets run on the host (sandbox/tools.ts).
export const GMAIL_TOOLS = [
  "gmail_search_threads",
  "gmail_read_thread",
  "gmail_list_drafts",
  "gmail_create_draft",
  "gmail_send_draft",
  "gmail_send_message",
  "gmail_list_labels",
  "gmail_create_label",
  "gmail_list_filters",
  "gmail_create_filter",
] as const;
export const CALENDAR_TOOLS = [
  "calendar_list_calendars",
  "calendar_list_events",
  "calendar_search_events",
  "calendar_create_event",
] as const;

export type GoogleToolName = (typeof GMAIL_TOOLS | typeof CALENDAR_TOOLS)[number];

/** Those that act for the person: always asked. */
export const ACTING_TOOLS: ReadonlySet<string> = new Set<GoogleToolName>([
  "gmail_send_draft",
  "gmail_send_message",
  "calendar_create_event",
]);
