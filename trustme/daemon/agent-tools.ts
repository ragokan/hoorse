// The OpenCode permission rules an agent's tool settings stand for (the same ones trustme/migrate/plan.ts writes for
// migrated agents; the last matching rule wins). The settings sheet turns Gmail, Calendar, the browser, web search,
// image generation and messaging on or off; this file rewrites just those rules and leaves every other rule of the
// entry alone.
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
  /** Searching the web and reading a page (`websearch`, `webfetch`). */
  web: boolean;
  /** Making pictures (`generate_image`). */
  images: boolean;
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
const WEB_TOOLS = ["websearch", "webfetch"];
const IMAGE_TOOLS = ["generate_image"];
const REACH_ACTIONS = new Set([
  ...GMAIL_TOOLS,
  ...CALENDAR_TOOLS,
  ...WEB_TOOLS,
  ...IMAGE_TOOLS,
  "browser_act",
  "message_agent",
]);
const PROTECTED_FILES = ["AGENTS.md", "CLAUDE.md", ".claude/**", "opencode.json*"];

function googleEffect(action: string, on: boolean): Effect {
  if (!on) return "deny";
  return ACTING.has(action) ? "ask" : "allow";
}

function reachRules(reach: Reach): Rule[] {
  const rules: Rule[] = [
    { action: "browser_act", resource: "*", effect: reach.browser ? "allow" : "deny" },
  ];
  for (const action of WEB_TOOLS)
    rules.push({ action, resource: "*", effect: reach.web ? "allow" : "deny" });
  for (const action of IMAGE_TOOLS)
    rules.push({ action, resource: "*", effect: reach.images ? "allow" : "deny" });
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

/** Whether a tool is on in these rules: the last rule that names it, else the `*` rule, is not a deny. */
function toolOn(rules: readonly Rule[], action: string): boolean {
  const named = rules.findLast((rule) => rule.action === action && rule.resource === "*");
  return (
    (named ?? rules.findLast((rule) => rule.action === "*" && rule.resource === "*"))?.effect !==
    "deny"
  );
}

/** What an entry's rules say of web search and image generation (they are the source of truth, not a copy of them). */
export function webAndImages(rules: readonly Rule[]): { web: boolean; images: boolean } {
  return { web: toolOn(rules, "websearch"), images: toolOn(rules, "generate_image") };
}

/**
 * What a new agent starts with: the household default (web and images on), no Google, browser or messaging, no shell.
 * The shell rule stays stored so a build without agent computers never runs an agent's command on the host; the
 * plugin's sandbox lifts it and gates the shell itself (opencode-plugin/src/sandbox).
 */
export function defaultPermissions(reach: Reach): Rule[] {
  const rules: Rule[] = [
    { action: "*", resource: "*", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "ask" },
  ];
  for (const resource of PROTECTED_FILES)
    for (const action of ["edit", "write"]) rules.push({ action, resource, effect: "deny" });
  rules.push({ action: "shell", resource: "*", effect: "deny" });
  return [...rules, ...reachRules(reach)];
}

/** The entry's rules with the reach rules replaced (appended last, so they win). */
export function withReach(rules: readonly Rule[], reach: Reach): Rule[] {
  return [...rules.filter((rule) => !REACH_ACTIONS.has(rule.action)), ...reachRules(reach)];
}
