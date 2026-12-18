// Merged into this file from several smaller test files; each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/composer-logic.test.ts
import { beforeEach, describe, expect, test } from "nsh/test";
import type { HostStore } from "../../core";
import { createCompletions } from "./completions";
import { forgetHashPicks, hashPicksOf, HASH_RESOLVE_WAIT_MS, linkHashRefs, moveHashPicks, pickHash } from "./hash-links";
import { hashMentions, insertHashLinks } from "./logic/hash-mention";
import { attachComposerEditor, insertComposerCommand, withInsertedCommand } from "./insert-command";
import { activeTrigger } from "./logic/autocomplete";
import { signal } from "nsh";
import { sessionAgentControls } from "./controls";
import { effortDescription, effortOptions, permissionMode, permissionModes } from "./logic/agent-controls";
import { createFolderFileDragPayload, resolveFolderFileDrop } from "./folder-drag";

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

  test("# keeps the last answer's rows, narrowed to what is typed, while the next answer is awaited", async () => {
    const row = (number: number, state: "open" | "merged" = "open") => ({
      repo: "acme/api",
      number,
      kind: "pr" as const,
      state,
      title: `Made-up title ${number}`,
      url: `https://github.com/acme/api/pull/${number}`,
    });
    const asked: string[] = [];
    const host = {
      searchHash: async (_scope: unknown, query: string) => {
        asked.push(query);
        // The plugin's answer for #70: the merged number itself, then the open ones that start with it. #701 never answers.
        if (query !== "70") return new Promise<never>(() => {});
        return { gh: "ok", repos: 1, searched: 1, failed: 0, items: [row(70, "merged"), row(701), row(700)] };
      },
    } as unknown as HostStore;
    const text = signal("see #70");
    const completions = createCompletions({
      host: () => host,
      directory: () => "/work/api",
      sessionId: "ses_a",
      text,
      caret: () => text().length,
      focused: () => true,
      replace: () => {},
      attachPath: () => {},
    });
    const ids = () => completions.options().map((option) => option.id);
    const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    expect(completions.open()).toBe(true);
    await settle(300);
    expect(asked).toEqual(["70"]);
    expect(ids()).toEqual(["acme/api#700", "acme/api#701", "acme/api#70"]);
    // #701 is typed and not answered yet: #70 and #700 no longer start with it.
    text.set("see #701");
    expect(completions.loading()).toBe(true);
    expect(ids()).toEqual(["acme/api#701"]);
    expect(completions.activeIndex()).toBe(0);
  });

  describe("# in a New session draft", () => {
    const row = (folder: string) => ({
      repo: `acme/${folder.slice(folder.lastIndexOf("/") + 1)}`,
      number: 671,
      kind: "pr" as const,
      state: "open" as const,
      title: "Retry budget",
      url: `https://github.com${folder.replace("/work", "/acme")}/pull/671`,
    });
    const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    /** A launcher over the picked `folder`, on a host that answers `work.search` for the folder it is asked about. */
    function draft(folder: () => string | null, text: string) {
      const scopes: unknown[] = [];
      const host = {
        searchHash: async (scope: { folder: string }) => {
          scopes.push(scope);
          return { gh: "ok", repos: 1, searched: 1, failed: 0, items: [row(scope.folder)] };
        },
      } as unknown as HostStore;
      const completions = createCompletions({
        host: () => host,
        directory: folder,
        launcher: true,
        sessionId: "new-workspace:",
        text: () => text,
        caret: () => text.length,
        focused: () => true,
        replace: () => {},
        attachPath: () => {},
      });
      return { completions, scopes, ids: () => completions.options().map((option) => option.id) };
    }

    test("with a project picked, # lists the open issues and pull requests of its folder", async () => {
      const { completions, scopes, ids } = draft(() => "/work/api", "Fix #");
      expect(completions.open()).toBe(true);
      expect(completions.kind()).toBe("hash");
      await settle(300);
      expect(scopes).toEqual([{ folder: "/work/api" }]);
      expect(ids()).toEqual(["acme/api#671"]);
    });

    test("with no project picked, # is text: no list and no search", async () => {
      const { completions, scopes } = draft(() => null, "Fix #");
      expect(completions.open()).toBe(false);
      expect(completions.kind()).toBeNull();
      await settle(300);
      expect(scopes).toEqual([]);
    });

    test("another pick refreshes an open list with no row of the old folder, and no pick closes it", async () => {
      const folder = signal<string | null>("/work/api");
      const { completions, scopes, ids } = draft(folder, "Fix #");
      await settle(300);
      expect(ids()).toEqual(["acme/api#671"]);
      folder.set("/work/web");
      expect(ids()).toEqual([]);
      expect(completions.loading()).toBe(true);
      await settle(300);
      expect(scopes).toEqual([{ folder: "/work/api" }, { folder: "/work/web" }]);
      expect(ids()).toEqual(["acme/web#671"]);
      folder.set(null);
      expect(completions.open()).toBe(false);
    });
  });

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

