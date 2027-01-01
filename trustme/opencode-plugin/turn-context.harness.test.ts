// Message times (docs/trustme.md#message-times) depend on what OpenCode gives the context hook: each request message's
// stored id, and the stored context's send times and message types. If an OpenCode upgrade changes either, the messages
// reach the model without their times, and this test fails.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { awaitActivePlugins, startOpenCode } from "../../test-utils/opencode";
import { startFakeModel } from "../../test-utils/opencode-model";

const plugin = pathToFileURL(import.meta.dir).href;
const STAMP =
  /<message-info>Sent \w+day \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC[+-]\d{2}:\d{2}( by Alex)?\.<\/message-info>/g;

test("every message sent reaches the model with its send time, the same in every request, and a summary without one", async () => {
  const base = await mkdtemp(join(tmpdir(), "trustme-times-"));
  const model = startFakeModel({
    turns: [
      { text: "Hello, Alex." },
      { text: "No new mail." },
      { text: "Summary." },
      { text: "Hi again." },
    ],
  });
  try {
    const root = join(base, "trustme");
    await mkdir(join(root, "daemon"), { recursive: true });
    await writeFile(
      join(root, "daemon", "people.json"),
      JSON.stringify({ people: [{ id: "alex", name: "Alex" }] }),
    );
    const service = await startOpenCode({
      config: model.config,
      plugins: [{ package: plugin, options: { root } }],
    });
    try {
      const { client } = service;
      const session = await client.session.create({ location: { directory: service.directory } });
      await awaitActivePlugins(service, "trustme");
      const sessionID = session.id;
      const alex = { trustme: { author: "alex" } };
      await client.session.prompt({ sessionID, text: "Hello.", metadata: alex });
      await client.experimental.session.wait({ sessionID });
      await client.session.synthetic({
        sessionID,
        text: "Check the mail.",
        metadata: { source: "automation" },
      });
      await client.experimental.session.wait({ sessionID });
      await client.session.compact({ sessionID });
      await client.experimental.session.wait({ sessionID });
      await client.session.prompt({ sessionID, text: "Again.", metadata: alex });
      await client.experimental.session.wait({ sessionID });

      const sent = model.requests
        .filter((request) => request.kind === "primary")
        .map((request) => JSON.stringify(request.body));
      expect(sent).toHaveLength(3);
      const [first, second, third] = sent.map((body) =>
        [...body.matchAll(STAMP)].map((match) => ({ text: match[0], at: match.index })),
      );
      const at = (body: string | undefined, text: string) => body?.indexOf(text) ?? -1;
      // The first turn: Alex's message, by Alex.
      expect(first?.map((stamp) => stamp.text)).toEqual([expect.stringMatching(/ by Alex\.</)]);
      // The schedule's turn: Alex's message reads as it did, and the schedule's prompt has a time and no author.
      expect(second?.map((stamp) => stamp.text)).toEqual([
        first?.[0]?.text,
        expect.not.stringContaining(" by "),
      ]);
      expect(second?.[1]?.at).toBeLessThan(at(sent[1], "Check the mail."));
      // After the compaction, the summary has none and Alex's new message has its own.
      expect(third?.map((stamp) => stamp.text)).toEqual([expect.stringMatching(/ by Alex\.</)]);
      expect(third?.[0]?.at).toBeGreaterThan(at(sent[2], "<conversation-checkpoint>"));
      expect(third?.[0]?.at).toBeLessThan(at(sent[2], "Again."));
    } finally {
      await service.stop();
    }
  } finally {
    await model.stop();
    await rm(base, { recursive: true, force: true });
  }
}, 120_000);
