import type { Context } from "@opencode/plugin/promise/plugin";
import type { Info, ToolContext } from "@opencode/plugin/promise/tool";
import { Error as ToolError } from "@opencode/plugin/promise/tool";
import { descendant, namedSession, subtree } from "./ancestry.js";
import { ownService } from "./service.js";
import type { SessionPromptInput } from "@opencode/client";
import { archive, createArchiveRpc } from "./archive.js";
import { createSettlementRpc } from "./settlement-rpc.js";
import {
  recordEdge,
  edges,
  hostID,
  currentEdges,
  digest,
  logicalDepth,
  unarchiveAutomaticChild,
  type Edge,
} from "./state.js";
import {
  admitNative,
  isDefaultFullAccess,
  withNativeAdmissionPermit,
  type NativeAdmissionPermit,
} from "./local.js";
import { withAdmissions } from "./admission.js";
import { locked } from "../runtime/locks.js";
import { parentWorkInput } from "../runtime/input-provenance.js";
import { startCleanup } from "./cleanup.js";
import { expectedQuestion, lookupForm, routeQuestionAnswer } from "./question-answer.js";
import { createDelegationChanges } from "./changes.js";
import { runtime } from "./runtime.js";
import { delegationCodeMode, delegationNames, delegationUsage } from "./code-mode.js";
import { activeWork, working } from "./active-work.js";
import { locationMissingInput, missingLocation } from "./native-errors.js";
import { subagentDepthLimit } from "./depth.js";
import { deliveryMode, object } from "./values.js";
import { waitForInput, watchLocalInput } from "./input.js";
import { restartLocalInput } from "./local-input.js";
import {
  attentionOverflow,
  enqueueAnswerCleanup,
  pendingAttention,
  retireAnsweredQuestion,
  type QuestionIdentity,
} from "./attention.js";

// Read and wait tools live in Code Mode, so guidance names the call agents write inside `execute`
// and the direct tool OpenCode lists instead when an Agent denies `execute`.
const waitAndStatus = delegationNames("subagent_wait", "subagent_status");
const waitGuidance = `Inside execute, call ${waitAndStatus} when a group's results are needed now or for a pending question; otherwise rely on the native report.`;

function sessionID(input: unknown) {
  const value = object(input).sessionID;
  if (typeof value !== "string") throw new ToolError({ message: "Expected a sessionID" });
  return value;
}

function result(value: unknown) {
  return { content: JSON.stringify(value) };
}

async function answerLocalQuestion(
  ctx: Context,
  context: ToolContext,
  rootID: string,
  formID: string,
  answer: unknown,
  inputID: string,
  expected?: string,
) {
  let answered: QuestionIdentity | undefined;
  const reply = await routeQuestionAnswer(
    ctx,
    await ownService(),
    context.sessionID,
    rootID,
    formID,
    answer,
    inputID,
    context.signal,
    // Queued before the route releases its retry proof, so a confirmed answer's cleanup is never
    // owed only to this call. A failure surfaces: the same call retries it from the receipt.
    async (identity) => {
      answered = identity;
      await enqueueAnswerCleanup(ctx, context.sessionID, identity);
    },
    expected,
  );
  // The durable queue retries any failure here, and the caller's cancellation cannot undo an answer
  // that is already confirmed.
  if (reply.status === "answered" && answered !== undefined)
    await retireAnsweredQuestion(ctx, context.sessionID, answered).catch(() => undefined);
  return result(reply);
}

/** Read-only: any descendant's complete form, human-only included. */
async function lookupDescendantForm(
  ctx: Context,
  context: ToolContext,
  request: Record<string, unknown>,
  formID: string,
) {
  const target = await descendant(ctx, context.sessionID, sessionID(request));
  const owner = await lookupForm(
    ctx,
    await ownService(),
    target.id,
    formID,
    context.signal,
    expectedQuestion(request),
  );
  return result({
    sessionID: target.id,
    formID,
    requestSessionID: owner.sessionID,
    form: owner.form,
  });
}

