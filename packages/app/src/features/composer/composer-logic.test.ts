// Merged into this file from several smaller test files; each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/composer-logic.test.ts
import { describe, expect, test } from "nsh/test";
import { createCompletions } from "./completions";
import { attachComposerEditor, attachComposerFile, insertComposerCommand, insertComposerTrigger, openComposerModelPicker, withInsertedCommand, withInsertedTrigger } from "./insert-command";
import { activeTrigger } from "./logic/autocomplete";
import { signal } from "nsh";
import { sessionAgentControls } from "./controls";
import { effortDescription, effortOptions, permissionMode, permissionModes } from "./logic/agent-controls";
import { beginTreeDrag, cancelTreeDrag, createFolderFileDragPayload, finishTreeDrag, registerTreeDragDrop, resolveFolderFileDrop, type FolderFileDragPayload } from "./folder-drag";

describe("completions-state.test", () => {
  function withoutDirectory(text: string, launcher: boolean) {
    return createCompletions({
      host: () => undefined,
      directory: () => null,
      launcher,
      text: () => text,
      caret: () => text.length,
      focused: () => true,
      replace: () => {},
      attachPath: () => {},
    });
  }

  for (const [text, kind] of [["/", "command"], ["@", "file"]] as const) {
    test(`the launcher opens ${text} without an endless spinner when no project is chosen`, () => {
      const completions = withoutDirectory(text, true);
      expect(completions.open()).toBe(true);
      expect(completions.kind()).toBe(kind);
      expect(completions.needsProject()).toBe(true);
      expect(completions.loading()).toBe(false);
      expect(completions.options()).toEqual([]);
    });
  }

  test("an existing session waiting for its folder does not ask the user to pick a project", () => {
    const completions = withoutDirectory("/", false);
    expect(completions.open()).toBe(true);
    expect(completions.needsProject()).toBe(false);
    expect(completions.loading()).toBe(true);
  });
});

describe("insert-command.test", () => {
  test("the token goes after a space unless the text ends in whitespace, with a space after it", () => {
    expect(withInsertedCommand("", "/review")).toBe("/review ");
    expect(withInsertedCommand("Existing", "/review")).toBe("Existing /review ");
    expect(withInsertedCommand("Existing /review ", "$native-skill")).toBe("Existing /review $native-skill ");
    expect(withInsertedCommand("Line\n", "/review")).toBe("Line\n/review ");
  });

  test("only the session's mounted composer takes it, the newest mount first", () => {
    const editor = (log: string[]) => {
      let text = "Existing";
      return { getText: () => text, replaceText: (next: string) => void (text = next), focus: () => void log.push("focus"), text: () => text };
    };
    const log: string[] = [];
    const older = editor(log);
    const detachOlder = attachComposerEditor("local", "ses_a", older);
    insertComposerCommand("local", "ses_a", "/review");
    expect([older.text(), log]).toEqual(["Existing /review ", ["focus"]]);
    // Another session's insert, or one with no composer, does nothing.
    insertComposerCommand("local", "ses_b", "/review");
    insertComposerCommand("other", "ses_a", "/review");
    expect(older.text()).toBe("Existing /review ");
    const newer = editor([]);
    const detachNewer = attachComposerEditor("local", "ses_a", newer);
    detachOlder();
    insertComposerCommand("local", "ses_a", "$native-skill");
    expect([older.text(), newer.text()]).toEqual(["Existing /review ", "Existing $native-skill "]);
    detachNewer();
    insertComposerCommand("local", "ses_a", "/review");
    expect(newer.text()).toBe("Existing $native-skill ");
  });

  test("a bare trigger stays at the caret, so its list opens", () => {
    expect(withInsertedTrigger("", "/")).toBe("/");
    expect(withInsertedTrigger("Existing", "@")).toBe("Existing @");
    expect(withInsertedTrigger("Existing ", "$")).toBe("Existing $");
    const log: string[] = [];
    let text = "";
    const detach = attachComposerEditor("local", "ses_trig", {
      getText: () => text,
      replaceText: (next) => void (text = next),
      focus: () => void log.push("focus"),
    });
    insertComposerTrigger("local", "ses_trig", "/");
    expect([text, log]).toEqual(["/", ["focus"]]);
    // The caret at the end of the inserted trigger is inside the command finder: the list opens.
    expect(activeTrigger(text, text.length)?.kind).toBe("command");
    detach();
    insertComposerTrigger("local", "ses_trig", "/");
    expect(text).toBe("/");
  });

  test("the starters reach the mounted composer's attach and model actions, and nothing else", () => {
    const calls: string[] = [];
    const detach = attachComposerEditor("local", "ses_start", {
      getText: () => "",
      replaceText: () => {},
      focus: () => calls.push("focus"),
      attachFile: () => void calls.push("attach"),
      openModelPicker: () => void calls.push("model"),
    });
    attachComposerFile("local", "ses_start");
    openComposerModelPicker("local", "ses_start");
    attachComposerFile("local", "ses_other");
    openComposerModelPicker("other", "ses_start");
    expect(calls).toEqual(["attach", "model"]);
    detach();
    attachComposerFile("local", "ses_start");
    openComposerModelPicker("local", "ses_start");
    expect(calls).toEqual(["attach", "model"]);
  });
});

