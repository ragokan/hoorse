// A session's actions (session/actions.ts openSessionActions): one runs at a time per session; its
// label is the pending state ("Archiving…" disables the session's other actions) and a
// failure is the session's action error, which the session screen shows by its composer until the
// next send clears it. While no mounted component shows a session's errors
// (`useSessionActionErrors`), a failure shows as a toast instead, so an error is
// never silent.
import { cleanup, signal, untracked } from "nsh";
import { toast } from "./ui";

export interface SessionRef {
  hostId: string;
  sessionId: string;
}

export interface SessionActionState {
  /** The running action's label ("Archiving"), or null. */
  pending: string | null;
  /** The last failure, until cleared or the next action succeeds. */
  error?: unknown;
  /** The failed action's label. */
  errorLabel?: string;
}

const IDLE: SessionActionState = { pending: null };
const states = signal<ReadonlyMap<string, SessionActionState>>(new Map());
const surfaces = new Map<string, number>();

function keyOf(session: SessionRef): string {
  return `${session.hostId}\u0000${session.sessionId}`;
}

function publish(session: SessionRef, next: SessionActionState): void {
  const map = new Map(untracked(states));
  if (next.pending === null && next.error === undefined) map.delete(keyOf(session));
  else map.set(keyOf(session), next);
  states.set(map);
}

/** A session's action state (reactive). */
export function sessionActionState(session: SessionRef): SessionActionState {
  return states().get(keyOf(session)) ?? IDLE;
}

/** An error as one line for the user: its message, else "Something went wrong". */
export function actionErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Something went wrong";
}

function report(session: SessionRef, label: string | undefined, error: unknown): void {
  if ((surfaces.get(keyOf(session)) ?? 0) > 0) return;
  const message = actionErrorMessage(error);
  toast.error(label ? `${label} failed: ${message}` : message);
}

/**
 * Runs `action` as `label` ("Archiving", "Renaming") for `session`, unless another of its
 * actions is running (then `{ ok: false }` at once). A failure becomes the session's action error.
 */
export async function runSessionAction<T>(
  session: SessionRef,
  label: string,
  action: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  if (untracked(() => sessionActionState(session)).pending !== null) return { ok: false };
  publish(session, { pending: label });
  try {
    const value = await action();
    publish(session, IDLE);
    return { ok: true, value };
  } catch (error) {
    publish(session, { pending: null, error, errorLabel: label });
    report(session, label, error);
    return { ok: false };
  }
}

/** Sets the session's action error without an action (a failed send); ignored while one runs. */
export function failSessionAction(session: SessionRef, error: unknown, label?: string): void {
  if (untracked(() => sessionActionState(session)).pending !== null) return;
  publish(session, { pending: null, error, ...(label ? { errorLabel: label } : {}) });
  report(session, label, error);
}

/** Clears the session's action error (the next send, a dismiss). */
export function clearSessionActionError(session: SessionRef): void {
  const current = untracked(() => sessionActionState(session));
  if (current.error !== undefined) publish(session, { pending: current.pending });
}

/**
 * Declares, while the calling component is mounted, that it shows `session`'s action errors (the
 * session screen's composer), so they no longer toast. Call it while rendering.
 */
export function useSessionActionErrors(session: SessionRef): void {
  const key = keyOf(session);
  surfaces.set(key, (surfaces.get(key) ?? 0) + 1);
  cleanup(() => {
    const left = (surfaces.get(key) ?? 1) - 1;
    if (left > 0) surfaces.set(key, left);
    else surfaces.delete(key);
  });
}