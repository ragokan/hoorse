import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOST_POOL_URL,
  IMAGE_MODEL,
  TRUSTME_OPENCODE_LABEL,
  TRUSTME_OPENCODE_PORT,
  instanceEnvironment,
  instanceFiles,
  instancePaths,
  openCodeConfig,
  readImageProvider,
  GEMINI_AI_PROVIDER,
  readNeonProvider,
  writeInstance,
} from "./config";

const options = {
  root: "/srv/fixture/.trustme",
  checkout: "/srv/fixture/.trustme/hoorse",
  ocPlugin: "/srv/fixture/.trustme/hoorse/packages/oc-plugin",
  opencode: "/srv/fixture/.trustme/opencode/bin/opencode",
  path: "/usr/bin:/bin",
  password: "fixture-password",
};

test("the service's environment puts every OpenCode root inside the instance and never owns a pool", () => {
  const env = instanceEnvironment(options);
  for (const key of [
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "OPENCODE_CONFIG_DIR",
    "OPENCODE_DB",
  ]) {
    expect([key, env[key].startsWith(`${options.root}/`)]).toEqual([key, true]);
  }
  expect(env.OPENCODE_CONFIG_DIR).toBe(join(env.XDG_CONFIG_HOME, "opencode"));
  expect(env.OPENCODE_IMPROVED_CC_PROXY_OWNER).toBe("0");
  expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
  expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
  expect(Object.values(env).some((value) => value.includes(".cc-proxy"))).toBe(false);
});

test("opencode.json loads opencode-improved and Trustme's plugin from local paths, with the instance's cc-proxy root and no cross-session tools", () => {
  const config = openCodeConfig(options);
  expect(config.plugins).toEqual([
    {
      package: options.ocPlugin,
      options: { ccProxyRoot: instancePaths(options.root).ccProxyRoot },
    },
    {
      package: join(options.checkout, "trustme", "opencode-plugin"),
      options: { root: options.root },
    },
    "-opencode.tool.cross-session",
    "-opencode.tools",
  ]);
  expect(config.experimental.subagent_depth).toBe(1);
  // Plugins come from local checkouts only: nothing is fetched by URL.
  expect(JSON.stringify(config)).not.toMatch(/https?:|git\+|github/);
});

test("the instance wires image generation to the image model and only denies in its own rules", () => {
  const config = openCodeConfig(options);
  expect(config.experimental).toEqual({
    todo: true,
    image_generate: { model: IMAGE_MODEL },
    subagent_depth: 1,
  });
  expect(IMAGE_MODEL).toBe("aigateway/mai-image-2.7");
  // They come after each agent's own, so an allow or ask here would undo what its settings turned off.
  expect(config.permissions.map((rule) => rule.effect)).toEqual(["deny", "deny", "deny", "deny"]);
  // Acting for a person asks whatever a rule allows, and a command runs only in an agent's computer.
  expect(config.policies.map((policy) => policy.resource)).toEqual([
    "gmail_send_draft:*",
    "gmail_send_message:*",
    "calendar_create_event:*",
  ]);
  expect(config.shell).toBe(join(options.checkout, "trustme", "opencode-plugin", "bin", "sh"));
  expect(config.providers).toBeUndefined();
  // Only Claude and Gemini AI serve chat models.
  expect(config.enabled_providers).toEqual(["claude-agent", "google"]);
});

test("Gemini AI is OpenCode's own Google provider with the host's key, beside the image provider", () => {
  const config = openCodeConfig({
    ...options,
    neon: { apiKey: "fixture-neon-key" },
    imageProvider: { baseURL: "https://image.example.test/openai/v1", apiKey: "fixture-image-key" },
  });
  expect(config.enabled_providers).toEqual(["claude-agent", "google", "aigateway"]);
  expect(config.providers?.google).toEqual({
    ...GEMINI_AI_PROVIDER,
    settings: { apiKey: "fixture-neon-key" },
  });
  expect(Object.keys(config.providers ?? {})).toEqual(["google", "aigateway"]);
});

