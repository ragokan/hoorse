// Merged from several test files: each former file keeps its tests under its own describe.
// Run: nsh test src/features/composer/dev/composer.completions.test.tsx
import { describe, expect, open, test, type App } from "nsh/test";
import { callLog } from "./call-log";

describe("completions-room.test", () => {
  // A 393 dp phone on its side: under a tall draft the three rows (118) outgrow the room above the composer.
  const LANDSCAPE = { platform: "android" as const, width: 851, height: 393, safeArea: { top: 24, bottom: 0 } };
  const near = (a: number, b: number, slack = 1) => Math.abs(a - b) <= slack;
  const list = (app: App) => app.layout("id:composer-autocomplete")!;
  const composerTop = (app: App) => app.layout("id:message-input-root")!.y;

  test("landscape phone: under a tall draft the list stops 12 pt under the top inset; a short draft gives it its rows back", async () => {
    const app = await open("./Entry.tsx", LANDSCAPE);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", `${"word ".repeat(120)}@`);
    await app.waitFor("id:composer-autocomplete-option-src/scheduler.ts");
    await app.waitUntil(() => near(list(app).height, composerTop(app) - 24 - 24));
    // Less than the 40 % cap (157): the room decides.
    expect(list(app).height).toBeLessThan(LANDSCAPE.height * 0.4 - 10);
    expect(near(list(app).y, 24 + 12)).toBe(true);
    expect(near(list(app).y + list(app).height, composerTop(app) - 12)).toBe(true);
    const clipped = list(app).height;
    await app.clear("id:message-input");
    await app.type("id:message-input", "@");
    await app.waitFor("id:composer-autocomplete-option-src/scheduler.ts");
    await app.waitUntil(() => list(app).height > clipped + 10);
    expect(list(app).y).toBeGreaterThanOrEqual(24 + 12);
    expect(near(list(app).y + list(app).height, composerTop(app) - 12)).toBe(true);
  });
});

