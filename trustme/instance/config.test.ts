import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONFIRM_TOOL_ACTIONS,
  HOST_POOL_URL,
  IMAGE_MODEL,
  IMAGE_PROVIDER_PACKAGE,
  LIVE_OC_PLUGIN,
  TRUSTME_OPENCODE_LABEL,
  TRUSTME_OPENCODE_PORT,
  instanceEnvironment,
  instanceFiles,
  instancePaths,
  openCodeConfig,
  readImageProvider,
  readNeonProvider,
  writeInstance,
} from "./config";

const options = {
  root: "/srv/fixture/.trustme",
  checkout: "/srv/fixture/.trustme/hoorse",
  ocPlugin: "/srv/fixture/coding/hoorse-live/packages/oc-plugin",
  opencode: "/srv/fixture/.opencode/bin/opencode",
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
    expect([key, env[key]!.startsWith(`${options.root}/`)]).toEqual([key, true]);
  }
  expect(env.OPENCODE_CONFIG_DIR).toBe(join(env.XDG_CONFIG_HOME!, "opencode"));
  expect(env.OPENCODE_IMPROVED_CC_PROXY_OWNER).toBe("0");
  expect(env.OPENCODE_DISABLE_CLAUDE_CODE).toBe("1");
  expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
  expect(Object.values(env).some((value) => value.includes(".cc-proxy"))).toBe(false);
});

test("opencode.json loads the host's live opencode-improved and Trustme's plugin from Trustme's checkout, with the instance's cc-proxy root", () => {
  const config = openCodeConfig(options);
  expect(config.plugins.map((plugin) => plugin.package)).toEqual([
    options.ocPlugin,
    join(options.checkout, "trustme", "opencode-plugin"),
  ]);
  expect(config.plugins[0]!.options).toEqual({
    ccProxyRoot: instancePaths(options.root).ccProxyRoot,
  });
  expect(config.plugins[1]!.options).toEqual({ root: options.root });
  // Plugins come from local checkouts only: nothing is fetched by URL.
  expect(JSON.stringify(config)).not.toMatch(/https?:|git\+|github/);
});

test("the instance wires image generation to the image model and asks before Google actions", () => {
  const config = openCodeConfig(options);
  expect(config.experimental).toEqual({
    todo: true,
    image_generate: { model: IMAGE_MODEL },
  });
  expect(IMAGE_MODEL).toBe("azure-image/mai-image-2.7");
  for (const action of CONFIRM_TOOL_ACTIONS)
    expect(config.permissions).toContainEqual({ action, resource: "*", effect: "ask" });
  expect(config.permissions).toContainEqual({
    action: "websearch",
    resource: "*",
    effect: "allow",
  });
  expect(config.providers).toBeUndefined();
  // Only Claude and Neon serve chat models.
  expect(config.enabled_providers).toEqual(["claude-agent", "google"]);
});

test("Neon is OpenCode's own Google provider with the host's key, beside the image provider", () => {
  const config = openCodeConfig({
    ...options,
    neon: { apiKey: "fixture-neon-key" },
    imageProvider: { baseURL: "https://image.example.test/openai/v1", apiKey: "fixture-image-key" },
  });
  expect(config.enabled_providers).toEqual(["claude-agent", "google", "azure-image"]);
  expect(config.providers?.google).toEqual({
    name: "Neon",
    settings: { apiKey: "fixture-neon-key" },
  });
  expect(Object.keys(config.providers ?? {})).toEqual(["google", "azure-image"]);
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
  expect(config.plugins[1]!.options).toEqual({
    root: options.root,
    browserPerson: "alex",
    ardiaBinary: "/srv/fixture/.local/bin/ardia",
    ardiaHome: "/srv/fixture",
  });
  expect(config.experimental.image_generate.model).toBe("azure-image/fixture-image-deployment");
  expect(config.providers).toEqual({
    "azure-image": {
      package: IMAGE_PROVIDER_PACKAGE,
      name: "Image generation",
      settings: {
        baseURL: "https://image.example.test/openai/v1",
        apiKey: "fixture-image-key",
      },
      models: {
        "fixture-image-deployment": {
          type: "image",
          name: "fixture-image-deployment",
          capabilities: {
            tools: false,
            input: ["text", "image"],
            output: ["image"],
            temperature: false,
          },
          limit: { context: 0, output: 0 },
        },
      },
    },
  });
  expect(
    openCodeConfig({ ...configured, imageModel: "azure-image/custom" }).experimental.image_generate
      .model,
  ).toBe("azure-image/custom");
});

