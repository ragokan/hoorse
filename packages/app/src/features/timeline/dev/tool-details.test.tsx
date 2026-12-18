// What an expanded tool call shows for each kind of detail (the details content, rendered headless).
//   nsh test src/features/timeline/dev/tool-details.test.tsx
import { expect, open, test } from "nsh/test";

test("each kind of tool call shows what it carries: a subagent's description, host and prompt, a search's results, a Hoorse tool's fields, other tools' JSON", async () => {
  const app = await open("./ToolDetailKindsEntry.tsx", { platform: "macos", width: 1100, height: 1600, colorScheme: "dark" });
  await app.waitFor("text:/Find the retry code/", { timeout: 10000 });
  const texts = app.texts();
  const shown = (text: string) => texts.some((candidate) => candidate.includes(text));
  for (const text of [
    "Description", "Find the retry code", "build-box", "Search src for retry loops", // sub_agent
    "src/a.ts:12: retry()", // search
    "plain-text-body",
    "const second = 2;",
    "Session", "ses_9", "Prompt", "Hoorse-prompt-body", "Delivery", "queue", // subagent_send's sections
    "alpha", "beta", // unknown: its JSON
  ]) expect([text, shown(text)]).toEqual([text, true]);
  // The read's first line is numbered from its offset.
  expect(shown("40")).toBe(true);
  app.dispose();
});
