import { expect, test } from "bun:test";
import type { SessionSyntheticInput } from "@opencode/client";
import { isNewWorkInput } from "../runtime/input-provenance";
import type { WorkNeed } from "./shared";
import { noteUserResolved, resolvedNoteText } from "./resolved-note";

const NOTICE =
  "This is an automatic note from the Work card, not a message from the user. It approves nothing.";

function need(over: Partial<WorkNeed> = {}): WorkNeed {
  return {
    id: "need_aa11",
    title: "Unlock the iPad so Beta 30 and stable 0.1.0 can install",
    messageID: "msg_1",
    callID: "call_1",
    created: 1,
    ...over,
  };
}

function harness(fail = false) {
  const sent: SessionSyntheticInput[] = [];
  const client = {
    session: {
      async synthetic(input: SessionSyntheticInput) {
        if (fail) throw new Error("the session is gone");
        sent.push(input);
        return {};
      },
    },
  };
  return { client, sent };
}

const root = { id: "ses_root", time: {} } as const;

test("the note names the item and says it is automatic and approves nothing", () => {
  expect(resolvedNoteText("Sign in to the staging registry")).toBe(
    `The user resolved: Sign in to the staging registry\n${NOTICE}`,
  );
  // A title with line breaks, control characters or a great length stays one short line.
  const odd = resolvedNoteText(`Line one\nLine two\u0000\u202e ${"x".repeat(400)}`);
  const [first, second, ...rest] = odd.split("\n");
  expect(rest).toEqual([]);
  expect(second).toBe(NOTICE);
  expect(first!.startsWith("The user resolved: Line one Line two")).toBe(true);
  expect(first).not.toContain("\u0000");
  expect(Array.from(first!).length).toBeLessThanOrEqual("The user resolved: ".length + 120);
});

test("a root session gets one queued, waking, automatic note per resolved item", async () => {
  const { client, sent } = harness();
  await noteUserResolved(client, root, [need()], AbortSignal.timeout(5_000));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    sessionID: "ses_root",
    text: resolvedNoteText(need().title),
    delivery: "queue",
    resume: true,
    metadata: {
      opencodeImprovedInput: { type: "automatic", kind: "needs-resolved" },
      source: "work-card",
      sessionID: "ses_root",
      needID: "need_aa11",
    },
  });
  expect(sent[0]!.id).toMatch(/^msg_[0-9a-f]{26}$/);
  // The same item always has the same message id, so a repeat is not a second message.
  await noteUserResolved(client, root, [need()], AbortSignal.timeout(5_000));
  expect(sent[1]!.id).toBe(sent[0]!.id);
  await noteUserResolved(client, root, [need({ id: "need_bb22" })], AbortSignal.timeout(5_000));
  expect(sent[2]!.id).not.toBe(sent[0]!.id);
});

test("the note never starts new work: it is an automatic input, so Claude's auto-resume budget stays as it was", async () => {
  const { client, sent } = harness();
  await noteUserResolved(client, root, [need()], AbortSignal.timeout(5_000));
  expect(isNewWorkInput(sent[0]!.metadata)).toBe(false);
});

test("a subagent and an archived session get no note, and a staged rewind holds it unwoken", async () => {
  const { client, sent } = harness();
  const signal = AbortSignal.timeout(5_000);
  await noteUserResolved(
    client,
    { id: "ses_child", parentID: "ses_root", time: {} },
    [need()],
    signal,
  );
  await noteUserResolved(client, { id: "ses_old", time: { archived: 5 } }, [need()], signal);
  expect(sent).toEqual([]);
  await noteUserResolved(
    client,
    { id: "ses_back", time: {}, revert: { messageID: "msg_9" } },
    [need()],
    signal,
  );
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ resume: false, delivery: "queue" });
});

test("a note that cannot be sent never throws: the item is already resolved", async () => {
  const { client } = harness(true);
  await noteUserResolved(client, root, [need()], AbortSignal.timeout(5_000));
});