test("the default image model is MAI-Image 2.7 through the gateway's OpenAI-compatible images package", () => {
  const config = openCodeConfig({
    ...options,
    imageProvider: {
      baseURL: "http://gateway.example.test/v1",
      apiKey: "fixture-image-key",
    },
  });
  expect(config.experimental.image_generate.model).toBe("azure-image/mai-image-2.7");
  const provider = config.providers?.["azure-image"];
  expect(provider?.package).toBe("@opencode/ai/providers/openai-compatible/images");
  expect(provider?.name).toBe("Image generation");
  expect(provider?.settings).toEqual({
    baseURL: "http://gateway.example.test/v1",
    apiKey: "fixture-image-key",
  });
  // The gateway takes the model's own name: no Azure deployment name is sent.
  expect(provider?.models).toEqual({
    "mai-image-2.7": {
      type: "image",
      name: "MAI Image 2.7",
      capabilities: {
        tools: false,
        input: ["text", "image"],
        output: ["image"],
        temperature: false,
      },
      limit: { context: 0, output: 0 },
    },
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
  }).providers?.["azure-image"]?.models;
  expect(named).toEqual({
    "fixture-image": expect.objectContaining({ modelID: "Fixture-Image-1", name: "Fixture Image" }),
  });
});

test("readImageProvider reads the host's azure-image entry and refuses a half-filled one", async () => {
  const root = await mkdtemp(join(tmpdir(), "trustme-providers-"));
  try {
    expect(readImageProvider(root)).toBeUndefined();
    await Bun.write(
      join(root, "providers.json"),
      JSON.stringify({ "azure-image": { baseURL: "https://a.example.test/v1", apiKey: "k" } }),
    );
    expect(readImageProvider(root)).toEqual({
      baseURL: "https://a.example.test/v1",
      apiKey: "k",
    });
    await Bun.write(
      join(root, "providers.json"),
      JSON.stringify({
        "azure-image": {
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
    await Bun.write(
      join(root, "providers.json"),
      JSON.stringify({ "azure-image": { baseURL: "x" } }),
    );
    expect(() => readImageProvider(root)).toThrow(/baseURL and apiKey/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("service.json is loopback on the instance's own port, and cc-proxy reaches the host's pool", () => {
  const files = instanceFiles(options);
  const paths = instancePaths(options.root);
  expect(JSON.parse(files[join(paths.configDir, "service.json")]!)).toEqual({
    hostname: "127.0.0.1",
    port: TRUSTME_OPENCODE_PORT,
    password: "fixture-password",
  });
  expect(JSON.parse(files[join(paths.ccProxyRoot, "config.json")]!)).toEqual({
    remotePool: { url: HOST_POOL_URL },
  });
  expect(TRUSTME_OPENCODE_PORT).not.toBe(49374);
  expect(() => instanceFiles({ ...options, root: "relative" })).toThrow(/absolute/);
  expect(() => instanceFiles({ ...options, ocPlugin: "relative" })).toThrow(/absolute/);
});

test("the launchd agent runs serve --service with that environment and nothing else", () => {
  const plist = instanceFiles(options)[instancePaths(options.root).plist]!;
  expect(plist).toContain(`<key>Label</key><string>${TRUSTME_OPENCODE_LABEL}</string>`);
  expect(plist).toContain(
    `<string>${options.opencode}</string><string>serve</string><string>--service</string>`,
  );
  for (const [key, value] of Object.entries(instanceEnvironment(options)))
    expect(plist).toContain(`<key>${key}</key><string>${value}</string>`);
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

test("the command defaults to the host's live opencode-improved under the login home", async () => {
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
    expect(config.plugins[0].package).toBe(join(home, ...LIVE_OC_PLUGIN));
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
        "azure-image": {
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
    });
    expect(config.providers["azure-image"].settings).toEqual({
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
