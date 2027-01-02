import type { QuestionIdentity } from "./attention-wire.js";
import { locked } from "./../runtime/locks.js";
import type { OwnServiceClient } from "./../runtime/own-service.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { hostID, unarchiveAutomaticChild } from "./state.js";
import { descendant, observedSubtree } from "./ancestry.js";
import { validID } from "./attention-wire.js";
import { prepareQuestionAnswer } from "./forms.js";
import { isNativeError } from "./native-errors.js";
import { withAdmissions } from "./admission.js";
/** An owner precondition names one session instead of searching, without bypassing the descendant check. */
export function expectedQuestion(input: Record<string, unknown>) {
  if (input.requestSessionID === undefined) return undefined;
  if (!validID(input.requestSessionID))
    throw new ToolError({ message: "Invalid requestSessionID" });
  return input.requestSessionID;
}

function notFound() {
  return new ToolError({ message: "Question not found in delegated subtree" });
}

/**
 * The owner's native form is the proof: the owner the caller names, else the root if it lists the
 * form, else the one unarchived descendant that does. The subtree bound counts unfinished sessions
 * only, so a form in a tree with more history than that still resolves.
 */
async function resolveQuestionRoute(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  formID: string,
  signal: AbortSignal,
  expected?: string,
): Promise<QuestionIdentity> {
  const localID = await hostID(ctx);
  const route = (requestSessionID: string): QuestionIdentity => ({
    formID,
    requestHostID: localID,
    requestSessionID,
  });
  if (expected !== undefined) {
    try {
      if (
        expected !== rootID &&
        (await descendant(ctx, rootID, expected)).time.archived !== undefined
      )
        throw notFound();
      await client.session.form.get({ sessionID: expected, formID }, { signal });
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof ToolError ||
        isNativeError(error, "FormNotFoundError", "SessionNotFoundError")
      )
        throw notFound();
      throw error;
    }
    return route(expected);
  }
  const lists = async (sessionID: string) =>
    (await client.session.form.list({ sessionID }, { signal })).some((form) => form.id === formID);
  if (await lists(rootID)) return route(rootID);
  const owners: string[] = [];
  for (const session of await observedSubtree(client, rootID, signal, 256))
    if (session.time.archived === undefined && (await lists(session.id))) owners.push(session.id);
  if (owners.length > 1) throw new ToolError({ message: "Question route is ambiguous" });
  if (owners.length === 0) throw notFound();
  return route(owners[0]);
}

/** The owning host and session with the owner's complete native form. */
export interface FormLookup {
  hostID: string;
  sessionID: string;
  form: object;
}

/**
 * Read-only: reuses the send lookup and returns the owner's native form untruncated. A human-only
 * form is readable here; answering it stays refused.
 */
export async function lookupForm(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  formID: string,
  signal: AbortSignal,
  expected?: string,
): Promise<FormLookup> {
  const route = await resolveQuestionRoute(ctx, client, rootID, formID, signal, expected);
  const sessionID = route.requestSessionID;
  const form = await client.session.form.get({ sessionID, formID }, { signal });
  return { hostID: route.requestHostID, sessionID, form };
}
/**
 * `onAnswered` is the caller's own cleanup queue write. It runs inside the answering lock, as soon as
 * native has the answer, so it must only write durable state: no locks, no waiting.
 */
export async function routeQuestionAnswer(
  ctx: Context,
  client: OwnServiceClient,
  callerID: string,
  rootID: string,
  formID: string,
  answer: unknown,
  signal: AbortSignal,
  onAnswered?: (identity: QuestionIdentity) => Promise<void>,
  expected?: string,
) {
  const route = await resolveQuestionRoute(ctx, client, rootID, formID, signal, expected);
  const targetID = route.requestSessionID;
  const admit = async () => {
    if (targetID !== rootID) await descendant(ctx, rootID, targetID);
    const prepared = await prepareQuestionAnswer(client, targetID, formID, answer);
    await unarchiveAutomaticChild(ctx, targetID);
    await client.session.form.reply({ sessionID: targetID, formID, answer: prepared });
    // Queued before these admission locks can reject: caller cancellation discards the result.
    await onAnswered?.(route);
    return { sessionID: rootID, formID, status: "answered" as const };
  };
  return withSourceAdmission(ctx, callerID, rootID, signal, () =>
    targetID === rootID
      ? admit()
      : withAdmissions([targetID], () => locked(`archive/session/${targetID}`, admit), signal),
  );
}

async function withSourceAdmission<T>(
  ctx: Context,
  callerID: string,
  rootID: string,
  signal: AbortSignal,
  run: () => Promise<T>,
) {
  return withAdmissions(
    [callerID, rootID],
    () =>
      locked(`archive/session/${rootID}`, async () => {
        signal.throwIfAborted();
        if ((await ctx.session.get({ sessionID: callerID })).time.archived !== undefined)
          throw new ToolError({ message: "An archived session cannot send to children" });
        await descendant(ctx, callerID, rootID);
        await unarchiveAutomaticChild(ctx, rootID);
        return run();
      }),
    signal,
  );
}
