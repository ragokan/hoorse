// sessionAgentControls held pick: the shown-selection rule for the session controls.
// This composer's in-flight pick stays shown over an external switch; the first time the
// session shows the pick it settles (sticky), and after that the session's value wins.
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { newSessionAgentControls, sessionAgentControls } from "./controls";
import type { DraftSelection } from "./draft";
import { DEFAULT_PERMISSION_RULES } from "./logic/agent-controls";

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function heldSession() {
  const info = signal<Record<string, unknown>>({
    id: "ses_x",
    agent: "build",
    model: { providerID: "p", id: "alpha" },
    location: { directory: "/repo" },
  });
  let settle: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const host = {
    session: () => info(),
    catalog: () => null,
    setModel: async () => pending,
    setAgent: async () => pending,
    setPermissions: async () => {},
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
  return { info, controls, settle };
}

test("an in-flight model pick stays shown over an external switch, then settles sticky", async () => {
  const { info, controls, settle } = heldSession();
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "alpha" });

  controls.model.selectModel({ providerID: "p", id: "gamma" } as never);
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "gamma" });

  // Another client switches the session while the pick is in flight: the pick stays shown,
  // and only the picked part is held (the agent follows the session).
  info.set({ ...info(), agent: "reviewer", model: { providerID: "q", id: "beta" } });
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "gamma" });
  expect(controls.model.selectedAgent()).toBe("reviewer");

  // The session shows the pick: it settles, sticky — a later external switch wins even
  // though the pick's own request has not resolved yet.
  info.set({ ...info(), model: { providerID: "p", id: "gamma" } });
  await until(() => controls.model.selectedModel()?.id === "gamma", "the settled pick");
  info.set({ ...info(), model: { providerID: "q", id: "beta" } });
  expect(controls.model.selectedModel()).toEqual({ providerID: "q", id: "beta" });
  settle();
});

test("an in-flight agent pick stays shown over an external switch", async () => {
  const { info, controls, settle } = heldSession();
  controls.model.selectAgent("planner");
  expect(controls.model.selectedAgent()).toBe("planner");
  info.set({ ...info(), agent: "reviewer" });
  expect(controls.model.selectedAgent()).toBe("planner");
  info.set({ ...info(), agent: "planner" });
  await until(() => controls.model.selectedAgent() === "planner", "the settled agent pick");
  info.set({ ...info(), agent: "reviewer" });
  expect(controls.model.selectedAgent()).toBe("reviewer");
  settle();
});
test("a pick asks the host for exactly that model, agent or effort, and nothing while the controls are disabled", async () => {
  const info = signal<Record<string, unknown>>({ id: "ses_x", agent: "build", model: { providerID: "p", id: "alpha" }, location: { directory: "/repo" } });
  const sent: unknown[][] = [];
  const disabled = signal(false);
  const host = {
    session: () => info(),
    catalog: () => null,
    setModel: async (...args: unknown[]) => void sent.push(["model", ...args]),
    setAgent: async (...args: unknown[]) => void sent.push(["agent", ...args]),
    setPermissions: async () => {},
    refreshSessionNow: async (...args: unknown[]) => void sent.push(["refresh", ...args]),
  } as never;
  const { model } = sessionAgentControls({ host: () => host, sessionId: "ses_x", disabled, onError: (message) => { throw new Error(message); } });
  model.selectAgent("planner");
  await until(() => sent.length === 2, "the agent switch and its re-read");
  model.selectModel({ providerID: "p", id: "gamma" } as never);
  await until(() => sent.length === 4, "the model switch and its re-read");
  model.selectEffort("high");
  await until(() => sent.length === 6, "the effort switch and its re-read");
  expect(sent).toEqual([
    ["agent", "ses_x", "planner"],
    ["refresh", "ses_x"],
    ["model", "ses_x", { providerID: "p", id: "gamma" }],
    ["refresh", "ses_x"],
    // The effort goes to the model the session shows (the gamma pick has settled and the session still shows alpha).
    ["model", "ses_x", { providerID: "p", id: "alpha", variant: "high" }],
    ["refresh", "ses_x"],
  ]);
  disabled.set(true);
  model.selectAgent("reviewer");
  model.selectModel({ providerID: "p", id: "delta" } as never);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent.length).toBe(6);
});