describe("send-permissions.test", () => {
  test("sending applies Full access only when neither the session nor its Agent has rules", async () => {
    const allow = [{ action: "*", resource: "*", effect: "allow" }];
    const ask = [{ action: "*", resource: "*", effect: "ask" }];
    async function appliedPermissions(agentRules: unknown, sessionRules: unknown): Promise<unknown> {
      const info = signal<Record<string, unknown>>({
        id: "ses_x",
        agent: "build",
        model: { providerID: "p", id: "alpha" },
        ...(sessionRules !== undefined ? { permissions: sessionRules } : {}),
        location: { directory: "/repo" },
      });
      const written: unknown[] = [];
      const catalog = {
        agents: () => [{ id: "build", name: "build", mode: "primary", ...(agentRules !== undefined ? { permissions: agentRules } : {}) }],
        models: () => [],
        providers: () => [],
        state: () => "ready" as const,
        error: () => null,
        defaultModel: () => null,
        refresh: async () => {},
      };
      const host = {
        session: () => info(),
        catalog: () => catalog,
        setModel: async () => {},
        setAgent: async () => {},
        setPermissions: async (_id: string, rules: unknown) => {
          written.push(rules);
        },
        refreshSessionNow: async () => {},
      } as never;
      const controls = sessionAgentControls({
        host: () => host,
        sessionId: "ses_x",
        disabled: () => false,
        onError: (message) => {
          throw new Error(message);
        },
      });
      await controls.applyShownSelection();
      return written[0];
    }

    // Neither has rules: Full access, as the composer shows.
    expect(await appliedPermissions(undefined, undefined)).toEqual(allow);
    expect(await appliedPermissions(undefined, [])).toEqual(allow);
    // The Agent's own Ask (or custom) rules: kept, never widened on send.
    expect(await appliedPermissions(ask, undefined)).toBe(undefined);
    expect(await appliedPermissions(ask, [])).toBe(undefined);
    // The session's own rules: kept.
    expect(await appliedPermissions(undefined, ask)).toBe(undefined);
    expect(await appliedPermissions(undefined, [{ action: "shell", resource: "*", effect: "deny" }])).toBe(undefined);
  });
});

