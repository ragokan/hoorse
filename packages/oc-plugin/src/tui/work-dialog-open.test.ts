import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { openNeedDialog, type DialogDom } from "./work-dialog";

interface Node {
  tag?: string;
  text?: string;
  props: Record<string, unknown>;
  children: Node[];
}

interface Layer {
  mode?: string;
  commands?: { bind?: string; run?: () => void }[];
}

function fakeDialog() {
  const layers: Layer[] = [];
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
  const keymap = {
    layer: (factory: () => Layer) => {
      layers.push(factory());
    },
  };
  const context = {
    ui,
    keymap,
    theme: {
      text: { base: "base", muted: "muted", feedback: { warning: { base: "warning" } } },
      border: { base: "border" },
      surface: () => ({ background: { base: "bg" } }),
    },
  } as unknown as Plugin.Context;
  const dom: DialogDom = {
    createElement: (tag) => ({ tag, props: {}, children: [] }),
    createTextNode: (text) => ({ text, props: {}, children: [] }),
    insertNode: (parent, node) => (parent as Node).children.push(node as Node),
    setProp: (node, name, value) => ((node as Node).props[name] = value),
  };
  /** Renders the dialog the way the host does right after show, registering its keymap layer. */
  const render = () => {
    if (!state.render) throw new Error("dialog not shown");
    return state.render();
  };
  /** Finds the footer's spans by their text inside the rendered node. */
  const span = (box: Node, text: string): Node | undefined => {
    const visit = (node: Node): Node | undefined => {
      if (node.tag === "text" && flat(node) === text) return node;
      for (const child of node.children) {
        const hit = visit(child);
        if (hit) return hit;
      }
      return undefined;
    };
    for (const child of box.children) {
      const hit = visit(child);
      if (hit) return hit;
    }
    return undefined;
  };
  return { context, dom, state, layers, render, span };
}

const flat = (node: Node): string =>
  node.text !== undefined ? node.text : node.children.map(flat).join("");

const need = {
  id: "need_1",
  title: "Pick the admin route slug",
  agent: "Build",
  created: Date.now(),
};

test("d is a keymap layer registered inside the show render and sends needs.resolve once", async () => {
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
  // The layer is created inside the show render, not before it.
  expect(fake.layers).toHaveLength(0);
  fake.render();
  expect(fake.layers).toHaveLength(1);
  // The host pushes the modal input mode while a dialog is open; d must be bound in that mode.
  expect(fake.layers[0]!.mode).toBe("modal");
  const command = fake.layers[0]!.commands!.find((c) => c.bind === "d")!;
  expect(typeof command.run).toBe("function");
  command.run!();
  // A second press while the first is settling is ignored.
  command.run!();
  await Bun.sleep(0);
  expect(calls).toEqual([{ sessionID: "ses_1", ops: [{ op: "needs.resolve", id: "need_1" }] }]);
  expect(fake.state.cleared).toBe(1);
  expect(dismissed).toBe(1);
});

test("the host onClose (escape or backdrop) does not clear a second time", () => {
  const fake = fakeDialog();
  openNeedDialog({
    sessionID: "ses_1",
    need,
    context: fake.context,
    dom: fake.dom,
    rpc: { "annotations.apply": async () => ({}) },
  });
  fake.render();
  fake.state.onClose?.();
  expect(fake.state.cleared).toBe(0);
});

test("clicking the footer's dismiss word dismisses and clicking close only closes", async () => {
  const fake = fakeDialog();
  const calls: unknown[] = [];
  const rpc = {
    "annotations.apply": async (input: unknown) => {
      calls.push(input);
      return {};
    },
  };
  openNeedDialog({
    sessionID: "ses_1",
    need,
    context: fake.context,
    dom: fake.dom,
    rpc,
  });
  const box = fake.render();
  const dismiss = fake.span(box, "dismiss")!;
  const close = fake.span(box, "close")!;
  expect(typeof dismiss.props.onMouseUp).toBe("function");
  expect(typeof close.props.onMouseUp).toBe("function");
  (close.props.onMouseUp as () => void)();
  expect(fake.state.cleared).toBe(1);
  expect(calls).toEqual([]);
  // after close, dismiss does nothing
  (dismiss.props.onMouseUp as () => void)();
  await Bun.sleep(0);
  expect(calls).toEqual([]);
  expect(fake.state.cleared).toBe(1);
});

test("clicking dismiss sends needs.resolve and closes once", async () => {
  const fake = fakeDialog();
  const calls: unknown[] = [];
  const rpc = {
    "annotations.apply": async (input: unknown) => {
      calls.push(input);
      return {};
    },
  };
  openNeedDialog({
    sessionID: "ses_1",
    need,
    context: fake.context,
    dom: fake.dom,
    rpc,
  });
  const box = fake.render();
  const dismiss = fake.span(box, "dismiss")!;
  (dismiss.props.onMouseUp as () => void)();
  (dismiss.props.onMouseUp as () => void)();
  await Bun.sleep(0);
  expect(calls).toEqual([{ sessionID: "ses_1", ops: [{ op: "needs.resolve", id: "need_1" }] }]);
  expect(fake.state.cleared).toBe(1);
});
