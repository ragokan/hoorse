// Trustme's plain words for what a helper does: the timeline's steps and the question an approval asks. Pure text: chrome.ts
// hands `stepWords` and `stepsLabel` to the shared timeline while this build starts, before any UI module may load.
import type { ToolCallStatus } from "../../features/timeline/logic/stream-types";
import type { OverviewSummary } from "../../features/timeline/logic/overview-model";

/** While it runs, once it is done, and when it did not happen (default "Couldn’t finish: …"). */
type Step = readonly [doing: string, done: string, undone?: string];

const MAIL_SORTING: Step = ["Checking how the mail is sorted", "Checked how the mail is sorted"];
const SET_MAIL_SORTING: Step = ["Setting up how mail is sorted", "Set up how mail is sorted"];
const CALENDAR: Step = ["Checking the calendar", "Checked the calendar"];
const EMAIL: Step = ["Getting an email ready", "Sent an email", "The email wasn’t sent"];
const LOOK_FOR_FILES: Step = ["Looking through the files", "Looked through the files"];
const CHANGE_FILE: Step = ["Changing a file", "Changed a file"];
const MEMORY: Step = ["Making a note to remember", "Made a note to remember"];
const LOOK_BACK: Step = ["Checking what it remembers", "Checked what it remembers"];
const WEB_SEARCH: Step = ["Searching the web", "Searched the web"];
const WEB_PAGE: Step = ["Reading a web page", "Read a web page"];
const PICTURE: Step = ["Starting a picture", "Started a picture"];
const HELP: Step = ["Getting help with this", "Got help with this"];
const CARD: Step = ["Updating the Dashboard", "Updated the Dashboard"];
const THING_TO_SEE: Step = ["Making something to look at", "Made something to look at"];

const STEPS: Record<string, Step> = {
  gmail_search_threads: ["Looking through the mail", "Looked through the mail"],
  gmail_read_thread: ["Reading an email", "Read an email"],
  gmail_list_drafts: ["Looking at the drafts", "Looked at the drafts"],
  gmail_create_draft: ["Writing a draft", "Wrote a draft"],
  gmail_send_draft: EMAIL,
  gmail_send_message: EMAIL,
  gmail_list_labels: MAIL_SORTING,
  gmail_list_filters: MAIL_SORTING,
  gmail_create_label: SET_MAIL_SORTING,
  gmail_create_filter: SET_MAIL_SORTING,
  calendar_list_calendars: CALENDAR,
  calendar_list_events: CALENDAR,
  calendar_search_events: CALENDAR,
  calendar_create_event: ["Getting an event ready", "Added an event to the calendar", "The event wasn’t added"],
  read: ["Reading a file", "Read a file"],
  write: ["Writing a file", "Wrote a file"],
  edit: CHANGE_FILE,
  patch: CHANGE_FILE,
  glob: LOOK_FOR_FILES,
  grep: LOOK_FOR_FILES,
  files_list: LOOK_FOR_FILES,
  files_move: ["Moving a file", "Moved a file"],
  files_delete: ["Deleting a file", "Deleted a file"],
  shell: ["Running a command", "Ran a command"],
  websearch: WEB_SEARCH,
  web_websearch: WEB_SEARCH,
  webfetch: WEB_PAGE,
  web_webfetch: WEB_PAGE,
  browser_act: ["Using the browser", "Used the browser"],
  question: ["Asking you something", "Asked you something"],
  todowrite: ["Planning the steps", "Planned the steps"],
  generate_image: PICTURE,
  edit_image: PICTURE,
  show_image: ["Showing a picture", "Showed a picture"],
  show_widget: THING_TO_SEE,
  edit_widget: THING_TO_SEE,
  render_spec: THING_TO_SEE,
  dashboard_card_set: CARD,
  dashboard_card_remove: CARD,
  memory_add: MEMORY,
  memory_update: MEMORY,
  memory_remove: ["Forgetting something", "Forgot something"],
  memory_read: LOOK_BACK,
  memory_search: LOOK_BACK,
  message_agent: ["Writing to another helper", "Wrote to another helper"],
  subagent: HELP,
  task: HELP,
};
const OTHER: Step = ["Working on it", "Did a step"];

/** A step as a sentence, or undefined for a thought, which keeps its own heading. */
export function stepWords(name: string, status: ToolCallStatus): string | undefined {
  const key = name.trim().toLowerCase();
  if (key === "thinking") return undefined;
  const [doing, done, undone] = STEPS[key] ?? OTHER;
  if (status === "completed") return done;
  if (status === "failed" || status === "canceled") return undone ?? "Couldn’t finish: " + doing.charAt(0).toLowerCase() + doing.slice(1);
  return doing;
}

const count = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);

/** "A", "A and B", "A, B and C". */
export function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);
}

/** The folded steps' line: "Read 2 files and took 3 more steps". */
export function stepsLabel(summary: OverviewSummary): string {
  const parts = [
    summary.agentRequestCount && count(summary.agentRequestCount, "helper needs you", "helpers need you"),
    summary.agentErrorCount && count(summary.agentErrorCount, "helper had a problem", "helpers had a problem"),
    summary.editedFileCount && "changed " + count(summary.editedFileCount, "file"),
    summary.readFileCount && "read " + count(summary.readFileCount, "file"),
    summary.searchCount && "searched " + count(summary.searchCount, "time"),
    summary.agentMessageCount && "heard from " + count(summary.agentMessageCount, "helper"),
  ].filter((part): part is string => !!part);
  const actions = Object.values(summary.hoorseActions).reduce((sum, value) => sum + value, 0);
  const steps = summary.commandCount + summary.otherToolCount + actions;
  if (steps > 0) parts.push("took " + (parts.length ? steps + " more " + (steps === 1 ? "step" : "steps") : count(steps, "step")));
  if (parts.length === 0) return "Thought about it";
  const text = listed(parts);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What an approval of one of OpenCode's own tools asks, for the household. */
const ASKS: Record<string, string> = {
  shell: "Run a command on the computer?",
  read: "Read a file?",
  write: "Write a file?",
  edit: "Change a file?",
  patch: "Change a file?",
  external_directory: "Use a folder that isn’t its own?",
  webfetch: "Open a web page?",
  websearch: "Search the web?",
  browser_act: "Do this in the browser?",
};

/** The question for a request no design was made for: OpenCode's own tools by what they do, any other by the name it has. */
export function askWords(action: string): string {
  return ASKS[action] ?? "Do “" + action.split(/[.\s_-]+/).filter(Boolean).join(" ").toLowerCase() + "”?";
}