describe("completions.test", () => {
  const ENTRY = "./Entry.tsx";
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };

  const { find, waitForCall } = callLog();

  test("/ lists commands (not skills); picking one fills it in; sending runs the command", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/");
    await app.waitFor("id:composer-autocomplete-list");
    await app.waitFor("id:composer-autocomplete-option-review");
    await app.waitFor("id:composer-autocomplete-option-init");
    // Skills are `$` mentions now: the `/` list reads only the commands.
    expect(app.count("id:composer-autocomplete-option-frontend-design")).toBe(0);
    expect(find(app, "GET", "/api/skill").length).toBe(0);
    await app.type("id:message-input", "re");
    await app.waitFor("id:composer-autocomplete-option-init", { state: "gone" });
    await app.press("id:composer-autocomplete-option-review");
    await app.waitUntil(() => app.value("id:message-input") === "/review ");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    await app.type("id:message-input", "the retry change");
    await app.keyboard.press("enter");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/command");
    expect(call.body?.name).toBe("review");
    expect(call.body?.text).toBe("the retry change");
    expect(find(app, "POST", "/api/session/ses_fx_idle/prompt").length).toBe(0);
    app.dispose();
  });

  test("the keyboard moves through the list; Enter picks; Escape closes", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/");
    await app.waitFor("id:composer-autocomplete-option-review");
    // The last row (next to the input, the app's /btw) is active; Up moves to the one above (/side),
    // an inserting client command.
    await app.keyboard.press("up");
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.value("id:message-input") === "/side ");
    expect(find(app, "POST", "/api/session/ses_fx_idle/command").length).toBe(0);
    // Escape on a lone leading command clears it.
    await app.clear("id:message-input");
    await app.type("id:message-input", "/");
    await app.waitFor("id:composer-autocomplete-list");
    await app.keyboard.press("escape");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    expect(app.value("id:message-input")).toBe("");
    // Anywhere else Escape only closes the list.
    await app.type("id:message-input", "See @sched");
    await app.waitFor("id:composer-autocomplete-list");
    await app.keyboard.press("escape");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    expect(app.value("id:message-input")).toBe("See @sched");
    app.dispose();
  });

  test("$ lists skills; picking one inserts $id and a space; the sent prompt attaches the skill at its mention", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Use $front");
    await app.waitFor("id:composer-autocomplete-option-frontend-design");
    expect(app.texts()).toContain("$frontend-design");
    expect(app.texts()).toContain("Visual design direction");
    // The `$` list reads only the skills.
    expect(find(app, "GET", "/api/command").length).toBe(0);
    await app.keyboard.press("tab");
    await app.waitUntil(() => app.value("id:message-input") === "Use $frontend-design ");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    await app.type("id:message-input", "on the header.");
    await app.keyboard.press("enter");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(call.body?.text).toBe("Use $frontend-design on the header.");
    expect(call.body?.skills).toEqual([{ id: "frontend-design", mention: { start: 4, end: 20, text: "$frontend-design" } }]);
    expect(find(app, "POST", "/api/session/ses_fx_idle/command").length).toBe(0);
    app.dispose();
  });

  test("a $ that names no skill, or sits in code, is text: no list, no attachment", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    // A bare `$` lists every skill; `$5` matches none, so the list goes (no empty row).
    await app.type("id:message-input", "Costs $");
    await app.waitFor("id:composer-autocomplete-option-frontend-design");
    await app.type("id:message-input", "5");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    expect(app.texts()).not.toContain("No commands found");
    // Inside a code span the list does not open, even before the closing backtick.
    await app.type("id:message-input", " and `echo $front");
    await app.waitUntil(() => app.value("id:message-input") === "Costs $5 and `echo $front");
    expect(app.count("id:composer-autocomplete-list")).toBe(0);
    await app.type("id:message-input", "end-design` or $HOME, US$frontend-design.");
    await app.keyboard.press("enter");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(call.body?.text).toBe("Costs $5 and `echo $frontend-design` or $HOME, US$frontend-design.");
    expect(call.body?.skills).toBeUndefined();
    app.dispose();
  });

  test("a message with no $word sends without reading the skills", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Plain words");
    await app.keyboard.press("enter");
    await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(find(app, "GET", "/api/skill").length).toBe(0);
    expect(find(app, "GET", "/api/command").length).toBe(0);
    app.dispose();
  });

  test("/ opens only at the start of the message; a / further in is text", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "see /rev");
    await app.waitUntil(() => app.value("id:message-input") === "see /rev");
    expect(app.count("id:composer-autocomplete-list")).toBe(0);
    await app.type("id:message-input", "iew now");
    await app.keyboard.press("enter");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    expect(call.body?.text).toBe("see /review now");
    expect(find(app, "GET", "/api/command").length).toBe(0);
    // Leading blank space still counts as the start.
    await app.type("id:message-input", "  /rev");
    await app.waitFor("id:composer-autocomplete-option-review");
    app.dispose();
  });

  test("a leading /name goes out as a command even when the folder has no such command", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    // The trailing space closes the `$` list, which Enter would otherwise pick from.
    await app.type("id:message-input", "/frontend-design tidy $frontend-design ");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    await app.keyboard.press("enter");
    const call = await waitForCall(app, "POST", "/api/session/ses_fx_idle/command");
    expect(call.body).toMatchObject({ name: "frontend-design", text: "tidy $frontend-design" });
    // The arguments' $mentions attach, at their place in the arguments.
    expect(call.body?.skills).toEqual([{ id: "frontend-design", mention: { start: 5, end: 21, text: "$frontend-design" } }]);
    expect(find(app, "POST", "/api/session/ses_fx_idle/prompt").length).toBe(0);
    app.dispose();
  });

  test("Escape closes the $ list and keeps the text", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "$front");
    await app.waitFor("id:composer-autocomplete-option-frontend-design");
    await app.keyboard.press("escape");
    await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
    expect(app.value("id:message-input")).toBe("$front");
    app.dispose();
  });
  describe("# issues and pull requests", () => {
    const HASH_KEY = "@hoorse:dev/composer-hash";
    const API = "https://github.com/acme/api";
    const WEB = "https://github.com/acme/web";
    const item = (repo: string, number: number, kind: "issue" | "pr", state: "open" | "draft" | "merged" | "closed", title: string) => ({
      repo,
      number,
      kind,
      state,
      title,
      url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
    });
    // As the plugin lists them: newest first.
    const ITEMS = [
      item("acme/api", 672, "issue", "open", "Retry the scheduler when a run is lost"),
      item("acme/api", 671, "pr", "open", "Fix the login redirect"),
      item("acme/api", 650, "pr", "draft", "Cache the folder scan"),
      item("acme/api", 12, "issue", "open", "Old report"),
    ];
    const TWO = [item("acme/api", 671, "pr", "open", "Fix the login redirect"), item("acme/web", 671, "issue", "open", "Redirect loops on sign-in")];
    // The numbers of a repository with hundreds of issues and pull requests (made-up titles): the open ones the list holds, and
    // older ones the plugin reads when their whole number is typed.
    const BUSY = [
      item("acme/api", 701, "pr", "open", "Split the chat lookups from the reads"),
      item("acme/api", 700, "pr", "draft", "Restart a paused plan after its payment"),
      item("acme/api", 699, "pr", "open", "Guardrails for repeating mistakes"),
      item("acme/api", 691, "issue", "open", "Move the product into one folder"),
      item("acme/api", 675, "issue", "open", "One light read library"),
    ];
    const OLDER = [item("acme/api", 70, "pr", "merged", "Confirm the CDN is unreachable"), item("acme/api", 7, "issue", "closed", "Hooks rendered twice")];
    const withHash = (fixture: object, window: object = WINDOW) => ({ ...window, storage: { [HASH_KEY]: JSON.stringify(fixture) } });
    const rpc = (app: App, method: "search" | "resolve") => find(app, "POST", `/api/rpc/opencode-improved/work.${method}`);
    const row = (id: string) => `id:composer-autocomplete-option-${id}`;
    const sent = async (app: App) => (await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt")).body?.text;

    test("# lists the open issues and pull requests; digits narrow by number; picking inserts #N; the send adds its address", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "Fix #");
      await app.waitFor(row("acme/api#672"));
      await app.waitFor(row("acme/api#12"));
      expect(app.texts()).toContain("#671");
      expect(app.texts()).toContain("Fix the login redirect");
      // One repository: no repository name on the rows. A draft says so.
      expect(app.count("id:composer-autocomplete-repo-acme/api#671")).toBe(0);
      expect(app.texts()).toContain("Draft");
      expect(rpc(app, "search")[0]?.body).toMatchObject({ input: { sessionID: "ses_fx_idle", query: "" } });
      await app.type("id:message-input", "67");
      await app.waitFor(row("acme/api#650"), { state: "gone" });
      await app.waitFor(row("acme/api#671"));
      await app.waitFor(row("acme/api#672"));
      await app.press(row("acme/api#671"));
      await app.waitUntil(() => app.value("id:message-input") === "Fix #671 ");
      await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
      await app.type("id:message-input", "please");
      await app.keyboard.press("enter");
      expect(await sent(app)).toBe(`Fix #671 (${API}/pull/671) please`);
      // A pick carries its address: nothing is looked up.
      expect(rpc(app, "resolve").length).toBe(0);
      app.dispose();
    });

    test("a # typed again after its list closed asks again", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "see #");
      await app.waitFor(row("acme/api#672"));
      expect(rpc(app, "search").length).toBe(1);
      // A space ends the mention and closes the list; deleting it opens the list on the same query again.
      await app.type("id:message-input", " ");
      await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
      await app.keyboard.press("backspace");
      await app.waitUntil(() => rpc(app, "search").length === 2);
      await app.waitFor(row("acme/api#672"));
      app.dispose();
    });

    test("a word matches the title; the keyboard picks; Escape closes the list and keeps the text", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "see #login");
      await app.waitFor(row("acme/api#671"));
      expect(app.count(row("acme/api#672"))).toBe(0);
      await app.keyboard.press("tab");
      await app.waitUntil(() => app.value("id:message-input") === "see #671 ");
      await app.type("id:message-input", "and #sched");
      await app.waitFor(row("acme/api#672"));
      await app.keyboard.press("escape");
      await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
      expect(app.value("id:message-input")).toBe("see #671 and #sched");
      app.dispose();
    });

    test("a typed #N is linked when exactly one repository has it, and the lookup is asked for it once", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "Look at #672 and #672 again, not C#12");
      await app.keyboard.press("enter");
      expect(await sent(app)).toBe(`Look at #672 (${API}/issues/672) and #672 (${API}/issues/672) again, not C#12`);
      expect(rpc(app, "resolve").length).toBe(1);
      expect(rpc(app, "resolve")[0]?.body).toMatchObject({ input: { sessionID: "ses_fx_idle", numbers: [672] } });
      app.dispose();
    });

    for (const [name, fixture] of [
      ["two repositories have it", { items: TWO, repos: 2 }],
      ["no repository has it", { items: ITEMS }],
      ["the lookup is not sure", { items: ITEMS, complete: false }],
      ["gh is not signed in", { items: ITEMS, gh: "signed-out" }],
    ] as const) {
      test(`a typed #N goes out as typed when ${name}`, async () => {
        const app = await open(ENTRY, withHash(fixture));
        await app.waitFor("id:message-input");
        await app.type("id:message-input", `Look at #${name === "no repository has it" ? 999 : name === "two repositories have it" ? 671 : 672} now`);
        await app.keyboard.press("enter");
        expect(await sent(app)).toMatch(/^Look at #\d+ now$/);
        expect(rpc(app, "resolve").length).toBe(1);
        app.dispose();
      });
    }

    test("a # that is a heading, C#, inside a word, a URL fragment or code is text: no list, no lookup", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "# Title");
      await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
      await app.keyboard.press("enter");
      expect(await sent(app)).toBe("# Title");
      app.dispose();

      const second = await open(ENTRY, withHash({ items: ITEMS }));
      await second.waitFor("id:message-input");
      await second.type("id:message-input", "C#672 a#672 `#672` https://example.com/page#672 end");
      await second.waitUntil(() => second.value("id:message-input") === "C#672 a#672 `#672` https://example.com/page#672 end");
      expect(second.count("id:composer-autocomplete-list")).toBe(0);
      await second.keyboard.press("enter");
      expect(await sent(second)).toBe("C#672 a#672 `#672` https://example.com/page#672 end");
      expect(rpc(second, "resolve").length).toBe(0);
      second.dispose();
    });

    test("with two repositories the rows name theirs; the same number picked from each keeps its own address", async () => {
      const app = await open(ENTRY, withHash({ items: TWO, repos: 2 }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "#671");
      await app.waitFor(row("acme/api#671"));
      await app.waitFor(row("acme/web#671"));
      expect(app.texts()).toContain("api");
      expect(app.texts()).toContain("web");
      await app.press(row("acme/api#671"));
      await app.waitUntil(() => app.value("id:message-input") === "#671 ");
      await app.type("id:message-input", "and #671");
      await app.waitFor(row("acme/web#671"));
      await app.press(row("acme/web#671"));
      await app.waitUntil(() => app.value("id:message-input") === "#671 and acme/web#671 ");
      await app.keyboard.press("enter");
      expect(await sent(app)).toBe(`#671 (${API}/pull/671) and acme/web#671 (${WEB}/issues/671)`);
      expect(rpc(app, "resolve").length).toBe(0);
      app.dispose();
    });

    test("without gh the list says so, and the # stays text", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS, gh: "missing" }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "#6");
      await app.waitFor("text:gh isn't installed on this host");
      expect(app.count(row("acme/api#671"))).toBe(0);
      await app.type("id:message-input", " now");
      await app.waitFor("id:composer-autocomplete-list", { state: "gone" });
      await app.keyboard.press("enter");
      expect(await sent(app)).toBe("#6 now");
      app.dispose();
    });

    test("a whole number that is merged or closed is listed first and linked; the open ones that start with it follow", async () => {
      const app = await open(ENTRY, withHash({ items: BUSY, unlisted: OLDER }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "Check #70");
      await app.waitFor(row("acme/api#70"));
      await app.waitFor(row("acme/api#701"));
      await app.waitFor(row("acme/api#700"));
      expect(app.count(row("acme/api#699"))).toBe(0);
      expect(app.texts()).toContain("Merged");
      // The whole number is the best match: it sits last, where the cursor starts.
      await app.keyboard.press("tab");
      await app.waitUntil(() => app.value("id:message-input") === "Check #70 ");
      await app.type("id:message-input", "and #7");
      await app.waitFor(row("acme/api#7"));
      expect(app.texts()).toContain("Closed");
      await app.keyboard.press("escape");
      await app.keyboard.press("enter");
      expect(await sent(app)).toBe(`Check #70 (${API}/pull/70) and #7 (${API}/issues/7)`);
      app.dispose();
    });

    test("typing on while an answer is awaited narrows the rows it shows, so Tab picks the number typed", async () => {
      const app = await open(ENTRY, withHash({ items: BUSY, unlisted: OLDER, searchDelayMs: 600 }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "see #70");
      await app.waitFor(row("acme/api#70"));
      await app.type("id:message-input", "1");
      // The answer for #701 is 0.8 s away. The rows #701 no longer names are gone now, and Tab picks #701, not #70.
      expect(app.count(row("acme/api#70"))).toBe(0);
      expect(app.count(row("acme/api#700"))).toBe(0);
      await app.keyboard.press("tab");
      await app.waitUntil(() => app.value("id:message-input") === "see #701 ");
      app.dispose();
    });

    test("a folder with no GitHub repository and a number nobody has say so", async () => {
      const none = await open(ENTRY, withHash({ items: [], repos: 0 }));
      await none.waitFor("id:message-input");
      await none.type("id:message-input", "#");
      await none.waitFor("text:No GitHub repository in this folder");
      none.dispose();
      const app = await open(ENTRY, withHash({ items: ITEMS }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "#999");
      await app.waitFor("text:No issue or pull request with that number");
      app.dispose();
    });

    test("an older plugin's unknown work.search shows one update line, and a second # does not ask again", async () => {
      const app = await open(ENTRY, withHash({ items: ITEMS, oldPlugin: true }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "Fix #");
      await app.waitFor("text:Update Hoorse on this host to use this feature.");
      expect(app.texts()).not.toContain("Unknown RPC method: opencode-improved.work.search");
      expect(rpc(app, "search").length).toBe(1);
      await app.clear("id:message-input");
      await app.waitFor("id:composer-autocomplete", { state: "gone" });
      await app.type("id:message-input", "#");
      await app.waitFor("text:Update Hoorse on this host to use this feature.");
      expect(rpc(app, "search").length).toBe(1);
      app.dispose();
    });

    test("on a phone the rows are 44 pt tall and a tap picks", async () => {
      const app = await open(ENTRY, withHash({ items: TWO, repos: 2 }, { platform: "android", width: 412, height: 915, safeArea: { top: 24, bottom: 24 } }));
      await app.waitFor("id:message-input");
      await app.type("id:message-input", "#6");
      await app.waitFor(row("acme/api#671"));
      expect(app.layout(row("acme/api#671"))!.height).toBeGreaterThanOrEqual(44);
      expect(app.layout(row("acme/web#671"))!.height).toBeGreaterThanOrEqual(44);
      await app.press(row("acme/web#671"));
      await app.waitUntil(() => app.value("id:message-input") === "#671 ");
      app.dispose();
    });
  });
  test("@ searches the session's files; picking one inserts its path and attaches it", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Look at @sched");
    await app.waitFor("id:composer-autocomplete-option-src/scheduler.ts");
    const search = await waitForCall(app, "GET", "/api/fs/find");
    expect(search.query?.query).toBe("sched");
    await app.press("id:composer-autocomplete-option-src/scheduler.ts");
    await app.waitUntil(() => (app.value("id:message-input") ?? "").includes("src/scheduler.ts"));
    expect(app.value("id:message-input")?.startsWith("Look at ")).toBe(true);
    await app.waitFor("id:composer-file-attachment-pill");
    await app.keyboard.press("enter");
    const prompt = await waitForCall(app, "POST", "/api/session/ses_fx_idle/prompt");
    // Read through the folder service (folderDrop) and inlined for small files.
    const files = prompt.body?.files as { name?: string; uri?: string }[] | undefined;
    expect(files?.some((file) => file.name === "src/scheduler.ts" && file.uri?.startsWith("data:"))).toBe(true);
    app.dispose();
  });

  test("@ when the folder search fails says why instead of 'no files', and the next query searches again", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-refuse-once": "/api/fs/find" } });
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "Look at @sched");
    await app.waitFor("text:The host refused this request.");
    expect(app.count("id:composer-autocomplete-option-src/scheduler.ts")).toBe(0);
    // A query nothing matches reads as that, not as the failure before it.
    await app.type("id:message-input", "x");
    await app.waitFor("text:No files or directories found");
    expect(app.shows("text:The host refused this request.")).toBe(false);
    await app.keyboard.press("backspace");
    await app.waitFor("id:composer-autocomplete-option-src/scheduler.ts");
    app.dispose();
  });

  // At a large UI size a row is taller than the 36 pt the list's reveal assumed, so the last row (and then the
  // highlight moving up) must still be found whole inside the list: the reveal measures the row, it does not model it.
  test("at UI size 21 the highlighted command row is revealed whole when the list opens and as it moves", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:app-settings": JSON.stringify({ uiBaseFontSize: 21 }) } });
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/");
    await app.waitFor("id:composer-autocomplete-option-btw");
    const whole = (id: string) => {
      const list = app.layout("id:composer-autocomplete-list");
      const row = app.layout("id:composer-autocomplete-option-" + id);
      return Boolean(list && row && row.y >= list.y && row.y + row.height <= list.y + list.height + 1);
    };
    await app.waitUntil(() => whole("btw"));
    await app.keyboard.press("up");
    await app.waitUntil(() => whole("side"));
    app.dispose();
  });
});

