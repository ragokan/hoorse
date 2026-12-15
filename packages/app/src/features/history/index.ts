// History: every session across hosts, filtered, searched and acted on in bulk. See README.md.
import { registerScreen } from "../../app";
import { HistoryScreen } from "./ui/HistoryScreen";

export { HistoryScreen } from "./ui/HistoryScreen";
export { archivedLoadState, ensureArchived } from "./archived";
export { historyFilters, setHistoryFilters, DEFAULT_HISTORY_FILTERS } from "./logic/filters";

/** Registers the History route screen (Cmd+A "Select all in History" registers while it is shown). */
export function registerHistoryFeature(): () => void {
  return registerScreen("history", HistoryScreen);
}
