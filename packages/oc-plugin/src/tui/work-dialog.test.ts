import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { openNeedDialog, relativeAge } from "./work-dialog";

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const need = {
  id: "need_1",
  title: "Pick the admin route slug",
  detail: "Decide whether /admin should stay behind the flag.",
  agent: "Build",
  created: NOW - 12 * 60_000,
};

function fake(answer: boolean | undefined, applies: () => Promise<unknown> = async () => ({})) {
  const shown: { title: string; message: string; label?: { confirm?: string; cancel?: string } }[] =
    [];
  const toasts: unknown[] = [];
  const applied: unknown[] = [];
  function unexpected(): never {
    throw new Error("Unexpected UI call");
  }
  const context: Pick<Plugin.Context, "ui"> = {
    ui: {
      format: { path: unexpected },
      router: { register: unexpected, navigate: unexpected, current: unexpected },
      panel: { open: unexpected, close: unexpected, current: unexpected },
      tabs: {
        enabled: unexpected,
        list: unexpected,
        open: unexpected,
        focus: unexpected,
        move: unexpected,
        close: unexpected,
      },
      model: { current: unexpected, variant: { list: unexpected, set: unexpected } },
      slot: unexpected,
      dialog: {
        show: unexpected,
        set: unexpected,
        clear: unexpected,
        alert: unexpected,
        prompt: unexpected,
        select: unexpected,
        confirm: async (options: (typeof shown)[number]) => {
          shown.push(options);
          return answer;
        },
      },
      toast: { show: (options: unknown) => toasts.push(options) },
    },
  };
  const rpc = {
    "annotations.apply": async (input: unknown) => {
      applied.push(input);
      return applies();
    },
  };
  return { context, rpc, shown, toasts, applied };
}

test("ages read as a count of the largest whole unit", () => {
  expect(relativeAge(NOW - 10_000, NOW)).toBe("just now");
  expect(relativeAge(NOW - 60_000, NOW)).toBe("1 minute ago");
  expect(relativeAge(NOW - 12 * 60_000, NOW)).toBe("12 minutes ago");
  expect(relativeAge(NOW - 3_600_000, NOW)).toBe("1 hour ago");
  expect(relativeAge(NOW - 3 * 86_400_000, NOW)).toBe("3 days ago");
  expect(relativeAge(NOW - 65 * 86_400_000, NOW)).toBe("2 months ago");
  expect(relativeAge(NOW + 5_000, NOW)).toBe("just now");
});

test("the dialog is OpenCode's confirm, with the item's title, detail, source and the two buttons", async () => {
  const { context, rpc, shown } = fake(false);
  await openNeedDialog({
    sessionID: "ses_1",
    need,
    sessionTitle: "Better Auth reads",
    context,
    rpc,
    now: () => NOW,
  });
  expect(shown).toEqual([
    {
      title: "Pick the admin route slug",
      message:
        "Decide whether /admin should stay behind the flag.\n\nFrom Build · 12 minutes ago · Better Auth reads",
      label: { confirm: "Dismiss", cancel: "Close" },
    },
  ]);
});

test("an item with no detail, agent or session title shows only its age as the source", async () => {
  const { context, rpc, shown } = fake(false);
  await openNeedDialog({
    sessionID: "ses_1",
    need: { id: "n", title: "t", created: NOW - 1000 },
    context,
    rpc,
    now: () => NOW,
  });
  expect(shown[0].message).toBe("From just now");
});

test("Dismiss sends needs.resolve for the item; Close and esc send nothing", async () => {
  const dismissed = fake(true);
  await openNeedDialog({
    sessionID: "ses_1",
    need,
    context: dismissed.context,
    rpc: dismissed.rpc,
    now: () => NOW,
  });
  expect(dismissed.applied).toEqual([
    { sessionID: "ses_1", ops: [{ op: "needs.resolve", id: "need_1" }] },
  ]);
  for (const answer of [false, undefined]) {
    const left = fake(answer);
    await openNeedDialog({
      sessionID: "ses_1",
      need,
      context: left.context,
      rpc: left.rpc,
      now: () => NOW,
    });
    expect(left.applied).toEqual([]);
    expect(left.toasts).toEqual([]);
  }
});

test("a dismiss the plugin refuses shows an error toast", async () => {
  const { context, rpc, toasts } = fake(true, async () => {
    throw new Error("refused");
  });
  await openNeedDialog({ sessionID: "ses_1", need, context, rpc, now: () => NOW });
  expect(toasts).toEqual([{ variant: "error", message: "Could not dismiss the item" }]);
});
