// The OpenCode permission rules an agent's tool settings stand for (the same ones trustme/migrate/plan.ts writes for
// migrated agents; the last matching rule wins). The settings sheet turns Gmail, Calendar, browser and messaging on
// or off; this file rewrites just those rules and leaves every other rule of the entry alone.
export type Effect = "allow" | "deny" | "ask";
export interface Rule {
  action: string;
  resource: string;
  effect: Effect;
}
export interface Google {
  gmail: boolean;
  calendar: boolean;
  person?: string;
}
export interface Reach {
  browser: boolean;
  google: Google;
  messageAgents: string[];
}

const GMAIL_TOOLS = [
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
];
const CALENDAR_TOOLS = [
  "calendar_list_calendars",
  "calendar_list_events",
  "calendar_search_events",
  "calendar_create_event",
];
/** Google tools that act for the person: always asked. */
const ACTING = new Set(["gmail_send_draft", "gmail_send_message", "calendar_create_event"]);
const REACH_ACTIONS = new Set([...GMAIL_TOOLS, ...CALENDAR_TOOLS, "browser_act", "message_agent"]);
const PROTECTED_FILES = ["AGENTS.md", "CLAUDE.md", ".claude/**", "opencode.json*"];

function googleEffect(action: string, on: boolean): Effect {
  if (!on) return "deny";
  return ACTING.has(action) ? "ask" : "allow";
}

function reachRules(reach: Reach): Rule[] {
  const rules: Rule[] = [
    { action: "browser_act", resource: "*", effect: reach.browser ? "allow" : "deny" },
  ];
  for (const action of GMAIL_TOOLS)
    rules.push({ action, resource: "*", effect: googleEffect(action, reach.google.gmail) });
  for (const action of CALENDAR_TOOLS)
    rules.push({ action, resource: "*", effect: googleEffect(action, reach.google.calendar) });
  rules.push({
    action: "message_agent",
    resource: "*",
    effect: reach.messageAgents.length > 0 ? "allow" : "deny",
  });
  return rules;
}

/** What a new agent starts with: the household default, no Google, browser or messaging, no shell. */
export function defaultPermissions(reach: Reach): Rule[] {
  const rules: Rule[] = [
    { action: "*", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "ask" },
  ];
  for (const resource of PROTECTED_FILES)
    for (const action of ["edit", "write"]) rules.push({ action, resource, effect: "deny" });
  rules.push({ action: "shell", resource: "*", effect: "deny" });
  rules.push({ action: "webfetch", resource: "*", effect: "allow" });
  rules.push({ action: "websearch", resource: "*", effect: "allow" });
  return [...rules, ...reachRules(reach)];
}

/** The entry's rules with the reach rules replaced (appended last, so they win). */
export function withReach(rules: readonly Rule[], reach: Reach): Rule[] {
  return [...rules.filter((rule) => !REACH_ACTIONS.has(rule.action)), ...reachRules(reach)];
}