test("readNeonProvider reads the host's google entry and refuses one without a key", async () => {
  const root = await mkdtemp(join(tmpdir(), "trustme-neon-"));
  try {
    expect(readNeonProvider(root)).toBeUndefined();
    await Bun.write(join(root, "providers.json"), JSON.stringify({ google: { apiKey: "k" } }));
    expect(readNeonProvider(root)).toEqual({ apiKey: "k" });
    await Bun.write(join(root, "providers.json"), JSON.stringify({ google: {} }));
    expect(() => readNeonProvider(root)).toThrow(/google needs apiKey/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("plugin options carry the browser person, Ardia paths, and host image provider settings", () => {
  const configured = {
    ...options,
    browserPerson: "alex",
    ardiaBinary: "/srv/fixture/.local/bin/ardia",
    ardiaHome: "/srv/fixture",
    imageProvider: {
      baseURL: "https://image.example.test/openai/v1",
      apiKey: "fixture-image-key",
      model: "fixture-image-deployment",
    },
  };
  const config = openCodeConfig(configured);
  expect(config.plugins[1]).toHaveProperty("options", {
    root: options.root,
    browserPerson: "alex",
    ardiaBinary: "/srv/fixture/.local/bin/ardia",
    ardiaHome: "/srv/fixture",
    imageProvider: "aigateway",
  });
  expect(config.experimental.image_generate.model).toBe("aigateway/fixture-image-deployment");
  expect(Object.keys(config.providers?.aigateway?.models ?? {})).toEqual([
    "fixture-image-deployment",
    "gpt-image-2.6-sunburst",
  ]);
  // A host's own model gets no gateway name it didn't give.
  expect(config.providers?.aigateway?.models?.["fixture-image-deployment"]).not.toHaveProperty(
    "modelID",
  );
  expect(
    openCodeConfig({ ...configured, imageModel: "aigateway/custom" }).experimental.image_generate
      .model,
  ).toBe("aigateway/custom");
});

test("new images use MAI-Image 2.7 and edits GPT Image 2.6 Sunburst, both through the gateway's OpenAI-compatible images package", () => {
  const config = openCodeConfig({
    ...options,
    imageProvider: {
      baseURL: "http://gateway.example.test/v1",
      apiKey: "fixture-image-key",
    },
  });
  expect(config.experimental.image_generate.model).toBe("aigateway/mai-image-2.7");
  const provider = config.providers?.aigateway;
  expect(provider?.package).toBe("@opencode/ai/providers/openai-compatible/images");
  expect(provider?.name).toBe("AI Gateway");
  expect(provider?.settings).toEqual({
    baseURL: "http://gateway.example.test/v1",
    apiKey: "fixture-image-key",
  });
  // The gateway matches model names case-sensitively: MAI is "MAI-Image-2.7" there, so the default sends that name. MAI
  // refuses response_format (null leaves it out) and takes no image, so OpenCode sends an edit to the model that takes one.
  expect(provider?.models).toEqual({
    "mai-image-2.7": {
      modelID: "MAI-Image-2.7",
      type: "image",
      name: "MAI Image 2.7",
      settings: { response_format: null },
      capabilities: { tools: false, input: ["text"], output: ["image"], temperature: false },
      limit: { context: 0, output: 0 },
    },
    "gpt-image-2.6-sunburst": {
      type: "image",
      name: "GPT Image 2.6 Sunburst",
      capabilities: {
        tools: false,
        input: ["text", "image"],
        output: ["image"],
        temperature: false,
      },
      limit: { context: 0, output: 0 },
    },
  });
  // A host that names MAI itself still sends the gateway's name.
  const explicit = openCodeConfig({
    ...options,
    imageProvider: {
      baseURL: "http://gateway.example.test/v1",
      apiKey: "fixture-image-key",
      model: "mai-image-2.7",
    },
  }).providers?.aigateway?.models;
  expect(explicit?.["mai-image-2.7"]).toMatchObject({
    modelID: "MAI-Image-2.7",
    name: "MAI Image 2.7",
  });
  const named = openCodeConfig({
    ...options,
    imageProvider: {
      baseURL: "http://gateway.example.test/v1",
      apiKey: "fixture-image-key",
      model: "fixture-image",
      modelID: "Fixture-Image-1",
      modelName: "Fixture Image",
    },
  }).providers?.aigateway?.models;
  expect(named).toEqual({
    "fixture-image": expect.objectContaining({ modelID: "Fixture-Image-1", name: "Fixture Image" }),
    "gpt-image-2.6-sunburst": expect.objectContaining({ type: "image" }),
  });
});

test("readImageProvider reads the host's aigateway entry and refuses a half-filled one", async () => {
  const root = await mkdtemp(join(tmpdir(), "trustme-providers-"));
  try {
    expect(readImageProvider(root)).toBeUndefined();
    await Bun.write(
      join(root, "providers.json"),
      JSON.stringify({ aigateway: { baseURL: "https://a.example.test/v1", apiKey: "k" } }),
    );
    expect(readImageProvider(root)).toEqual({
      baseURL: "https://a.example.test/v1",
      apiKey: "k",
    });
    await Bun.write(
      join(root, "providers.json"),
      JSON.stringify({
        aigateway: {
          baseURL: "https://a.example.test/v1",
          apiKey: "k",
          model: "m",
          modelID: "M-1",
          modelName: "M one",
        },
      }),
    );
    expect(readImageProvider(root)).toEqual({
      baseURL: "https://a.example.test/v1",
      apiKey: "k",
      model: "m",
      modelID: "M-1",
      modelName: "M one",
    });
    await Bun.write(join(root, "providers.json"), JSON.stringify({ aigateway: { baseURL: "x" } }));
    expect(() => readImageProvider(root)).toThrow(/baseURL and apiKey/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service.json is loopback on the instance's own port, and cc-proxy reaches the host's pool", () => {
  const files = instanceFiles(options);
  const paths = instancePaths(options.root);
  expect(JSON.parse(files[join(paths.configDir, "service.json")])).toEqual({
    hostname: "127.0.0.1",
    port: TRUSTME_OPENCODE_PORT,
    password: "fixture-password",
  });
  expect(JSON.parse(files[join(paths.ccProxyRoot, "config.json")])).toEqual({
    remotePool: { url: HOST_POOL_URL },
  });
  expect(TRUSTME_OPENCODE_PORT).not.toBe(49374);
  expect(() => instanceFiles({ ...options, root: "relative" })).toThrow(/absolute/);
  expect(() => instanceFiles({ ...options, ocPlugin: "relative" })).toThrow(/absolute/);
});

test("the launchd agent runs serve --service with that environment and nothing else", () => {
  const plist = instanceFiles(options)[instancePaths(options.root).plist];
  expect(plist).toContain(`<key>Label</key><string>${TRUSTME_OPENCODE_LABEL}</string>`);
  expect(plist).toContain(
    `<string>${options.opencode}</string><string>serve</string><string>--service</string>`,
  );
  for (const [key, value] of Object.entries(instanceEnvironment(options)))
    expect(plist).toContain(`<key>${key}</key><string>${value}</string>`);
  expect(instanceEnvironment(options).BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS).toBe("0");
  expect(plist).not.toContain(options.password);
  if (process.platform === "darwin") {
    const lint = spawnSync("plutil", ["-lint", "-"], { input: plist, encoding: "utf8" });
    expect(lint.status).toBe(0);
  }
});

test("writeInstance writes private folders and files, and keeps the service password", async () => {
  const root = await mkdtemp(join(tmpdir(), "trustme-instance-"));
  try {
    const { password: _, ...rest } = options;
    const first = writeInstance({ ...rest, root });
    const paths = instancePaths(root);
    for (const path of Object.keys(first))
      expect([path, (await stat(path)).mode & 0o777]).toEqual([path, 0o600]);
    for (const dir of [root, paths.home, paths.configDir, paths.state, paths.ccProxyRoot])
      expect([dir, (await stat(dir)).mode & 0o777]).toEqual([dir, 0o700]);
    const service = join(paths.configDir, "service.json");
    const password = JSON.parse(await readFile(service, "utf8")).password;
    expect(password.length).toBeGreaterThan(30);
    writeInstance({ ...rest, root });
    expect(JSON.parse(await readFile(service, "utf8")).password).toBe(password);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("the command loads opencode-improved from Trustme's own checkout, never the host's live one", async () => {
  const home = await mkdtemp(join(tmpdir(), "trustme-home-"));
  try {
    const root = join(home, ".trustme");
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dir, "config.ts"), "--root", root, "--checkout", join(root, "hoorse")],
      {
        env: { ...process.env, HOME: home },
        encoding: "utf8",
      },
    );
    expect(run.status).toBe(0);
    const config = JSON.parse(
      await readFile(join(instancePaths(root).configDir, "opencode.json"), "utf8"),
    );
    expect(config.plugins[0].package).toBe(join(root, "hoorse", "packages", "oc-plugin"));
    expect(config.plugins[2]).toBe("-opencode.tool.cross-session");
    // Trustme's own OpenCode binary, never the host's: an upgrade there doesn't move the instance.
    const plist = await readFile(instancePaths(root).plist, "utf8");
    expect(plist).toContain(
      `<string>${join(root, "opencode", "bin", "opencode")}</string><string>serve</string>`,
    );
    expect(plist).not.toContain(".opencode/bin");
    expect(config.plugins[1].package).toBe(join(root, "hoorse", "trustme", "opencode-plugin"));
    expect(config.plugins[1].options).toEqual({
      root,
      ardiaBinary: join(home, ".local", "bin", "ardia"),
      ardiaHome: home,
    });
    expect(config.experimental.image_generate.model).toBe(IMAGE_MODEL);
    expect(config.providers).toBeUndefined();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("the command passes the browser person and reads the host image provider into the config", async () => {
  const home = await mkdtemp(join(tmpdir(), "trustme-flags-"));
  try {
    const root = join(home, ".trustme");
    const checkout = join(root, "hoorse");
    await Bun.write(
      join(root, "providers.json"),
      JSON.stringify({
        aigateway: {
          baseURL: "https://image.example.test/openai/v1",
          apiKey: "fixture-image-key",
        },
      }),
    );
    const run = spawnSync(
      process.execPath,
      [
        join(import.meta.dir, "config.ts"),
        "--root",
        root,
        "--checkout",
        checkout,
        "--browser-person",
        "alex",
        "--ardia-home",
        join(home, "owner"),
        "--ardia-binary",
        join(home, "owner", "bin", "ardia"),
      ],
      { env: { ...process.env, HOME: home }, encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    const config = JSON.parse(
      await readFile(join(instancePaths(root).configDir, "opencode.json"), "utf8"),
    );
    expect(config.plugins[1].options).toMatchObject({
      root,
      browserPerson: "alex",
      ardiaBinary: join(home, "owner", "bin", "ardia"),
      ardiaHome: join(home, "owner"),
      imageProvider: "aigateway",
    });
    expect(config.providers.aigateway.settings).toEqual({
      baseURL: "https://image.example.test/openai/v1",
      apiKey: "fixture-image-key",
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("no coding OpenCode config names Trustme's plugin", async () => {
  const repo = join(import.meta.dir, "..", "..");
  for (const file of ["scripts/opencode/config.ts", "scripts/opencode/opencode.jsonc.in"]) {
    expect([
      file,
      (await readFile(join(repo, file), "utf8")).toLowerCase().includes("trustme"),
    ]).toEqual([file, false]);
  }
});