describe("client-commands.test", () => {
  const ENTRY = "./Entry.tsx";
  const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
  const ERROR = "id:composer-send-error";

  const { calls, find } = callLog();

  const rpc = (app: App, method: string) => calls(app).filter((call) => call.method === "POST" && call.path === `/api/rpc/opencode-improved/${method}`);
  const compactions = (app: App, session = "ses_fx_idle") =>
    calls(app).filter((call) => call.method === "POST" && call.path === `/api/session/${session}/compact`);
  const prompts = (app: App) => calls(app).filter((call) => call.method === "POST" && /\/(prompt|command)$/.test(call.path));
  const option = (name: string) => `id:composer-autocomplete-option-${name}`;
  // OpenCode's own /btw prompt frames the question: session.generate keeps the session's tools, so a
  // model told nothing answers with a tool call (or reasoning alone) and no text.
  const BTW_INSTRUCTION =
    "The user is asking a quick side question about the conversation so far.\n\n" +
    "Answer directly and concisely in markdown from what you already know.\n\n" +
    "Do not call any tools and do not take any actions.";

  /** Types the text with a trailing space (the slash list closes after it) and presses Enter. */
  async function submit(app: App, text: string) {
    await app.type("id:message-input", `${text} `);
    await app.keyboard.press("enter");
  }

  test("the slash list offers the app's commands first; aliases match", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/");
    await app.waitFor(option("btw"));
    for (const name of ["side", "account", "exit", "clear", "compact", "review", "init"]) expect(app.count(option(name))).toBe(1);
    // Drawn above the input with the list reversed (best match last): the app's commands, listed
    // first, sit next to the input, under the folder's.
    expect(app.layout(option("btw"))!.y > app.layout(option("review"))!.y).toBe(true);
    expect(app.texts()).toContain("Archive this agent and start a fresh draft");
    await app.type("id:message-input", "q");
    await app.waitUntil(() => app.count(option("btw")) === 0);
    expect(app.count(option("exit"))).toBe(1);
    app.dispose();
  });

  test("/account explains account selection and clears the draft; nothing goes to the agent", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await submit(app, "/account");
    await app.waitFor(ERROR);
    expect(app.texts()).toContain("Account selection is not available for this provider.");
    expect(app.value("id:message-input")).toBe("");
    expect(prompts(app).length).toBe(0);
    app.dispose();
  });

  test("/btw needs a question; /side takes no arguments", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await submit(app, "/btw");
    await app.waitFor(ERROR);
    expect(app.texts()).toContain("Use /btw <question>");
    expect(app.value("id:message-input")).toBe("/btw ");
    await app.clear("id:message-input");
    await submit(app, "/side now");
    await app.waitUntil(() => app.texts().includes("Side chat takes no arguments; use /side"));
    expect(prompts(app).length).toBe(0);
    app.dispose();
  });

  test("/btw asks the session's model once (session.generate) and opens the side question tab; Send to main chat", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await submit(app, "/btw why is the sky blue?");
    await app.waitUntil(() => calls(app).some((call) => call.method === "POST" && /\/generate$/.test(call.path)));
    const call = calls(app).find((item) => /\/generate$/.test(item.path))!;
    expect(call.path).toBe("/api/session/ses_fx_idle/generate");
    expect(call.body).toMatchObject({ prompt: `${BTW_INSTRUCTION}\n\nwhy is the sky blue?` });
    await app.waitUntil(() => app.value("id:message-input") === "");
    expect(prompts(app).length).toBe(0);
    await app.waitFor("id:side-session-panel");
    await app.waitFor("id:side-answer");
    await app.waitUntil(() => app.texts().some((text) => text.includes("An answer to:")));
    expect(app.texts().join("\n")).toContain("Do not call any tools and do not take any actions.");
    expect(app.texts()).toContain("Discarded when closed");
    await app.press("id:side-send-to-main");
    await app.waitUntil(() => (app.value("id:message-input") ?? "").includes("An answer to:"));
    expect((app.value("id:message-input") ?? "").startsWith("From Side question")).toBe(true);
    expect((app.value("id:message-input") ?? "").startsWith("From Side question\n\nwhy is the sky blue?\n\n")).toBe(true);
    await app.press("id:side-copy");
    await app.waitUntil(() => (app.clipboard() ?? "").includes("An answer to:"));
    expect(app.clipboard()).not.toContain("From Side question");
    app.dispose();
  });

  test("/btw with no answer text says so and Retry asks again", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-btw": JSON.stringify(["empty"]) } });
    await app.waitFor("id:message-input");
    await submit(app, "/btw are the gateway providers running correctly?");
    await app.waitFor("id:side-session-panel");
    // OpenCode answered 200 with text "": the panel says so instead of sitting blank under the question.
    await app.waitFor("text:No answer came back.");
    await app.waitFor("id:side-retry");
    expect(app.count("id:side-answer")).toBe(0);
    expect(find(app, "POST", "/api/session/ses_fx_idle/generate").length).toBe(1);

    await app.press("id:side-retry");
    await app.waitFor("id:side-answer");
    await app.waitUntil(() => app.texts().some((text) => text.includes("An answer to:")));
    expect(app.count("id:side-retry")).toBe(0);
    expect(app.texts()).not.toContain("No answer came back.");
    await app.waitUntil(() => find(app, "POST", "/api/session/ses_fx_idle/generate").length === 2);
    expect(find(app, "POST", "/api/session/ses_fx_idle/generate")[1]?.body).toMatchObject({
      prompt: `${BTW_INSTRUCTION}\n\nare the gateway providers running correctly?`,
    });
    app.dispose();
  });

  test("/btw failure shows the error message and Retry asks again", async () => {
    const message = "Model muse-ember-1.1-free has been deprecated. Use muse-ember-1.1 instead.";
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-btw": JSON.stringify([{ error: message }]) } });
    await app.waitFor("id:message-input");
    await submit(app, "/btw are the gateway providers running correctly?");
    await app.waitFor("id:side-session-panel");
    await app.waitFor(`text:${message}`);
    await app.waitFor("id:side-retry");
    expect(app.count("id:side-answer")).toBe(0);

    await app.press("id:side-retry");
    await app.waitFor("id:side-answer");
    await app.waitUntil(() => app.texts().some((text) => text.includes("An answer to:")));
    expect(app.count("id:side-retry")).toBe(0);
    expect(app.texts().some((text) => text.includes("has been deprecated"))).toBe(false);
    await app.waitUntil(() => find(app, "POST", "/api/session/ses_fx_idle/generate").length === 2);
    app.dispose();
  });

  test("/side forks the session into a Side chat tab", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await submit(app, "/side");
    await app.waitUntil(() => calls(app).some((call) => call.method === "POST" && call.path === "/api/session/ses_fx_idle/fork"));
    await app.waitUntil(() => app.value("id:message-input") === "");
    expect(app.count(ERROR)).toBe(0);
    app.dispose();
  });

  test("choosing /exit in the list archives the agent at once (nothing is inserted)", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/ex");
    await app.waitFor(option("exit"));
    await app.press(option("exit"));
    await app.waitUntil(() => rpc(app, "sessions.archive").length > 0);
    expect(rpc(app, "sessions.inspect_archive")[0]?.body).toMatchObject({ input: { sessionID: "ses_fx_idle" } });
    expect(rpc(app, "sessions.archive")[0]?.body).toMatchObject({ input: { sessionID: "ses_fx_idle" } });
    expect(app.value("id:message-input")).toBe("");
    app.dispose();
  });

  test("/clear archives the agent and opens a fresh draft in its project with its model", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await submit(app, "/clear");
    await app.waitFor("id:new-workspace-screen");
    await app.waitUntil(() => rpc(app, "sessions.archive").length > 0);
    expect(rpc(app, "sessions.archive")[0]?.body).toMatchObject({ input: { sessionID: "ses_fx_idle" } });
    expect(app.texts()).toContain("Claude Sonnet 5.5");
    app.dispose();
  });

  test("a native command with arguments is not a client command: /exit now goes to the agent", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await submit(app, "/exit now");
    await app.waitUntil(() => prompts(app).length > 0);
    expect(rpc(app, "sessions.archive").length).toBe(0);
    app.dispose();
  });

  test("choosing /compact in the list compacts the session at once and clears the draft", async () => {
    const app = await open(ENTRY, WINDOW);
    await app.waitFor("id:message-input");
    await app.type("id:message-input", "/comp");
    await app.waitFor(option("compact"));
    expect(app.texts()).toContain("Compact the session's context");
    await app.press(option("compact"));
    await app.waitUntil(() => compactions(app).length === 1);
    expect(compactions(app)[0]!.body).toEqual({});
    await app.waitUntil(() => app.value("id:message-input") === "");
    expect(prompts(app).length).toBe(0);
    // Idle: it starts now, so no note.
    expect(app.texts()).not.toContain("Compaction starts when this turn ends");
    app.dispose();
  });

  test("/compact sent mid-turn: OpenCode holds it, and a toast says it starts when the turn ends", async () => {
    const app = await open(ENTRY, { ...WINDOW, storage: { "@hoorse:dev/composer-route": "session:ses_fx_working" } });
    await app.waitFor("id:message-input");
    await submit(app, "/compact");
    await app.waitUntil(() => compactions(app, "ses_fx_working").length === 1);
    await app.waitFor("text:Compaction starts when this turn ends");
    await app.waitUntil(() => app.value("id:message-input") === "");
    expect(prompts(app).length).toBe(0);
    app.dispose();
  });
});
