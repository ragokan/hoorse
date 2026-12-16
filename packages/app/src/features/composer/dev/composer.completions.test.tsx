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