/**
 * A continuation of a local child names a session on this host. Refuse one that is none (an ID
 * nothing holds, or a title) before any launch state exists, and in the caller's own words:
 * native's own refusal reads "Schema validation failed" for a title.
 */
async function requireLocalSession(ctx: Context, input: Record<string, unknown>) {
  if (typeof input.sessionID === "string" && input.sessionID !== "")
    await namedSession(ctx, input.sessionID);
}

export async function createDelegation(ctx: Context) {
  function wrap(native: Info): Info {
    return {
      ...native,
      description: `${native.description}\n${waitGuidance}\nChildren needing input are reported to the parent. Delegated questions are intended for the parent: answer decisions you can make, and escalate human-only requests or decisions requiring the user. When answering pendingInput, retain its sessionID as requestSessionID, while routing through the delegated root. Completion and input notices wake an idle parent. A child reporting a Claude usage-limit error ("All accounts are spent; retry in N seconds") resumes automatically once accounts recover; do not replace or re-prompt it, and check it with the same tools.`,
      output: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          status: { enum: ["completed", "running", "unknown", "pending-input"] },
          output: { type: "string" },
          pendingInput: { type: "array", items: { type: "object", additionalProperties: true } },
        },
        required: ["sessionID", "status", "output"],
        additionalProperties: false,
      },
      input: {
        type: "object",
        properties: {
          agent: { type: "string" },
          description: { type: "string" },
          prompt: { type: "string" },
          model: { type: "string" },
          sessionID: { type: "string" },
          permanent: {
            type: "boolean",
            description: `Defaults to false for helpers, reviewers and one-shot work: terminally finished children, including failed or interrupted ones, are eligible for automatic archive after 10 idle minutes. Set true to never auto-archive this session; archive it by hand with ${delegationNames("subagent_archive")} when done.`,
          },
          group: { type: "string" },
        },
        required: ["agent", "description", "prompt"],
        additionalProperties: false,
      },
      async execute(input: unknown, context) {
        const nativeInput = object(input);
        await requireLocalSession(ctx, nativeInput);
        const client = await ownService(context.signal);
        const limit = subagentDepthLimit(
          await client.config.get(
            { location: { directory: ctx.location.directory } },
            { signal: context.signal },
          ),
        );
        if ((await logicalDepth(ctx, context.sessionID)) >= limit)
          throw new ToolError({ message: `Subagent depth limit reached (${limit})` });
        const launchInput = { ...nativeInput };
        let edge: Edge | undefined;
        async function execute(permit: NativeAdmissionPermit) {
          delete nativeInput.permanent;
          delete nativeInput.group;
          return admitNative(
            (track) => {
              return native.execute(nativeInput, {
                ...context,
                async progress(update) {
                  if (typeof update.sessionID === "string") {
                    const childID = update.sessionID;
                    await track(childID, async () => {
                      edge = await recordEdge(ctx, context, childID, launchInput);
                      // Native creation inherits the default; clear it before the first prompt.
                      if (nativeInput.sessionID === undefined) {
                        const child = await ctx.session.get({ sessionID: childID });
                        if (isDefaultFullAccess(child.permissions))
                          await ctx.session.update({ sessionID: childID, permissions: [] });
                      }
                    });
                  }
                  await context.progress(update);
                },
              });
            },
            context.signal,
            permit,
          );
        }
        const admitted = await withNativeAdmissionPermit(
          (permit) =>
            withAdmissions(
              [context.sessionID],
              async () => {
                context.signal.throwIfAborted();
                if (
                  (await ctx.session.get({ sessionID: context.sessionID })).time.archived !==
                  undefined
                )
                  throw new ToolError({
                    message: "An archived session cannot delegate children",
                  });
                return execute(permit);
              },
              context.signal,
            ),
          context.signal,
        );
        if (edge !== undefined) await watchLocalInput(ctx, edge, context.signal);
        return await admitted.execution;
      },
    };
  }
  const targetInput = {
    type: "object",
    properties: { sessionID: { type: "string" } },
    required: ["sessionID"],
    additionalProperties: false,
  };
  const tools: Info[] = [
    {
      name: "subagent_wait",
      description: `Wait for a recorded child by sessionID, or every child in a group, to settle. Returns early when a child needs input. Use ${delegationNames("subagent_status")} for its latest answer. Human-only forms still require the human. ${waitGuidance}`,
      input: {
        type: "object",
        properties: {
          group: { type: "string" },
          sessionID: { type: "string" },
        },
        additionalProperties: false,
      },
      options: delegationCodeMode("subagent_wait"),
      async execute(input: unknown, context) {
        const request = object(input);
        const group = typeof request.group === "string";
        const child = typeof request.sessionID === "string";
        if (group === child)
          throw new ToolError({
            message: "Provide either a group or a sessionID",
          });
        let members: Edge[];
        if (group) {
          members = (await currentEdges(ctx)).filter(
            (edge) => edge.parentSessionID === context.sessionID && edge.group === request.group,
          );
          if (members.length === 0)
            throw new ToolError({ message: "No children in this session's group" });
        } else {
          const target = await descendant(ctx, context.sessionID, sessionID(request));
          const edge = (await currentEdges(ctx)).find(
            (candidate) =>
              candidate.parentSessionID === context.sessionID && candidate.sessionID === target.id,
          );
          if (edge === undefined)
            throw new ToolError({ message: "No recorded local child edge for this caller" });
          members = [edge];
        }
        const stop = new AbortController();
        const signal = AbortSignal.any([context.signal, stop.signal]);
        const pending = Promise.withResolvers<void>();
        const sessions: Record<string, unknown>[] = [];
        const waiting = members.map(async (member) => {
          const observation = await watchLocalInput(ctx, member, signal);
          const session = await waitForInput(observation, signal);
          sessions.push(session);
          if (Array.isArray(session.pendingInput) && session.pendingInput.length) pending.resolve();
        });
        try {
          await Promise.race([Promise.all(waiting), pending.promise]);
        } finally {
          stop.abort();
          await Promise.allSettled(waiting);
        }
        const pendingInput = pendingAttention(
          sessions.flatMap((session) =>
            Array.isArray(session.pendingInput) ? session.pendingInput : [],
          ),
        );
        let status = "unknown";
        if (pendingInput.length) status = "pending-input";
        else if (
          sessions.every((session) =>
            "terminal" in session ? session.terminal === true : session.outcome !== undefined,
          )
        )
          status = "completed";
        return result({
          ...(group ? { group: request.group } : { sessionID: request.sessionID }),
          status,
          pendingInput,
          sessions,
        });
      },
    },
    {
      name: "subagent_cancel",
      description: "Interrupt a descendant and its native children, retaining their sessions.",
      input: targetInput,
      options: delegationCodeMode("subagent_cancel"),
      async execute(input: unknown, context) {
        const target = await descendant(ctx, context.sessionID, sessionID(input));
        const client = await ownService();
        const sessions = [target, ...(await subtree(target.id))];
        for (const session of sessions.toReversed())
          await client.session.interrupt({ sessionID: session.id, resume: false });
        return result({ status: "interrupted", sessionIDs: sessions.map((session) => session.id) });
      },
    },
    {
      name: "subagent_archive",
      description:
        "Inspect a descendant tree, then soft archive it using the returned tree revision.",
      options: delegationCodeMode("subagent_archive"),
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          expectedTreeRevision: { type: "string" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      async execute(input: unknown, context) {
        const request = object(input);
        const target = await descendant(ctx, context.sessionID, sessionID(input));
        return result(
          await archive({
            ctx,
            target,
            expectedTreeRevision: request.expectedTreeRevision,
            signal: context.signal,
          }),
        );
      },
    },
    {
      name: "subagent_send",
      description:
        "Send a descendant a task, or answer an eligible question. Delivery defaults to steer: the message joins the child's running turn at its next step; pass delivery: \"queue\" to run it as a new turn after the child's current work instead. For answers, retain requestSessionID from the notice or complete form as owner preconditions. Permissions and human-only forms require the human. Each settled turn reports its latest answer and wakes an idle parent.",
      // Preserve the established direct spelling even though native now gives nested calls IDs.
      options: { codemode: false },
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          prompt: { type: "string" },
          delivery: {
            enum: ["steer", "queue"],
            description:
              "Defaults to steer when omitted: the prompt joins the child's running turn at its next step. queue holds the prompt until the child's current work finishes, then runs it as a new turn. An idle child starts a new turn either way. Ignored when answering a form.",
          },
          formID: { type: "string" },
          requestSessionID: {
            type: "string",
            description:
              "Final form owner's session from the notice or complete form; not the delegated routing root.",
          },
          answer: { type: "object" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      async execute(input: unknown, context) {
        const request = object(input);
        const inputID = `msg_${digest(`${context.sessionID}/${context.messageID}/${context.id}`).slice(0, 26)}`;
        const target = await descendant(ctx, context.sessionID, sessionID(input));
        const sent =
          typeof request.formID === "string"
            ? await answerLocalQuestion(
                ctx,
                context,
                target.id,
                request.formID,
                request.answer,
                inputID,
                expectedQuestion(request),
              )
            : await withAdmissions([context.sessionID, target.id], () =>
                locked(`archive/session/${target.id}`, async () => {
                  context.signal.throwIfAborted();
                  if (
                    (await ctx.session.get({ sessionID: context.sessionID })).time.archived !==
                    undefined
                  )
                    throw new ToolError({ message: "An archived session cannot send to children" });
                  // Validate before any side effect: a refused send must not revive the child.
                  if (typeof request.prompt !== "string")
                    throw new ToolError({ message: "Provide a prompt or a question form answer" });
                  await unarchiveAutomaticChild(ctx, target.id);
                  const delivery = deliveryMode(request.delivery);
                  const admission = {
                    sessionID: target.id,
                    id: inputID,
                    text: request.prompt,
                    delivery,
                    metadata: parentWorkInput("parent-send"),
                  } satisfies SessionPromptInput;
                  await ctx.storage.set(`delegation/send/${inputID}`, admission);
                  // Native admission never unarchives a session, HTTP user input included, so an
                  // archive racing it stays in place.
                  await ctx.session.prompt(admission);
                  // Native reports this local busy period, including direct parent sends.
                  return result({ sessionID: target.id, inputID, delivery, status: "admitted" });
                }),
              );
        for (const local of (await currentEdges(ctx)).filter(
          (entry) => entry.sessionID === target.id,
        ))
          await restartLocalInput(ctx, local, context.signal);
        return sent;
      },
    },
    {
      name: "subagent_status",
      description: `Read a descendant's native session, latest answer, pending forms and human-only permissions. With formID, read that form's complete native definition instead (read-only, human-only forms included; answering one still needs the human) from the delegated root's native subtree: ${delegationUsage("subagent_status", "{ sessionID: delegatedRoot, formID }")}. ${waitGuidance}`,
      input: {
        ...targetInput,
        properties: {
          ...targetInput.properties,
          formID: { type: "string" },
          requestSessionID: { type: "string" },
        },
      },
      options: delegationCodeMode("subagent_status"),
      async execute(input: unknown, context) {
        const request = object(input);
        if (request.formID !== undefined) {
          if (typeof request.formID !== "string" || request.formID.length === 0)
            throw new ToolError({ message: "Expected a formID" });
          return lookupDescendantForm(ctx, context, request, request.formID);
        }
        const target = await descendant(ctx, context.sessionID, sessionID(input));
        const client = await ownService();
        // A target whose own Location is gone cannot have its input read: flagged, never empty.
        const gone = missingLocation(target.location?.directory);
        const [work, inbox, forms, permissions, history] = await Promise.all([
          activeWork(client, context.signal),
          client.session.inbox.list({ sessionID: target.id }),
          client.session.form.list({ sessionID: target.id }).catch(gone),
          client.permission.list({ sessionID: target.id }).catch(gone),
          client.session.context({ sessionID: target.id }, { signal: context.signal }),
        ]);
        const assistant = history.findLast((message) => message.type === "assistant");
        const output =
          assistant?.type === "assistant"
            ? assistant.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("\n")
                .slice(0, 16_384)
            : "";
        const watched = (await currentEdges(ctx)).find((entry) => entry.sessionID === target.id);
        return result({
          session: target,
          output,
          running: working(work, target.id),
          // Without the job list, a child waiting on a background job reads as idle.
          ...(work.unreadable ? { jobsUnavailable: true } : {}),
          inbox,
          forms: forms ?? [],
          permissions: permissions ?? [],
          permissionsHumanOnly: true,
          ...(forms === undefined || permissions === undefined ? locationMissingInput : {}),
          attentionOverflow:
            watched === undefined
              ? undefined
              : await attentionOverflow(
                  ctx,
                  watched.parentSessionID,
                  await hostID(ctx),
                  watched.sessionID,
                ),
          edges: (await edges(ctx)).filter((entry) => entry.sessionID === target.id),
        });
      },
    },
    {
      name: "subagent_list",
      description:
        "List the current session's complete native descendant tree, including archived ancestors.",
      input: { type: "object", properties: {}, additionalProperties: false },
      options: delegationCodeMode("subagent_list"),
      async execute(_input: unknown, context) {
        const local = await subtree(context.sessionID);
        return result({ local });
      },
    },
  ];
  function secure(tool: Info): Info {
    return {
      ...tool,
      async execute(input: unknown, context) {
        const request = object(input);
        const resource = typeof request.sessionID === "string" ? request.sessionID : "*";
        await ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          action: tool.name,
          resources: [resource],
          source: { type: "tool", messageID: context.messageID, id: context.id },
        });
        return tool.execute(input, context);
      },
    };
  }
  const secured = tools.map(secure);
  await startCleanup(ctx);
  const changes = createDelegationChanges(ctx);
  const idle = await ctx.session.hook("experimental.idle", async ({ sessionID: parentID }) => {
    for (const edge of (await currentEdges(ctx)).filter(
      (entry) => entry.parentSessionID === parentID,
    )) {
      if (runtime.watchers.has(edge.operationID)) continue;
      try {
        const state = object(
          (await ctx.storage.get(`delegation/result/${edge.operationID}`)) ?? {},
        );
        if (state.status !== "completed") await watchLocalInput(ctx, edge);
      } catch {
        // Keep the edge for the parent's next activity.
      }
    }
  });
  const edgeRpc = {
    methods: {
      "edges.list": {
        input: {
          type: "object",
          additionalProperties: false,
          properties: {
            sessionIDs: { type: "array", items: { type: "string" } },
          },
        },
        output: { type: "object" },
      },
    } as const,
    handlers: {
      async "edges.list"(input: unknown) {
        const { sessionIDs } = object(input);
        const snapshot = await edges(ctx);
        const selected = snapshot.filter(
          (edge) =>
            !Array.isArray(sessionIDs) ||
            sessionIDs.includes(edge.parentSessionID) ||
            sessionIDs.includes(edge.sessionID),
        );
        const selectedIDs = new Set(selected.map((edge) => edge.operationID));
        const currentOperationIDs = (await currentEdges(ctx, snapshot))
          .map((edge) => edge.operationID)
          .filter((id) => selectedIDs.has(id));
        return { currentOperationIDs, edges: selected };
      },
    },
  };
  const archiveRpc = createArchiveRpc(ctx);
  const settlementRpc = createSettlementRpc(ctx);
  return {
    wrap,
    tools: secured,
    rpc: {
      methods: { ...edgeRpc.methods, ...archiveRpc.methods, ...settlementRpc.methods },
      handlers: { ...edgeRpc.handlers, ...archiveRpc.handlers, ...settlementRpc.handlers },
      events: changes.events,
      onRegistered: changes.onRegistered,
    },
    async close() {
      changes.close();
      await idle.dispose();
    },
  };
}