describe("folder-drag.test", () => {
  const payload = createFolderFileDragPayload({ serverId: "local", folderId: "/repo", path: "src/a.ts" });

  test("a drop resolves only against its own host and folder", () => {
    expect(payload.attachment).toEqual({ kind: "folder_file", path: "src/a.ts", selection: { kind: "whole_file" } });
    expect(resolveFolderFileDrop(payload, { serverId: "local", folderId: "/repo" })).toEqual(payload.attachment);
    expect(resolveFolderFileDrop(payload, { serverId: "other", folderId: "/repo" })).toBe(null);
    expect(resolveFolderFileDrop(payload, { serverId: "local", folderId: "/elsewhere" })).toBe(null);
  });

  const startDrag = () => beginTreeDrag({ payload, name: "a.ts", origin: { x: 50, y: 50 } });
  const chatBounds = { x: 100, y: 600, width: 400, height: 150 };
  const inChat = { x: 150, y: 700 };

  test("finishing over a session delivers the payload; elsewhere or cancelled does not", () => {
    const delivered: FolderFileDragPayload[] = [];
    const target = registerTreeDragDrop({ canDrop: () => true, drop: (next) => delivered.push(next) });
    try {
      target.setBounds(startDrag(), chatBounds);
      expect(finishTreeDrag(inChat)).toEqual(payload);

      target.setBounds(startDrag(), chatBounds);
      expect(finishTreeDrag({ x: 50, y: 700 })).toBe(null);

      const cancelled = startDrag();
      target.setBounds(cancelled, chatBounds);
      cancelTreeDrag(cancelled);
      expect(finishTreeDrag(inChat)).toBe(null);
      expect(delivered).toEqual([payload]);
    } finally {
      target.dispose();
    }
  });

  test("a new drag cannot hit the previous drag's measured rectangle", () => {
    const delivered: FolderFileDragPayload[] = [];
    const target = registerTreeDragDrop({ canDrop: () => true, drop: (next) => delivered.push(next) });
    try {
      const initial = startDrag();
      target.setBounds(initial, chatBounds);
      expect(finishTreeDrag(inChat)).toEqual(payload);

      const next = startDrag();
      target.setBounds(initial, chatBounds); // The prior drag's late measurement must be ignored.
      expect(finishTreeDrag(inChat, next)).toBe(null);
      expect(delivered).toEqual([payload]);
    } finally {
      target.dispose();
    }
  });

  test("each session view drops only inside its own bounds; unmounting cannot restore a removed target", () => {
    const delivered: string[] = [];
    const main = registerTreeDragDrop({ canDrop: () => true, drop: () => delivered.push("main") });
    const side = registerTreeDragDrop({ canDrop: () => true, drop: () => delivered.push("side") });
    const sideBounds = { ...chatBounds, x: 600 };
    try {
      const first = startDrag();
      side.setBounds(first, sideBounds);
      main.setBounds(first, chatBounds); // Arrives last despite side being the last listener registered.
      expect(finishTreeDrag(inChat)).toEqual(payload);

      const second = startDrag();
      side.setBounds(second, sideBounds);
      side.dispose();
      side.setBounds(second, sideBounds);
      expect(finishTreeDrag({ ...inChat, x: 650 })).toBe(null);
      expect(delivered).toEqual(["main"]);
    } finally {
      main.dispose();
      side.dispose();
    }
  });
});

describe("agent-controls hints", () => {
  test("each mode's hint says what its rules do, in one short line", () => {
    expect(permissionModes.map((mode) => [mode.id, mode.description])).toEqual([
      ["ask", "Asks before acting"],
      ["allow", "Runs anything without asking"],
    ]);
    expect(permissionModes.every((mode) => mode.description.length > 0 && mode.description.length <= 45)).toBe(true);
    expect(permissionMode(permissionModes[0]!.rules)).toEqual({ id: "ask", label: "Ask", description: "Asks before acting" });
    expect(permissionMode(permissionModes[1]!.rules)).toEqual({ id: "allow", label: "Full access", description: "Runs anything without asking" });
    expect(permissionMode([{ action: "bash", resource: "*", effect: "ask" }, { action: "edit", resource: "*", effect: "allow" }]).description).toBe("Your own rules decide");
  });

  test("each known thinking level's hint names its amount of thinking; unknown levels get none", () => {
    const model = { variants: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "mystery"].map((id) => ({ id })) };
    expect(effortOptions(model).map((option) => option.description)).toEqual([
      "No thinking",
      "Least thinking",
      "Less thinking",
      "Balanced thinking",
      "More thinking · default",
      "Even more thinking",
      "Most thinking",
      undefined,
    ]);
    expect(effortDescription("extra_high")).toBe("Even more thinking");
    expect(effortOptions(model).every((option) => option.description === undefined || option.description.length <= 45)).toBe(true);
  });
});
