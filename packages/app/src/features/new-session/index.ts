// The New session feature (features.md §7). See README.md.
import { registerScreen } from "../../app";
import type { Core } from "../../core";
import { registerAddToChat } from "../composer/add-to-chat";
import { NewSessionScreen } from "./NewSessionScreen";
import { loadNewSessionPreferences } from "./preferences";

export { NewSessionScreen } from "./NewSessionScreen";

/**
 * Everything package #3 (composer and new session) contributes to the shell: the New session screen
 * for `{ kind: "new", hostId }` and Add to chat (`composer.add-file`) for every session's draft.
 * Returns the remover.
 */
export function registerNewSessionFeature(core: Core): () => void {
  // The last Agent/model per host, which a launcher opens on (preferences.ts).
  void loadNewSessionPreferences().catch(() => {});
  const disposers = [registerScreen("new", NewSessionScreen), registerAddToChat(core)];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
