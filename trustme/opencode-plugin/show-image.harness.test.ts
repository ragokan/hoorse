import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitActivePlugins, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";
import { toolResultAttachment } from "../../packages/protocol/src/opencode/tool-attachment";
import { TRUSTME_AGENT } from "./src/agents";

const plugin = pathToFileURL(import.meta.dir).href;

interface ShowImagePart {
  state: {
    status: string;
    content?: unknown[];
    metadata?: Record<string, unknown>;
    error?: { message?: string };
  };
}
// A 1 × 1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

test("show_image returns the agent's picture as an image the app draws and the model sees, and the guidance reaches the model", async () => {
  const model = startFakeModel({
    turns: [
      {
        toolCalls: [
          { name: "show_image", args: { paths: ["images/daisy.png"], caption: "A daisy" } },
        ],
      },
      { toolCalls: [{ name: "show_image", args: { paths: ["../elsewhere.png"] } }] },
      { text: "Here is your daisy." },
    ],
  });
  try {
    const service = await startOpenCode({ config: model.config, plugins: [plugin] });
    try {
      await mkdir(join(service.directory, "images"), { recursive: true });
      await writeFile(join(service.directory, "images", "daisy.png"), Buffer.from(PNG, "base64"));
      const session = await service.client.session.create({
        location: { directory: service.directory },
      });
      await awaitActivePlugins(service, "trustme");
      await service.client.session.prompt({ sessionID: session.id, text: "Draw a daisy." });
      await service.client.experimental.session.wait({ sessionID: session.id });

      const context = await service.client.session.context({ sessionID: session.id });
      const parts: ShowImagePart[] = context
        .filter((message) => message.type === "assistant")
        .flatMap((message) => message.content)
        .flatMap((part) => (part.type === "tool" && part.name === "show_image" ? [part] : []));
      expect(parts.map((part) => part.state.status)).toEqual(["completed", "error"]);
      const [shown, refused] = parts;
      // The app's parser (tool-detail.ts toolImages) takes the stored file as an image, inline or stored as media:.
      const images = (shown.state.content ?? []).map(toolResultAttachment).filter(Boolean);
      expect(images).toHaveLength(1);
      expect(images[0]).toMatchObject({ kind: "image", mime: "image/png", name: "daisy.png" });
      expect(shown.state.metadata).toMatchObject({
        images: [{ path: join("images", "daisy.png"), mime: "image/png", width: 1, height: 1 }],
        caption: "A daisy",
      });
      expect(JSON.stringify(refused)).toContain("../elsewhere.png is outside this agent's folder");

      const primary = model.requests.filter((request) => request.kind === "primary");
      // The tool is offered directly, and the Trustme Agent's instructions carry the guidance.
      expect(JSON.stringify(primary[0]?.body)).toContain("show_image");
      expect(TRUSTME_AGENT.instructions).toContain("Never write file paths in replies");
      expect(JSON.stringify(primary[0]?.body)).toContain("Never write file paths in replies");
      // The model sees the picture it showed.
      expect(JSON.stringify(primary[1]?.body)).toContain(PNG.slice(0, 60));
    } finally {
      await service.stop();
    }
  } finally {
    await model.stop();
  }
}, 120_000);
