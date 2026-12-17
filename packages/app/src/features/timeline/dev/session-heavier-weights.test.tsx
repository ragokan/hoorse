// The session stream draws at the reading weights: chat and Markdown body, thinking, turn meta, tool rows, todo
// rows and the cards' labels at book (400); headings and strong text at bold (550, the heaviest text weight there is); code stays regular (400, the
// mono faces snap 600 to bold). The cards' titles and buttons stay at 450 (a step over the 400 body), the question
// tabs at 400, and the header title at 550. The composer under the stream is outside the stream's lift: its toolbar
// label draws at book (400); its typed text and placeholder take the chat body's book on every platform
// (COMPOSER_TEXT_WEIGHT_CLASS).
//   nsh test src/features/timeline/dev/session-heavier-weights.test.tsx
import { type App, expect, open, test } from "nsh/test";

const ENTRY = "../../../../dev/FixtureApp.tsx";
const ROUTE = "@hoorse:app/last-route";
const SESSION = JSON.stringify({ kind: "session", sessionId: "ses_fx_timeline", hostId: "local" });

async function openSession(platform: "android" | "macos", width: number, session = SESSION, ready = "text:Here's the plan for hardening the dispatcher:"): Promise<App> {
  const app = await open(ENTRY, {
    platform,
    width,
    height: platform === "android" ? 850 : 800,
    colorScheme: "dark",
    storage: { [ROUTE]: session },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 10000 });
  await app.waitFor(ready, { timeout: 10000 });
  return app;
}

for (const [platform, width] of [["android", 384], ["macos", 1280]] as const) {
  // Phones draw text 50 heavier (code is unchanged), so the Android values are the Mac's plus 50.
  const w = (mac: number) => (platform === "android" ? mac + 50 : mac);
  test(`${platform}: stream text at book (${w(400)}), headings ${w(550)}, code 400, composer label ${w(400)}, header title ${w(550)}`, async () => {
    const app = await openSession(platform, width);
    const weight = (selector: string) => app.spanStyle(selector).fontWeight;
    // Markdown body, a heading, strong text.
    expect(weight("text:Here's the plan for hardening the dispatcher: >> nth=0")).toBe(w(400));
    expect(weight("text:What changes >> nth=0")).toBe(w(550));
    expect(weight("text:Backoff gets full jitter, so retries from many deliveries don't line up. >> nth=0")).toBe(w(550));
    // Your own message's bubble and the turn footer's meta.
    expect(weight("text:The webhook dispatcher retries in lockstep after an outage. Add jitter and tests. >> nth=0")).toBe(w(400));
    expect(weight("text:Let me look at how retries are scheduled. >> nth=0")).toBe(w(400));
    expect(weight("text:Read 1 file and searched 2 times >> nth=0")).toBe(w(400));
    // A code block and inline code: the code face at its regular weight.
    const code = app.spanStyle("text:export function backoff(attempt: number): number { >> nth=0");
    expect(code.fontWeight).toBe(400);
    // The permission card at the stream's end.
    expect(weight("text:How would you like to proceed? >> nth=0")).toBe(w(400));
    expect(weight("id:permission-request-accept >> text:Accept >> nth=0")).toBe(w(450));
    expect(weight("id:permission-request-deny >> text:Deny >> nth=0")).toBe(w(450));
    // Outside the stream: the composer chip takes the book weight, the header title stays bold.
    expect(weight("text:Claude Sonnet 5.5 >> nth=0")).toBe(w(400));
    expect(weight("id:session-header >> text:Harden the webhook dispatcher >> nth=0")).toBe(w(550));
    app.dispose();
  });
}

test("macos: the question card's buttons keep their control weight in the stream (Dismiss and Next 450)", async () => {
  const app = await openSession("macos", 1280, JSON.stringify({ kind: "session", sessionId: "ses_fx_question", hostId: "local" }), "id:question-form-dismiss");
  const weight = (selector: string) => app.spanStyle(selector).fontWeight;
  expect(weight("id:question-form-dismiss >> text:Dismiss >> nth=0")).toBe(450);
  expect(weight("id:question-form-primary-action >> text:/Next|Submit/ >> nth=0")).toBe(450);
  app.dispose();
});

test("macos: an expanded todo list's task rows draw at the stream's weight (400)", async () => {
  const app = await openSession("macos", 1280);
  await app.press("id:todo-list-card >> nth=0 >> id:tool-call-badge-header");
  await app.waitFor("id:task-list-row", { timeout: 10000 });
  for (const [index, label] of ["Add full jitter to backoff()", "Cap dispatcher attempts", "Write tests for the jitter range"].entries()) {
    expect([label, app.spanStyle(`id:task-list-row >> nth=${index} >> text:${label}`).fontWeight]).toEqual([label, 400]);
  }
  app.dispose();
});

test("macos: a tool call's detail sections draw their code at the regular weight", async () => {
  const app = await open("./HeavierToolDetailsEntry.tsx", { platform: "macos", width: 1100, height: 1200, colorScheme: "dark" });
  await app.waitFor("text:/heavier-input/", { timeout: 10000 });
  // The face's regular weight (400): JSON input and output, the script and its output, a fetch's result, a generated
  // image's prompt, output and path, an error.
  for (const text of ["heavier-input", "heavier-output", "heavier-script-code", "heavier-script-output", "heavier-fetch-result", "heavier-media-prompt", "heavier-media-output", "heavier-media-path.png", "heavier-error-text"]) {
    expect([text, app.spanStyle(`text:/${text}/ >> nth=0`).fontWeight]).toEqual([text, 400]);
  }
  app.dispose();
});
