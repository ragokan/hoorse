// A session's task list for the places that draw it: the composer's Tasks pill and the Tasks section of the Work card, in
// a wide window's column and in the phone's sheet. The full-history read (`sessionTodos`) once it lands, the loaded transcript until
// then, and the read's error. The list is read where it is drawn: `enabled` turns a source off (no read held, no scan
// of the transcript) while the other place has the tasks, so the pill and the card never both work.
import { computed, effect } from "nsh";
import { actionErrorMessage, appDataActive } from "../../../app";
import { composerTracks, type HostStore, type SessionTimeline, type TodoEntry } from "../../../core";

export interface SessionTasks {
  tasks: () => readonly TodoEntry[] | undefined;
  error: () => string | undefined;
  /** There is a list or an error to show. */
  visible: () => boolean;
  /** Reads the list again (the error's Retry). */
  retry: () => void;
}

export function createSessionTasks(input: {
  host: () => HostStore | undefined;
  sessionId: () => string;
  timeline: () => SessionTimeline | undefined;
  /** Default: always. */
  enabled?: () => boolean;
}): SessionTasks {
  const on = () => input.enabled?.() ?? true;
  const todos = computed(() => (on() ? input.host()?.sessionTodos(input.sessionId()) : undefined));
  // The source starts the full-history scan after first paint, seeding it from the stream.
  effect(() => {
    const history = todos();
    if (!history || !appDataActive()) return;
    let release: (() => void) | undefined;
    const timer = setTimeout(() => { release = history.retain(); }, 1500);
    return () => {
      clearTimeout(timer);
      release?.();
    };
  });
  const state = () => todos()?.state();
  const tasks = computed(() => {
    if (!on()) return undefined;
    const loaded = state()?.data;
    if (loaded) return loaded;
    const stream = input.timeline()?.stream();
    return stream ? composerTracks([...stream.items, ...stream.head]).tasks : undefined;
  });
  const error = () => {
    const current = state();
    return current?.phase === "error" ? actionErrorMessage(current.error) : undefined;
  };
  return {
    tasks: () => tasks(),
    error,
    visible: () => !!tasks()?.length || !!error(),
    retry: () => void todos()?.refresh(),
  };
}