describe("hash-mention.test", () => {
  const trigger = (text: string, caret = text.length) => activeTrigger(text, caret);
  const hash = (text: string, caret = text.length) => {
    const found = trigger(text, caret);
    return found?.kind === "hash" ? found.range.query : null;
  };

  test("a # at a word start opens the list: empty, digits or a word after it", () => {
    expect(hash("#")).toBe("");
    expect(hash("#67")).toBe("67");
    expect(hash("fix #67")).toBe("67");
    expect(hash("fix #login")).toBe("login");
    expect(hash("(see #6")).toBe("6");
    expect(hash("[#6")).toBe("6");
    expect(hash("first line\n#6")).toBe("6");
    expect(hash("#über")).toBe("über");
    expect(hash("#e2e-tests")).toBe("e2e-tests");
    // The caret decides: the part of the word before it is the query.
    expect(hash("fix #671 now", 7)).toBe("67");
  });

  test("a Markdown heading, C#, a word's inside, a URL fragment and code are text", () => {
    for (const text of ["# Title", "## Title", "   # Title", "first\n# Title", "#\tTitle"]) {
      expect(hash(text, text.indexOf("#") + 1)).toBeNull();
      expect(hash(text)).toBeNull();
    }
    // A caret right after the `#` of a heading that already has its space is no mention either.
    expect(hash("# Title", 1)).toBeNull();
    expect(hash("## Title", 2)).toBeNull();
    for (const text of ["C#", "C#6", "a#b", "a#", "https://example.com/page#section", "https://example.com/#/route", "https://github.com/o/r/pull/1#issuecomment-5"])
      expect(hash(text)).toBeNull();
    // Not a word after the #: a symbol, a hyphen or underscore first, a second #, a space.
    for (const text of ["#!", "#-1", "#_a", "##", "#6.", "#6 ", "#6,", "# ", "#6)"]) expect(hash(text)).toBeNull();
    // Code: a fence (open or closed), an inline span, the rest of a line after an unmatched backtick.
    for (const text of ["```\n#6", "```\n#6\n```", "`#6", "`echo #6`", "use `x` and `#6"]) expect(hash(text)).toBeNull();
    // After the code ends it opens again.
    expect(hash("`x` #6")).toBe("6");
    expect(hash("```\ncode\n```\n#6")).toBe("6");
    // The same word-start rule as $: a quote does not start a word.
    expect(hash('"#6')).toBeNull();
  });

  test("a # typed at the start of a heading opens the list until the space closes it; a # alone on a line may become either", () => {
    expect(hash("#")).toBe("");
    expect(hash("# ")).toBeNull();
    expect(hash("\n#")).toBe("");
  });

  test("@, / and $ keep their own triggers", () => {
    expect(trigger("@src/#6")?.kind).toBe("file");
    expect(trigger("/rev")?.kind).toBe("command");
    expect(trigger("use $front")?.kind).toBe("skill");
    expect(trigger("see #6 and $front")?.kind).toBe("skill");
    expect(trigger("see $front and #6")?.kind).toBe("hash");
  });

  test("hashMentions finds each #N at a word start outside code, and nothing else", () => {
    const text = "Fix #671, then (#672) and [#673]; not C#12, #12abc, #012, #12345678 or `#9`.\n```\n#10\n```\n#11";
    expect(hashMentions(text).map(({ token, number }) => [token, number])).toEqual([
      ["#671", 671],
      ["#672", 672],
      ["#673", 673],
      ["#11", 11],
    ]);
    expect(hashMentions("no hash here")).toEqual([]);
    expect(hashMentions("#1 and #9999999")).toHaveLength(2);
  });

  test("a #N that already has its address, or is a Markdown link's text, is not linked again", () => {
    expect(hashMentions("see #671 (https://github.com/o/r/issues/671) now")).toEqual([]);
    expect(hashMentions("see [#671](https://github.com/o/r/issues/671) now")).toEqual([]);
    expect(hashMentions("see #671 (not a link)").map((mention) => mention.number)).toEqual([671]);
  });

  test("a pick made with its repository (owner/repo#N) is found by that text, in order with the plain ones", () => {
    const picked = new Map([["acme/api#7", "https://github.com/acme/api/issues/7"]]);
    expect(hashMentions("#7 and acme/api#7, then #8 and xacme/api#7", picked).map(({ token, end }) => [token, end])).toEqual([
      ["#7", 2],
      ["acme/api#7", 17],
      ["#8", 26],
    ]);
  });

  test("insertHashLinks puts ' (url)' after each mention the lookup knows, keeping the text as typed", () => {
    const text = "Fix #671's bug, then #672.";
    const mentions = hashMentions(text);
    expect(insertHashLinks(text, mentions, (mention) => `https://github.com/o/r/issues/${mention.number}`)).toBe(
      "Fix #671 (https://github.com/o/r/issues/671)'s bug, then #672 (https://github.com/o/r/issues/672).",
    );
    expect(insertHashLinks(text, mentions, (mention) => (mention.number === 672 ? "https://github.com/o/r/pull/672" : undefined))).toBe(
      "Fix #671's bug, then #672 (https://github.com/o/r/pull/672).",
    );
    expect(insertHashLinks(text, mentions, () => undefined)).toBe(text);
    expect(insertHashLinks("(#5)", hashMentions("(#5)"), () => "https://github.com/o/r/issues/5")).toBe("(#5 (https://github.com/o/r/issues/5))");
  });
});

