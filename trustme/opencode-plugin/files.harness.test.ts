// An agent's files and tools in a real OpenCode (docs/trustme.md#files): which tools the model is offered, and what it is
// told about a file a person attached. Unit tests call a tool by its name whether or not the model has it.
import { expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitLocationActivation, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { dayOf } from "./src/date";

/** Every tool the plugin's settings/index.ts registers. */
const DIRECT = [
  "browser_act",
  "calendar_create_event",
  "calendar_list_calendars",
  "calendar_list_events",
  "calendar_search_events",
  "dashboard_card_remove",
  "dashboard_card_set",
  "files_delete",
  "files_list",
  "files_move",
  "gmail_create_draft",
  "gmail_create_filter",
  "gmail_create_label",
  "gmail_list_drafts",
  "gmail_list_filters",
  "gmail_list_labels",
  "gmail_read_thread",
  "gmail_search_threads",
  "gmail_send_draft",
  "gmail_send_message",
  "memory_add",
  "memory_read",
  "memory_remove",
  "memory_search",
  "memory_update",
  "message_agent",
  "show_image",
];

test("an agent has Trustme's tools directly, and every attached file in its folder with the path in the message", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tm-files-")));
  const alpha = join(root, "agents", "alpha");
  for (const name of ["one", "two"]) {
    mkdirSync(join(alpha, "Results", name), { recursive: true });
    writeFileSync(join(alpha, "Results", name, "report.txt"), name);
  }
  const upload = join(root, "daemon", "uploads", "upload_1", "large.txt");
  mkdirSync(join(upload, ".."), { recursive: true });
  writeFileSync(upload, "a large file");
  const day = dayOf(Date.now());
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          { name: "memory_add", args: { scope: "agent", text: "Results go in Results" } },
        ],
      },
      {
        toolCalls: [
          {
            name: "files_move",
            args: { items: [{ from: `files/uploads/${day}/small.txt`, to: "Results/" }] },
          },
        ],
      },
      // OpenCode runs these two at the same time.
      {
        toolCalls: ["one", "two"].map((name) => ({
          name: "files_delete",
          args: { paths: [`Results/${name}/report.txt`] },
        })),
      },
      { text: "Filed." },
      { text: "Yes." },
    ],
  });
  const settingsDir = join(root, "config", "opencode");
  mkdirSync(settingsDir, { recursive: true });
  const pluginEntry = { package: import.meta.dir, options: { root } };
  writeFileSync(
    join(settingsDir, "opencode.json"),
    JSON.stringify({ ...model.config, update: "disable", plugins: [pluginEntry] }),
  );
  writeFileSync(
    join(settingsDir, "trustme-agents.json"),
    JSON.stringify({
      agents: {
        [alpha]: {
          id: "alpha",
          name: "alpha",
          model: "hoorse-test/scripted",
          instructions: "You help with the fixtures.",
          permissions: [{ action: "*", resource: "*", effect: "allow" }],
        },
      },
    }),
  );
  writeFileSync(join(alpha, "opencode.json"), JSON.stringify({ default_agent: "alpha" }));
  const service = await startOpenCode({
    config: { ...model.config, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    plugins: [pluginEntry],
    plain: {
      env: {
        XDG_CONFIG_HOME: join(root, "config"),
        // The zone `bun test` runs in, so both name the same day around midnight.
        TZ: "Etc/UTC",
        OPENCODE_CONFIG_DIR: settingsDir,
        OPENCODE_DISABLE_PROJECT_CONFIG: undefined,
      },
    },
  });
  try {
    const { client } = service;
    const { id: sessionID } = await client.session.create({ location: { directory: alpha } });
    await awaitLocationActivation({ client, directory: alpha }, { pluginID: "trustme" });
    await client.session.prompt({
      sessionID,
      text: "File these.",
      files: [
        { uri: `data:text/plain;base64,${btoa("a small file")}`, name: "small.txt" },
        { uri: pathToFileURL(upload).href, name: "large.txt" },
      ],
      metadata: { trustme: { author: "alex" } },
    });
    await client.experimental.session.wait({ sessionID });
    await client.session.prompt({ sessionID, text: "Done?" });
    await client.experimental.session.wait({ sessionID });

    const requests = model.requests.filter((request) => request.kind === "primary");
    expect(requests).toHaveLength(5);
    const offered = new Set(
      [...JSON.stringify(requests[0]?.body).matchAll(/"name":"([^"]+)"/g)].map((match) => match[1]),
    );
    expect(DIRECT.filter((name) => !offered.has(name))).toEqual([]);

    // The message reads the same in every request, wherever the file went since.
    const told = `Attached files, saved in your folder: files/uploads/${day}/small.txt, files/uploads/${day}/large.txt.</message-info>`;
    for (const request of requests) expect(JSON.stringify(request.body)).toContain(told);
    expect(readFileSync(join(alpha, "Results", "small.txt"), "utf8")).toBe("a small file");
    expect(readFileSync(join(alpha, "files", "uploads", day, "large.txt"), "utf8")).toBe(
      "a large file",
    );
    const trash = join(alpha, ".trash", day);
    const deleted = readdirSync(trash).map((name) => readFileSync(join(trash, name), "utf8"));
    expect(deleted.toSorted()).toEqual(["one", "two"]);
    expect(readFileSync(join(alpha, "memory", "MEMORY.md"), "utf8")).toContain(
      "Results go in Results",
    );
  } finally {
    await service.stop();
    await model.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
