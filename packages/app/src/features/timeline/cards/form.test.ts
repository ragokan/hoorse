// Merged from several smaller test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/cards/form.test.ts
import { describe, expect, test } from "nsh/test";
import { createFormDrafts, type SavedFormDraft, type FormDraftSlot } from "./form-drafts";
import { ApiError, type FormInfo } from "../../../core/index";
import { createFormModel } from "./question-form-card";

describe("form-drafts.test", () => {
  const draft = (text: string): SavedFormDraft => ({ values: { q0: text }, texts: { q0: text }, page: 0 });
  const form = { sessionID: "ses_a", id: "frm_1" };

  test("keeps a draft apart by host, session and form", () => {
    const drafts = createFormDrafts();
    drafts.slot("host", form).write(draft("mine"));
    expect(drafts.slot("host", form).read()).toEqual(draft("mine"));
    expect(drafts.slot("other", form).read()).toBeUndefined();
    expect(drafts.slot("host", { ...form, sessionID: "ses_b" }).read()).toBeUndefined();
    expect(drafts.slot("host", { ...form, id: "frm_2" }).read()).toBeUndefined();
    drafts.slot("host", form).clear();
    expect(drafts.slot("host", form).read()).toBeUndefined();
  });

  test("keeps the thirty-two forms edited last", () => {
    const drafts = createFormDrafts();
    const slot = (index: number) => drafts.slot("host", { sessionID: "ses_a", id: "frm_" + index });
    for (let index = 0; index < 32; index++) slot(index).write(draft("form " + index));
    // An edit makes the form the newest, so the next one in goes ahead of it.
    slot(0).write(draft("edited"));
    slot(32).write(draft("form 32"));
    expect(slot(1).read()).toBeUndefined();
    expect(slot(0).read()).toEqual(draft("edited"));
    expect(slot(2).read()).toEqual(draft("form 2"));
    expect(slot(32).read()).toEqual(draft("form 32"));
  });

  test("settles a session's drafts to the forms still pending, and no other session's", () => {
    const drafts = createFormDrafts();
    const kept = { sessionID: "ses_a", id: "frm_kept" };
    const gone = { sessionID: "ses_a", id: "frm_gone" };
    const elsewhere = { sessionID: "ses_b", id: "frm_gone" };
    for (const entry of [kept, gone, elsewhere]) drafts.slot("host", entry).write(draft(entry.id));
    drafts.slot("other", gone).write(draft("other host"));
    drafts.settle("host", "ses_a", ["frm_kept"]);
    expect(drafts.slot("host", kept).read()).toEqual(draft("frm_kept"));
    expect(drafts.slot("host", gone).read()).toBeUndefined();
    expect(drafts.slot("host", elsewhere).read()).toEqual(draft("frm_gone"));
    expect(drafts.slot("other", gone).read()).toEqual(draft("other host"));
  });

  test("drops a removed host's drafts only", () => {
    const drafts = createFormDrafts();
    drafts.slot("host", form).write(draft("removed"));
    drafts.slot("other", form).write(draft("kept"));
    drafts.clearHost("host");
    expect(drafts.slot("host", form).read()).toBeUndefined();
    expect(drafts.slot("other", form).read()).toEqual(draft("kept"));
  });
});

