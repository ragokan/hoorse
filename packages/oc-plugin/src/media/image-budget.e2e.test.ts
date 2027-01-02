import { expect, test } from "bun:test";
import { join } from "node:path";
import { improvedPlugin } from "../../test-utils/fixtures";
import { startOpenCode } from "../../test-utils/opencode";
import { startFakeModel, type ModelTurn } from "../../test-utils/opencode-model";
import { noisePng } from "./fixtures/png";

const imageTool = join(import.meta.dir, "fixtures/image-tool");
const IMAGE = /data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g;
/** What the config template sets as OpenCode's image limits (`media.image`). */
const MAX_EDGE = 1568;

function shot(input: Record<string, unknown>): ModelTurn {
  return { toolCalls: [{ name: "shot", args: input }] };
}

/** The images and the removal notes a request to the fake model carries. */
function carried(body: unknown) {
  const text = JSON.stringify(body);
  const images = text.match(IMAGE) ?? [];
  return {
    count: images.length,
    characters: images.reduce((total, image) => total + image.length, 0),
    removed: [
      ...text.matchAll(/screenshot removed to keep the request small: shot, (shot-\d+\.png)/g),
    ].map((match) => match[1]),
  };
}

async function run(turns: ModelTurn[], attach?: Uint8Array) {
  const model = startFakeModel({ turns });
  const config = {
    ...structuredClone(model.config),
    media: { image: { max_width: MAX_EDGE, max_height: MAX_EDGE } },
  };
  const scripted = config.providers!["hoorse-test"].models!.scripted;
  scripted.capabilities = { ...scripted.capabilities, input: ["text", "image"] };
  const server = await startOpenCode({ config, plugins: [improvedPlugin, imageTool] });
  try {
    const session = await server.client.session.create({
      location: { directory: server.directory },
    });
    await server.client.session.prompt({
      sessionID: session.id,
      text: "Take the screenshots.",
      ...(attach && {
        files: [
          {
            uri: `data:image/png;base64,${Buffer.from(attach).toString("base64")}`,
            name: "design.png",
          },
        ],
      }),
    });
    await server.client.experimental.session.wait({ sessionID: session.id });
    const history = JSON.stringify(await server.client.session.context({ sessionID: session.id }));
    return { requests: model.requests.filter((request) => request.kind === "primary"), history };
  } finally {
    await server.stop();
    await model.stop();
  }
}

test("a request refused as too large is recovered by core, and the plugin adds no second retry", async () => {
  // OpenCode 2.4.6 classifies the refusal as payload-too-large, learns a lower inline-media bound,
  // trims older media and retries before compaction, without calling the retry hook.
  const turns = Array.from({ length: 3 }, () => shot({ width: 400, height: 200 }));
  const { requests, history } = await run([
    ...turns,
    { error: { message: "cc-proxy: remote request body too large", status: 413 } },
    { text: "done" },
  ]);
  // The refused request and core's one retry; nothing else is sent.
  expect(requests).toHaveLength(5);
  expect(carried(requests[3].body)).toMatchObject({ count: 3, removed: [] });
  const retried = carried(requests[4].body);
  expect(retried.count).toBeLessThan(3);
  // Core's own trim, not the plugin's note.
  expect(retried.removed).toEqual([]);
  expect(history).toContain("done");
  expect(history.match(IMAGE)).toHaveLength(3);
}, 60_000);

test("OpenCode's media.image limits resize what the session stores and the model gets", async () => {
  const { requests, history } = await run(
    [shot({ width: 2000, height: 300, noise: true }), { text: "done" }],
    noisePng(1900, 200, 9),
  );
  // The PNG header's width, from the first 24 bytes of the base64 or the data URI.
  const width = (data: string) => {
    const start = data.indexOf(",") + 1;
    return Buffer.from(data.slice(start, start + 32), "base64").readUInt32BE(16);
  };
  const sent = JSON.stringify(requests.at(-1)!.body).match(IMAGE)!;
  // The attachment, then the tool's image.
  expect(sent.map(width)).toEqual([MAX_EDGE, MAX_EDGE]);
  const [prompt]: { files?: { data: string }[] }[] = JSON.parse(history);
  expect(prompt.files!.map((file) => width(file.data))).toEqual([MAX_EDGE]);
  expect(history.match(IMAGE)!.map(width)).toEqual([MAX_EDGE]);
}, 60_000);
