import type { Plugin } from "@opencode/plugin/tui";

type Context = Plugin.Context;

/** The part of the TUI context the alerts read; tests pass a fake. */
export interface AttentionContext {
  readonly data: {
    readonly on: Context["data"]["on"];
    readonly session: Pick<Context["data"]["session"], "get" | "root" | "family" | "status">;
  };
  readonly ui: {
    readonly router: Pick<Context["ui"]["router"], "current">;
    readonly tabs: Pick<Context["ui"]["tabs"], "enabled" | "list">;
    readonly toast: Pick<Context["ui"]["toast"], "show">;
  };
  readonly attention: Pick<Context["attention"], "notify">;
}

type Sound = "done" | "subagent_done" | "question" | "permission" | "error";

/** OpenCode stays quiet for these failures; its own limit UI covers them. */
const QUIET_ERRORS: ReadonlySet<string> = new Set([
  "provider.free-limit",
  "provider.go-limit",
  "provider.go-access",
]);

/** Sessions this terminal shows: the routed session, a plugin page's session (/diff) and open tabs. */
function openSessionIDs(context: AttentionContext): string[] {
  const ids: string[] = [];
  const route = context.ui.router.current();
  if (route.type === "session") ids.push(route.sessionID);
  if (route.type === "plugin" && typeof route.data?.sessionID === "string")
    ids.push(route.data.sessionID);
  if (context.ui.tabs.enabled()) for (const tab of context.ui.tabs.list()) ids.push(tab.sessionID);
  return ids;
}

/** True when the session, or another session in its family, is open in this terminal. */
export function isOpenHere(context: AttentionContext, sessionID: string): boolean {
  const root = context.data.session.root(sessionID);
  return openSessionIDs(context).some(
    (id) => id === sessionID || context.data.session.root(id) === root,
  );
}

function alert(
  context: AttentionContext,
  sessionID: string,
  message: string,
  sound: Sound,
  title?: string,
) {
  if (!isOpenHere(context, sessionID)) return;
  const session = context.data.session.get(sessionID);
  void context.attention.notify({
    title: title ?? session?.title,
    message,
    notification: session?.parentID === undefined ? { when: "blurred" } : false,
    sound: { name: sound, when: "always" },
  });
}

function hasRunningChild(context: AttentionContext, sessionID: string): boolean {
  return context.data.session
    .family(sessionID)
    .some(
      (id) =>
        id !== sessionID &&
        context.data.session.get(id)?.parentID === sessionID &&
        context.data.session.status(id) === "running",
    );
}

/**
 * OpenCode's `opencode.notifications` (unchanged from 2.5.0 through 2.6.0), limited to sessions open in
 * this terminal. The same events, sounds, notifications and deduplication; the failure toast still
 * shows for every session, as OpenCode's does.
 */
export function alertOpenSessions(context: AttentionContext): () => void {
  const failed = new Set<string>();
  const finished = new Set<string>();
  const forms = new Set<string>();
  const permissions = new Set<string>();

  const finish = (sessionID: string) => {
    if (finished.has(sessionID)) return;
    finished.add(sessionID);
    if (failed.delete(sessionID)) return;
    const child = context.data.session.get(sessionID)?.parentID !== undefined;
    alert(context, sessionID, "Session done", child ? "subagent_done" : "done");
  };

  const unsubscribe = [
    context.data.on("form.created", ({ data: { form } }) => {
      if (forms.has(form.id)) return;
      forms.add(form.id);
      alert(context, form.sessionID, "Input needs response", "question", form.title);
    }),
    context.data.on("form.replied", (event) => forms.delete(event.data.id)),
    context.data.on("form.cancelled", (event) => forms.delete(event.data.id)),
    context.data.on("permission.asked", (event) => {
      if (permissions.has(event.data.id)) return;
      permissions.add(event.data.id);
      alert(context, event.data.sessionID, "Permission needs you", "permission");
    }),
    context.data.on("permission.replied", (event) => permissions.delete(event.data.requestID)),
    context.data.on("session.execution.started", (event) => {
      failed.delete(event.data.sessionID);
      finished.delete(event.data.sessionID);
    }),
    context.data.on("session.execution.succeeded", (event) => {
      const id = event.data.sessionID;
      if (!context.data.session.get(id)?.parentID && hasRunningChild(context, id)) return;
      finish(id);
    }),
    context.data.on("session.execution.interrupted", (event) => finish(event.data.sessionID)),
    context.data.on("session.execution.failed", (event) => {
      const id = event.data.sessionID;
      if (finished.has(id)) return;
      if (failed.has(id)) return finish(id);
      failed.add(id);
      const { message, type } = event.data.error;
      if (!QUIET_ERRORS.has(type)) {
        alert(context, id, message, "error");
        context.ui.toast.show({
          sessionID: id,
          title: "Session failed",
          message,
          variant: "error",
        });
      }
      finish(id);
    }),
  ];
  return () => unsubscribe.toReversed().forEach((stop) => stop());
}
