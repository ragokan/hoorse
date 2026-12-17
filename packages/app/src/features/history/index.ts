// History: every session across hosts, filtered, searched and acted on in bulk. See README.md.
import { registerScreen } from "../../app";
import { HistoryScreen } from "./ui/HistoryScreen";

/** Registers the History route screen (Cmd+A "Select all in History" registers while it is shown). */
export function registerHistoryFeature(): () => void {
  return registerScreen("history", HistoryScreen);
}