describe("hash-links.test", () => {
  const A = "https://github.com/acme/api/issues/671";
  const B = "https://github.com/acme/web/pull/671";
  const item = (repo: string, number: number, url: string) => ({ repo, number, url });
  const SESSION = "ses_hash";

  /** A host whose work.resolve answers `answer` (or never, or fails) and records its calls. */
  function hostWith(answer: unknown) {
    const calls: number[][] = [];
    const host = {
      resolveHash: (_session: string, numbers: number[]) => {
        calls.push(numbers);
        if (answer === "never") return new Promise(() => {});
        if (answer === "fails") return Promise.reject(new Error("offline"));
        return Promise.resolve(answer);
      },
    } as unknown as HostStore;
    return { host, calls };
  }
  const found = (refs: Record<string, { repo: string; number: number; url: string }[]>, rest: object = {}) => ({ gh: "ok", repos: 2, complete: true, refs, ...rest });

  beforeEach(() => forgetHashPicks(SESSION));

  test("a pick is bare, or carries its repository when another repository's number is already picked", () => {
    expect(pickHash(SESSION, item("acme/api", 671, A), "")).toBe("#671");
    // The same pick again stays bare; another repository's #671 is told apart.
    expect(pickHash(SESSION, item("acme/api", 671, A), "#671 ")).toBe("#671");
    expect(pickHash(SESSION, item("acme/web", 671, B), "#671 ")).toBe("acme/web#671");
    expect([...hashPicksOf(SESSION)]).toEqual([
      ["#671", A],
      ["acme/web#671", B],
    ]);
    // What the text no longer holds is forgotten at the next pick; a send spends them all.
    expect(pickHash(SESSION, item("acme/api", 5, "https://github.com/acme/api/issues/5"), "")).toBe("#5");
    expect([...hashPicksOf(SESSION).keys()]).toEqual(["#5"]);
    forgetHashPicks(SESSION);
    expect(hashPicksOf(SESSION).size).toBe(0);
    // Only a GitHub address is kept.
    expect(pickHash(SESSION, item("acme/api", 6, "https://evil.example/x"), "")).toBe("#6");
    expect(hashPicksOf(SESSION).size).toBe(0);
  });

  test("a picked #N links to the address it came with, with no lookup", async () => {
    const { host, calls } = hostWith(found({}));
    const token = pickHash(SESSION, item("acme/api", 671, A), "Fix ");
    expect(await linkHashRefs(host, SESSION, `Fix ${token} please`)).toBe(`Fix #671 (${A}) please`);
    expect(calls).toEqual([]);
  });

  test("a New session draft's picks go with it to the session it created", async () => {
    const draftID = "new-workspace:";
    const { host, calls } = hostWith(found({}));
    const token = pickHash(draftID, item("acme/api", 671, A), "Fix ");
    moveHashPicks(draftID, SESSION);
    expect(hashPicksOf(draftID).size).toBe(0);
    expect(await linkHashRefs(host, SESSION, `Fix ${token} please`)).toBe(`Fix #671 (${A}) please`);
    expect(calls).toEqual([]);
    // A draft with no picks moves nothing.
    moveHashPicks(draftID, "ses_other");
    expect(hashPicksOf("ses_other").size).toBe(0);
  });

  test("two repositories' #671, each picked, each link to its own", async () => {
    const { host } = hostWith(found({}));
    const first = pickHash(SESSION, item("acme/api", 671, A), "");
    const second = pickHash(SESSION, item("acme/web", 671, B), first);
    expect(await linkHashRefs(host, SESSION, `${first} vs ${second}`)).toBe(`#671 (${A}) vs acme/web#671 (${B})`);
  });

  test("a typed #N links when exactly one repository has it, and the lookup asks for the numbers once", async () => {
    const { host, calls } = hostWith(found({ "671": [item("acme/api", 671, A)] }));
    expect(await linkHashRefs(host, SESSION, "Fix #671 and #671, not C#12")).toBe(`Fix #671 (${A}) and #671 (${A}), not C#12`);
    expect(calls).toEqual([[671]]);
  });

  test("a typed #N that two repositories have, that none has, or that the lookup is not sure of stays as typed", async () => {
    const both = hostWith(found({ "671": [item("acme/api", 671, A), item("acme/web", 671, B)] }));
    expect(await linkHashRefs(both.host, SESSION, "Fix #671")).toBe("Fix #671");
    const none = hostWith(found({}));
    expect(await linkHashRefs(none.host, SESSION, "Fix #671")).toBe("Fix #671");
    const unsure = hostWith(found({ "671": [item("acme/api", 671, A)] }, { complete: false }));
    expect(await linkHashRefs(unsure.host, SESSION, "Fix #671")).toBe("Fix #671");
    const noGh = hostWith({ gh: "missing", repos: 0, complete: false, refs: {} });
    expect(await linkHashRefs(noGh.host, SESSION, "Fix #671")).toBe("Fix #671");
    const offline = hostWith("fails");
    expect(await linkHashRefs(offline.host, SESSION, "Fix #671")).toBe("Fix #671");
    const foreign = hostWith(found({ "671": [item("acme/api", 671, "https://evil.example/671")] }));
    expect(await linkHashRefs(foreign.host, SESSION, "Fix #671")).toBe("Fix #671");
  });

  test("code and text with no #N never ask", async () => {
    const { host, calls } = hostWith(found({ "671": [item("acme/api", 671, A)] }));
    for (const text of ["no hash", "C#671 and a#671", "`#671`", "```\n#671\n```", "#671abc", "see #671 (https://github.com/acme/api/issues/671)"])
      expect(await linkHashRefs(host, SESSION, text)).toBe(text);
    expect(calls).toEqual([]);
  });

  test("an answer that is not back within the bound sends the message as typed", async () => {
    const { host, calls } = hostWith("never");
    const started = Date.now();
    expect(await linkHashRefs(host, SESSION, "Fix #671")).toBe("Fix #671");
    expect(Date.now() - started).toBeGreaterThanOrEqual(HASH_RESOLVE_WAIT_MS - 50);
    expect(Date.now() - started).toBeLessThan(HASH_RESOLVE_WAIT_MS + 1500);
    expect(calls).toEqual([[671]]);
  });
});