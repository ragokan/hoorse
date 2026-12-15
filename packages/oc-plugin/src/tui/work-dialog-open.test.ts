import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { openNeedDialog, type DialogDom } from "./work-dialog";

interface Node {
  tag?: string;
  text?: string;
  props: Record<string, unknown>;
  children: Node[];
}

function fakeDialog() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const keyInput = {
    on: (event: string, fn: (...args: unknown[]) => void) => {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set.add(fn));
    },
    off: (event: string, fn: (...args: unknown[]) => void) => listeners.get(event)?.delete(fn),
  };
  const state: {
    shown: number;
    closed: number;
    cleared: number;
    render?: () => Node;
    onClose?: () => void;
  } = { shown: 0, closed: 0, cleared: 0 };
  const ui = {
    dialog: {
      show: (render: () => Node, onClose?: () => void) => {
        state.shown++;
        state.render = render;
        state.onClose = onClose;
      },
      set: () => {},
      clear: () => {
        state.cleared++;
      },
    },
  };
  const context = {
    ui,
    theme: {
      text: { base: "base", muted: "muted", feedback: { warning: { base: "warning" } } },
      border: { base: "border" },
      surface: () => ({ background: { base: "bg" } }),
    },
    renderer: { keyInput },
  } as unknown as Plugin.Context;
  const dom: DialogDom = {
    createElement: (tag) => ({ tag, props: {}, children: [] }),
    createTextNode: (text) => ({ text, props: {}, children: [] }),
    insertNode: (parent, node) => (parent as Node).children.push(node as Node),
    setProp: (node, name, value) => ((node as Node).props[name] = value),
  };
  const press = (name: string) => listeners.get("keypress")?.forEach((fn) => fn({ name }));
  return { context, dom, press, state, listeners };
}

const need = {
  id: "need_1",
  title: "Pick the admin route slug",
  agent: "Build",
  created: Date.now(),
};

test("d sends needs.resolve through annotations.apply and closes; the listener is removed", async () => {
  const fake = fakeDialog();
  const calls: unknown[] = [];
  const rpc = {
    "annotations.apply": async (input: unknown) => {
      calls.push(input);
      return { annotation: { v: 1, sessionID: "ses_1", rev: 1 } };
    },
  };
  let dismissed = 0;
  openNeedDialog({
    sessionID: "ses_1",
    need,
    context: fake.context,
    dom: fake.dom,
    rpc,
    onDismissed: () => dismissed++,
  });
  expect(fake.state.shown).toBe(1);
  fake.press("x");
  expect(calls).toEqual([]);
  fake.press("d");
  await Bun.sleep(0);
  expect(calls).toEqual([{ sessionID: "ses_1", ops: [{ op: "needs.resolve", id: "need_1" }] }]);
  expect(fake.state.cleared).toBe(1);
  expect(dismissed).toBe(1);
  expect(fake.listeners.get("keypress")?.size ?? 0).toBe(0);
});

test("the host onClose (escape or backdrop) removes the listener without a second clear", () => {
  const fake = fakeDialog();
  openNeedDialog({
    sessionID: "ses_1",
    need,
    context: fake.context,
    dom: fake.dom,
    rpc: { "annotations.apply": async () => ({}) },
  });
  expect(fake.listeners.get("keypress")?.size).toBe(1);
  fake.state.onClose?.();
  expect(fake.listeners.get("keypress")?.size ?? 0).toBe(0);
  expect(fake.state.cleared).toBe(0);
});
