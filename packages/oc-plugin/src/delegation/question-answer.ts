import { questionIdentity, type QuestionIdentity } from "./attention-wire.js";
import { locked } from "./../runtime/locks.js";
import type { OwnServiceClient } from "./../runtime/own-service.js";
import type { Context } from "@opencode/plugin/promise/plugin";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { digest, hostID, unarchiveAutomaticChild } from "./state.js";
import { object, string, canonical, json } from "./values.js";
import { descendant, observedSubtree } from "./ancestry.js";
import { validID } from "./attention-wire.js";
import { prepareQuestionAnswer } from "./forms.js";
import { isNativeError } from "./native-errors.js";
import { withAdmissions } from "./admission.js";
type QuestionRoute = QuestionIdentity & { type: "local"; targetID: string };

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
): Promise<QuestionRoute> {
  const localID = await hostID(ctx);
  const route = (targetID: string): QuestionRoute => ({
    type: "local",
    targetID,
    formID,
    requestHostID: localID,
    requestSessionID: targetID,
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
  const form = await client.session.form.get({ sessionID: route.targetID, formID }, { signal });
  return { hostID: route.requestHostID, sessionID: route.targetID, form };
}
type QuestionReply =
  | { sessionID: string; formID: string; status: "answered" }
  | { sessionID: string; formID: string; inputID: string; status: "unknown" };

/**
 * `onAnswered` is the caller's own cleanup queue write. It runs inside the answering lock on every
 * confirmed path (see confirmedAnswer), so it must only write durable state: no locks, no waiting.
 */
export async function routeQuestionAnswer(
  ctx: Context,
  client: OwnServiceClient,
  callerID: string,
  rootID: string,
  formID: string,
  answer: unknown,
  inputID: string,
  signal: AbortSignal,
  onAnswered?: (identity: QuestionIdentity) => Promise<void>,
  expected?: string,
): Promise<QuestionReply> {
  return locked(
    `question-send/${inputID}`,
    () =>
      attemptQuestionAnswer(
        ctx,
        client,
        callerID,
        rootID,
        formID,
        answer,
        inputID,
        signal,
        onAnswered,
        expected,
      ),
    signal,
  );
}

async function attemptQuestionAnswer(
  ctx: Context,
  client: OwnServiceClient,
  callerID: string,
  rootID: string,
  formID: string,
  answer: unknown,
  inputID: string,
  signal: AbortSignal,
  onAnswered?: (identity: QuestionIdentity) => Promise<void>,
  expected?: string,
): Promise<QuestionReply> {
  const key = `delegation/question-send/${inputID}`;
  const requestDigest = digest(
    canonical({
      rootID,
      formID,
      answer,
      ...(expected === undefined ? {} : { requestSessionID: expected }),
    }),
  );
  const unknown = (): QuestionReply => ({ sessionID: rootID, formID, inputID, status: "unknown" });
  /**
   * Queue confirmed cleanup inside the lock: caller cancellation can discard the returned result.
   * A failure leaves the admitted receipt so a repeat of the call finishes it.
   */
  const confirmedAnswer = async (identity: QuestionIdentity): Promise<QuestionReply> => {
    await onAnswered?.(identity);
    return { sessionID: rootID, formID, status: "answered" };
  };
  let saved = await ctx.storage.get(key);
  if (saved !== undefined) {
    let prior = object(saved);
    if (object(prior.route).type !== "local") return unknown();
    if (prior.requestDigest !== requestDigest)
      throw new ToolError({ message: "Input identity reused with different input" });
    if (prior.status === "reserved") {
      // Keep an admitted reply's forward: answered cleanup is still owed to this caller.
      saved = json(await reconcileFormReceipt(ctx, client, rootID, key, saved, signal));
      prior = object(saved);
      if (prior.status === "reserved") return unknown();
    }
    if (prior.status === "admitted") {
      const identity = questionIdentity(prior);
      if (!identity) throw new ToolError({ message: "Answered form owner could not be verified" });
      return confirmedAnswer(identity);
    }
    if (prior.status === "rejected")
      throw new ToolError({ message: string(prior.reason, "rejection reason") });
  }
  const route = await resolveQuestionRoute(ctx, client, rootID, formID, signal, expected);
  const identity = questionIdentity(route)!;
  const admit = async () => {
    if (route.targetID !== rootID) await descendant(ctx, rootID, route.targetID);
    const prepared = await prepareQuestionAnswer(client, route.targetID, formID, answer);
    await ctx.storage.set(key, {
      requestDigest,
      rootID,
      targetID: rootID,
      ...identity,
      route: json(route),
      prepared: json({ type: "form", formID, answer: prepared }),
      status: "reserved",
    });
    await unarchiveAutomaticChild(ctx, route.targetID);
    await client.session.form.reply({ sessionID: route.targetID, formID, answer: prepared });
    await ctx.storage.set(key, {
      requestDigest,
      rootID,
      ...identity,
      route: json(route),
      status: "admitted",
    });
    // The native acknowledgement is committed: finalize before these admission locks can reject.
    return confirmedAnswer(identity);
  };
  return withSourceAdmission(ctx, callerID, rootID, signal, () =>
    route.targetID === rootID
      ? admit()
      : withAdmissions(
          [route.targetID],
          () => locked(`archive/session/${route.targetID}`, admit),
          signal,
        ),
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

const UNKNOWN_FORM_RESULT =
  "The form settled after a reserved reply; prior reply outcome is unknown";

async function reconcileFormReceipt(
  ctx: Context,
  client: OwnServiceClient,
  rootID: string,
  key: string,
  value: unknown,
  signal: AbortSignal,
) {
  const saved = object(value);
  if (saved.targetID !== rootID || saved.status !== "reserved" || saved.route === undefined)
    return value;
  const route = object(saved.route);
  if (
    route.type === "local" &&
    typeof route.targetID === "string" &&
    saved.prepared !== undefined
  ) {
    const prepared = object(saved.prepared);
    if (prepared.type !== "form" || typeof prepared.formID !== "string") return value;
    const form = await client.session.form.get(
      { sessionID: route.targetID, formID: prepared.formID },
      { signal },
    );
    if (form.state.status === "pending") return value;
    const settled = { ...saved, status: "rejected", reason: UNKNOWN_FORM_RESULT };
    await ctx.storage.set(key, json(settled));
    return settled;
  }
  return value;
}