describe("form-model.test", () => {
  const paged: FormInfo = {
    id: "frm_1",
    sessionID: "ses_a",
    title: "Questions",
    metadata: { kind: "question" },
    fields: [
      {
        key: "choice",
        type: "string",
        custom: true,
        options: [
          { value: "One", label: "One" },
          { value: "Two", label: "Two" },
        ],
      },
      { key: "notes", type: "string" },
      { key: "count", type: "integer", default: 3 },
    ],
  };

  const single: FormInfo = {
    ...paged,
    fields: [
      {
        key: "q0",
        type: "string",
        options: [{ value: "Yes", label: "Yes" }],
      },
    ],
  };

  function fakeHost(replies: (() => Promise<void>)[] = []) {
    const sent: { action: string; answer?: unknown }[] = [];
    let replyCount = 0;
    return {
      sent,
      async replyForm(_form: FormInfo, answer: Record<string, unknown>) {
        const step = replies[replyCount++];
        if (step) await step();
        sent.push({ action: "reply", answer });
      },
      async cancelForm() {
        sent.push({ action: "cancel" });
      },
    };
  }

  function open(form: FormInfo, slot: FormDraftSlot, host = fakeHost()) {
    return { model: createFormModel(form, host, () => true, slot), host };
  }

  test("a link step must be confirmed before the form can be sent, and the answer says it was", async () => {
    const signIn: FormInfo = {
      id: "frm_3",
      sessionID: "ses_a",
      title: "Sign in",
      fields: [{ key: "auth", type: "external", url: "https://auth.example/login" }],
    } as FormInfo;
    const { model, host } = open(signIn, createFormDrafts().slot("host", signIn));
    expect(model.state().canSubmit).toBe(false);
    model.setValue("auth", true);
    expect(model.state().canSubmit).toBe(true);
    model.setValue("auth", false);
    expect(model.state().canSubmit).toBe(false);
    model.setValue("auth", true);
    await model.submit();
    expect(host.sent).toEqual([{ action: "reply", answer: { auth: true } }]);
  });

  test("hands an answer in progress to the next model of the same form, page included", () => {
    const drafts = createFormDrafts();
    const first = open(paged, drafts.slot("host", paged)).model;
    first.toggleOption("choice", 1);
    first.setText("choice", "and more");
    first.setPage(1);
    first.setText("notes", "second page");
    first.setText("count", "");
    const second = open(paged, drafts.slot("host", paged)).model;
    expect(second.state()).toMatchObject({
      values: { choice: "Two", notes: "second page" },
      texts: { choice: "and more", notes: "second page", count: "" },
      page: 1,
    });
    // The default the user cleared stays cleared: a draft replaces the defaults whole.
    expect(second.state().answer).toEqual({ choice: "Two, and more", notes: "second page" });
  });

  test("starts an untouched form from its defaults and keeps no draft for it", () => {
    const drafts = createFormDrafts();
    const slot = drafts.slot("host", paged);
    const model = open(paged, slot).model;
    expect(model.state()).toMatchObject({
      values: { count: 3 },
      texts: { count: "3" },
      page: 0,
    });
    expect(slot.read()).toBeUndefined();
  });

  test("paging through a cold-start form leaves its live defaults available", () => {
    const drafts = createFormDrafts();
    const slot = drafts.slot("host", paged);
    const cached = {
      ...paged,
      fields: [...paged.fields.slice(0, 2), { key: "count", type: "integer" as const }],
    };
    const cold = open(cached, slot).model;
    cold.setPage(2);
    expect(cold.state().page).toBe(2);
    expect(slot.read()).toBeUndefined();

    const live = open(paged, slot).model;
    expect(live.state().values).toEqual({ count: 3 });
    expect(live.state().texts).toEqual({ count: "3" });
  });

  test("keeps the draft through a failed reply and clears it once the host takes the reply or the dismissal", async () => {
    const drafts = createFormDrafts();
    const slot = drafts.slot("host", single);
    const host = fakeHost([() => Promise.reject(new Error("Try again"))]);
    const answered = open(single, slot, host).model;
    answered.toggleOption("q0", 0);
    await answered.submit();
    expect(slot.read()?.values).toEqual({ q0: "Yes" });
    await answered.submit();
    expect(slot.read()).toBeUndefined();
    answered.setPage(0);
    expect(slot.read()).toBeUndefined();
    const dismissed = open(single, slot).model;
    dismissed.setText("q0", "unsent");
    expect(slot.read()?.texts).toEqual({ q0: "unsent" });
    await dismissed.cancel();
    expect(slot.read()).toBeUndefined();
  });

  // OpenCode refuses an answer past a field's counts, lengths or bounds: the card holds Submit back before that.
  test("an answer past a field's limits does not submit", () => {
    const limited: FormInfo = {
      ...paged,
      metadata: {},
      fields: [
        { key: "tags", type: "multiselect", maxItems: 1, minItems: 1, options: [{ value: "a", label: "a" }, { value: "b", label: "b" }] },
        { key: "name", type: "string", minLength: 2, maxLength: 4 },
        { key: "count", type: "integer", minimum: 1, maximum: 9 },
      ],
    };
    const { model } = open(limited, createFormDrafts().slot("host", limited));
    model.toggleOption("tags", 0);
    model.setText("name", "abcd");
    model.setText("count", "9");
    expect(model.state().canSubmit).toBe(true);
    for (const [key, over, back] of [["name", "abcde", "abcd"], ["name", "a", "ab"], ["count", "10", "9"], ["count", "0", "1"]] as const) {
      model.setText(key, over);
      expect([key, over, model.state().canSubmit]).toEqual([key, over, false]);
      model.setText(key, back);
      expect([key, back, model.state().canSubmit]).toEqual([key, back, true]);
    }
    model.toggleOption("tags", 1);
    expect(model.state().canSubmit).toBe(false);
  });

  test("an optional choice emptied again is left out of the answer, its minimum with it", () => {
    const optional: FormInfo = { ...paged, metadata: {}, fields: [{ key: "tags", type: "multiselect", minItems: 1, options: [{ value: "a", label: "a" }] }] };
    const { model } = open(optional, createFormDrafts().slot("host", optional));
    model.toggleOption("tags", 0);
    model.toggleOption("tags", 0);
    expect([model.state().answer, model.state().canSubmit]).toEqual([{}, true]);
  });

  test("a reply OpenCode refuses shows its reason", async () => {
    const host = fakeHost([() => Promise.reject(new ApiError("Field q0 must be one of the options", 400))]);
    const { model } = open(single, createFormDrafts().slot("host", single), host);
    model.toggleOption("q0", 0);
    await model.submit();
    expect((model.state().error as Error).message).toBe("Could not send your response: Field q0 must be one of the options");
  });

  test("keeps the page inside the fields still active when a draft's page is past them", () => {
    const drafts = createFormDrafts();
    drafts.slot("host", paged).write({ values: {}, texts: {}, page: 9 });
    const model = open(paged, drafts.slot("host", paged)).model;
    expect(model.state().page).toBe(2);
  });
});
