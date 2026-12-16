import { expect, test } from "bun:test";
import type { SessionRequestMessage } from "@opencode/plugin/promise/session";
import { historyOf, resumeKind, toPrompt } from "./fixtures/claude-history";
import { photoPng } from "./fixtures/png";
import { budgetMessages } from "./messages";
import { registerImageBudget } from "./register";

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const shot = (id: string, mime: string, data: string) => [
  { role: "assistant", content: [{ type: "tool-call", id, name: "shot", input: { id } }] },
  {
    role: "tool",
    content: [
      {
        type: "tool-result",
        id,
        name: "shot",
        result: {
          type: "content",
          value: [{ type: "file", uri: `data:${mime};base64,${data}`, mime, name: `${id}.png` }],
        },
      },
    ],
  },
];
const prompt = { role: "user", content: [{ type: "text", text: "Take screenshots" }] };
const steps = (data: string, count: number) =>
  [
    prompt,
    ...["a", "b", "c", "d"].slice(0, count).flatMap((id) => shot(id, "image/png", data)),
  ] as SessionRequestMessage[];

async function contextHook() {
  const hooks = new Map<string, (event: unknown) => Promise<void>>();
  const ctx = {
    session: {
      hook: async (kind: string, run: (event: unknown) => Promise<void>) =>
        void hooks.set(kind, run),
    },
  };
  await registerImageBudget(ctx as unknown as Parameters<typeof registerImageBudget>[0]);
  return (providerID: string, messages: SessionRequestMessage[], sessionID = "ses_a") =>
    hooks.get("context")!({ model: { providerID }, sessionID, messages });
}

// The large PNG is the case that changes: a downscale turns it into a JPEG a quarter the size.
const png = base64(photoPng(1800, 300));

test("a Claude session's history hashes the same after the upgrade, so it keeps resuming", async () => {
  const context = await contextHook();
  // What the deployed plugin left alone is what the session stored at its last step.
  const stored = { history: historyOf(toPrompt(steps(png, 2))) };
  const next = steps(png, 3);
  const through = structuredClone(next);
  await context("claude-agent", through);
  expect(through).toEqual(next);
  expect(resumeKind(toPrompt(through), stored)).toBe("catch-up");
  // The same step with every image downscaled, as the context hook used to do, would restart it.
  const downscaled = structuredClone(next);
  await budgetMessages(downscaled);
  expect(downscaled).not.toEqual(next);
  expect(resumeKind(toPrompt(downscaled), stored)).toBe("changed");
}, 30_000);

test("a native session still gets its images downscaled in the hook", async () => {
  const context = await contextHook();
  const messages = steps(png, 1);
  await context("anthropic", messages);
  const file = (messages[2] as unknown as { content: { result: { value: { mime: string }[] } }[] })
    .content[0]!.result.value[0]!;
  expect(file.mime).toBe("image/jpeg");
}, 30_000);