// A held pick clears when its switch settles without the session showing it: the hold
// ends when the switch settles, even if the session never shows the pick — the session's
// own selection is the truth from then on.
test("a held pick clears when its switch resolves without the session showing it", async () => {
  const { controls, settle } = heldSession();
  controls.model.selectAgent("planner");
  expect(controls.model.selectedAgent()).toBe("planner");
  settle();
  await until(() => controls.model.selectedAgent() === "build", "the hold cleared on settle");
  expect(controls.model.selectedAgent()).toBe("build");
});

test("a rejected model switch clears the held pick and reports the error", async () => {
  const info = signal<Record<string, unknown>>({
    id: "ses_x",
    agent: "build",
    model: { providerID: "p", id: "alpha" },
    location: { directory: "/repo" },
  });
  const errors: string[] = [];
  const host = {
    session: () => info(),
    catalog: () => null,
    setModel: async () => {
      throw new Error("switch refused");
    },
    setAgent: async () => {},
    setPermissions: async () => {},
    refreshSessionNow: async () => {},
  } as never;
  const controls = sessionAgentControls({
    host: () => host,
    sessionId: "ses_x",
    disabled: () => false,
    onError: (message) => {
      errors.push(message);
    },
  });
  controls.model.selectModel({ providerID: "p", id: "gamma" } as never);
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "gamma" });
  await until(() => errors.length === 1, "the reported error");
  expect(errors).toEqual(["switch refused"]);
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "alpha" });
});
// The switch POST answers before the session.model.selected event arrives: clearing the hold
// on the response alone flickers new -> old -> new. The session is re-read inside the
// held action (after the mutate) and only then does the hold clear.
test("a pick does not flicker when the switch response beats the session event", async () => {
  const info = signal<Record<string, unknown>>({
    id: "ses_x",
    agent: "build",
    model: { providerID: "p", id: "alpha" },
    location: { directory: "/repo" },
  });
  const order: string[] = [];
  let serverModel: Record<string, unknown> = { providerID: "p", id: "alpha" };
  let respondPost: () => void = () => {};
  const postGate = new Promise<void>((resolve) => {
    respondPost = resolve;
  });
  const host = {
    session: () => info(),
    catalog: () => null,
    setModel: async (_id: string, model: Record<string, unknown>) => {
      order.push("post");
      serverModel = model;
      await postGate;
    },
    setAgent: async () => {},
    setPermissions: async () => {},
    refreshSessionNow: async () => {
      order.push("refresh");
      info.set({ ...info(), model: serverModel });
    },
  } as never;
  const controls = sessionAgentControls({
    host: () => host,
    sessionId: "ses_x",
    disabled: () => false,
    onError: (message) => {
      throw new Error(message);
    },
  });
  controls.model.selectModel({ providerID: "p", id: "gamma" } as never);
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "gamma" });

  // The HTTP response lands; the session record this client holds still shows alpha (the
  // event has not arrived). The held action must re-read before the hold may clear.
  respondPost();
  for (let tick = 0; tick < 10; tick++) await new Promise((resolve) => setTimeout(resolve, 0));
  expect(order).toEqual(["post", "refresh"]);
  expect(controls.model.selectedModel()).toEqual({ providerID: "p", id: "gamma" });
});
// resolveAvailableModel in the launcher: a saved alias or retired
// model is shown and created as the model that will actually run, thinking resolved; Create
// carries the catalog read's verification time so it does not re-read the catalog first.
test("the launcher resolves a stale saved model for display and verifies it at Create", async () => {
  const verifiedAt = Date.now();
  const catalog = {
    agents: () => [{ id: "build", name: "build", mode: "primary" }],
    models: () => [
      { providerID: "anthropic", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", enabled: true, variants: [{ id: "low" }, { id: "high" }] },
      { providerID: "anthropic", id: "claude-opus-5-5", name: "Claude Opus 5.5", family: "claude-opus", enabled: true, variants: [{ id: "low" }, { id: "high" }, { id: "max" }] },
      { providerID: "openai", id: "gpt-legacy", name: "GPT Legacy", enabled: true, status: "deprecated", variants: [] },
    ],
    providers: () => [
      { id: "anthropic", name: "Anthropic" },
      { id: "openai", name: "OpenAI" },
    ],
    state: () => "ready" as const,
    error: () => null,
    defaultModel: () => ({ providerID: "anthropic", id: "claude-sonnet-5-5" }),
    modelsVerifiedAt: () => verifiedAt,
    refresh: async () => {},
  };
  const host = { catalog: () => catalog } as never;
  const controlsFor = (model: unknown) =>
    newSessionAgentControls({
      host: () => host,
      directory: () => "/repo",
      disabled: () => false,
      selection: () => ({ hostId: "h", agent: "build", model: model as never }),
      onSelectionChange: () => {},
    });

  // An alias the host no longer lists under that id resolves to the host's full model.
  const aliased = controlsFor({ providerID: "anthropic", id: "opus" });
  expect(aliased.model.selectedModel()).toEqual({ providerID: "anthropic", id: "claude-opus-5-5", variant: "high" });
  expect(aliased.model.modelLabel()).toBe("Claude Opus 5.5");
  expect(aliased.choice().model).toEqual({ providerID: "anthropic", id: "claude-opus-5-5", variant: "high" });
  expect(aliased.choice().modelVerifiedAt).toBe(verifiedAt);

  // A retired model resolves to the host default, never shown or sent as itself.
  const retired = controlsFor({ providerID: "openai", id: "gpt-legacy" });
  expect(retired.model.selectedModel()?.id).toBe("claude-sonnet-5-5");
  expect(retired.choice().model?.id).toBe("claude-sonnet-5-5");
});

// A remembered model the host's catalog no longer lists at all (its provider was removed from
// the host config) resolves to a selectable model as soon as the catalog read lands, even
// before the host's own default has been read, and when that default is itself retired: the
// picker and Create must never keep showing or sending the dead reference.
test("the launcher drops a remembered model absent from the catalog, whatever the default read", async () => {
  const models = () => [
    { providerID: "opendesign", id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", enabled: true, variants: [] },
    { providerID: "opendesign", id: "muse-ember-1.1", name: "Muse Ember 1.1", enabled: true, variants: [] },
    { providerID: "claude-agent", id: "claude-opus-5-5", name: "Claude Opus 5.5", enabled: true, status: "deprecated", variants: [] },
  ];
  const controlsFor = (defaultModel: unknown) =>
    newSessionAgentControls({
      host: () =>
        ({
          catalog: () => ({
            agents: () => [{ id: "build", name: "build", mode: "primary" }],
            models,
            providers: () => [
              { id: "opendesign", name: "OpenDesign" },
              { id: "claude-agent", name: "Claude Agent" },
              { id: "openai", name: "OpenAI" },
            ],
            state: () => "ready" as const,
            error: () => null,
            defaultModel: () => defaultModel,
            modelsVerifiedAt: () => Date.now(),
            refresh: async () => {},
          }),
        }) as never,
      directory: () => "/repo",
      disabled: () => false,
      selection: () => ({ hostId: "h", agent: "build", model: { providerID: "openai", id: "gpt-6.2-sol" } as never }),
      onSelectionChange: () => {},
    });
  for (const defaultModel of [undefined, { providerID: "claude-agent", id: "claude-opus-5-5" }]) {
    const controls = controlsFor(defaultModel);
    expect(controls.model.selectedModel()).toEqual({ providerID: "opendesign", id: "deepseek-v4.1-flash" });
    expect(controls.choice().model).toEqual({ providerID: "opendesign", id: "deepseek-v4.1-flash" });
  }
});
test("the effort and mode shortcuts step to the next level and the next mode, in a session and in a new session", () => {
  const opus = { providerID: "anthropic", id: "claude-opus-5-5", variant: "high" };
  const catalog = {
    agents: () => [{ id: "build", name: "build", mode: "primary" }],
    models: () => [{ ...opus, name: "Claude Opus 5.5", enabled: true, variants: [{ id: "low" }, { id: "high" }, { id: "max" }] }],
    providers: () => [{ id: "anthropic", name: "Anthropic" }],
    state: () => "ready" as const,
    error: () => null,
    defaultModel: () => opus,
    modelsVerifiedAt: () => Date.now(),
    refresh: async () => {},
  };
  const ask = [{ action: "*", resource: "*", effect: "ask" }];

  const choice = signal<DraftSelection>({ hostId: "h", agent: "build", model: opus as never });
  const fresh = newSessionAgentControls({
    host: () => ({ catalog: () => catalog }) as never,
    directory: () => "/repo",
    disabled: () => false,
    selection: () => choice(),
    onSelectionChange: (next) => choice.set({ hostId: "h", ...next }),
  });
  const levels: Array<string | undefined> = [];
  for (let step = 0; step < 3; step++) {
    fresh.cycleEffort();
    levels.push(choice().model?.variant);
  }
  expect(levels).toEqual(["max", "low", "high"]);
  fresh.cycleMode();
  expect(choice().permissions).toEqual(ask);
  fresh.cycleMode();
  expect(choice().permissions).toEqual(DEFAULT_PERMISSION_RULES);

  const calls: unknown[][] = [];
  const session = signal<Record<string, unknown>>({ id: "ses_x", agent: "build", model: opus, location: { directory: "/repo" } });
  const live = sessionAgentControls({
    host: () =>
      ({
        session: () => session(),
        catalog: () => catalog,
        setModel: async (_id: string, model: unknown) => void calls.push(["model", model]),
        setAgent: async () => {},
        setPermissions: async (_id: string, rules: unknown) => void calls.push(["rules", rules]),
        refreshSessionNow: async () => {},
      }) as never,
    sessionId: "ses_x",
    disabled: () => false,
    onError: (message) => {
      throw new Error(message);
    },
  });
  live.cycleEffort();
  live.cycleMode();
  expect(calls).toEqual([
    ["model", { ...opus, variant: "max" }],
    ["rules", ask],
  ]);
});

test("the model picker opens unless the controls are disabled, and always closes", () => {
  const disabled = signal(false);
  const controls = newSessionAgentControls({
    host: () => undefined,
    directory: () => null,
    disabled: () => disabled(),
    selection: () => undefined,
    onSelectionChange: () => {},
  });
  controls.model.setModelPickerOpen(true);
  expect(controls.model.modelPickerOpen()).toBe(true);
  disabled.set(true);
  controls.model.setModelPickerOpen(false);
  expect(controls.model.modelPickerOpen()).toBe(false);
  controls.model.setModelPickerOpen(true);
  expect(controls.model.modelPickerOpen()).toBe(false);
});

// The host's catalog is one signal that every session's event writes. A toolbar that reads its session through a plain
// function starts over, and rebuilds its pills and its menus' options, for every one of them, whichever session it
// came from.
test("an update to another session leaves the shown selection as it was, so nothing that reads it runs again", async () => {
  const catalog = signal(0);
  const record = { id: "ses_x", agent: "build", model: { providerID: "p", id: "alpha" }, location: { directory: "/repo" } };
  const host = {
    session: () => {
      catalog();
      return record;
    },
    catalog: () => null,
    setModel: async () => {},
    setAgent: async () => {},
    setPermissions: async () => {},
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
  let runs = 0;
  effect(() => {
    runs++;
    controls.model.selectedModel();
    controls.model.selectedAgent();
    controls.model.modelLabel();
    controls.model.thinking();
    controls.model.permission();
  });
  expect(runs).toBe(1);
  catalog.set(1);
  catalog.set(2);
  await until(() => catalog() === 2, "the catalog's writes");
  expect(runs).toBe(1);
});

// A send right after a pick: the session does not show the pick yet, so what goes to the host before the prompt
// must be the shown model, never the session's old one, and it must have gone before the prompt does.
test("a send right after a model pick asks for the picked model, not the session's old one", async () => {
  const model = (id: string, variants: string[]) => ({ providerID: "p", id, name: id, variants: variants.map((v) => ({ id: v })) });
  const models = [model("opus", ["low", "high"]), model("sonnet", ["low", "medium"]), model("plain", [])];
  const catalog = {
    agents: () => [{ id: "build", name: "build", mode: "primary" }],
    models: () => models,
    providers: () => [],
    state: () => "ready",
    error: () => null,
    defaultModel: () => null,
  };
  for (const pick of [{ providerID: "p", id: "sonnet", variant: "low" }, { providerID: "p", id: "plain" }]) {
    const sent: unknown[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const info = { id: "ses_x", agent: "build", model: { providerID: "p", id: "opus", variant: "high" }, permissions: DEFAULT_PERMISSION_RULES, location: { directory: "/repo" } };
    const host = {
      // The selected event has not arrived: the session still shows the old model.
      session: () => info,
      catalog: () => catalog,
      setModel: (_id: string, ref: unknown) => {
        sent.push(ref);
        return held;
      },
      setAgent: async () => {},
      setPermissions: async () => {},
      refreshSessionNow: async () => {},
    } as never;
    const controls = sessionAgentControls({ host: () => host, sessionId: "ses_x", disabled: () => false, onError: (message) => { throw new Error(message); } });
    controls.model.selectModel(pick as never);
    let applied = false;
    const applying = controls.applyShownSelection().then(() => {
      applied = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The pick's own request and the one the send waits for, both for the picked model.
    expect(sent).toEqual([pick, pick]);
    expect(applied).toBe(false);
    release();
    await applying;
  }
});
