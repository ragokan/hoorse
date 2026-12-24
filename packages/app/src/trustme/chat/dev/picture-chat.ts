// The Packing chat's picture (fixture.ts puts it in the chat), in a module of its own: pictures.test.tsx reads these in the
// test runner, which can't bundle the fixture core.
import type { App } from "nsh/test";

export const PACKING_SESSION_ID = "ses_fx_chat_packing";
/** show_image's part, its file and its reported size (landscape, 4:3). */
export const PICTURE_PART_ID = "call_fx_show_image";
export const PICTURE_FILE = "image-20261217-101500-a1b2c3.png";
export const PICTURE_CAPTION = "A daisy for the packing list";
export const PICTURE_SIZE = { width: 320, height: 240 };
export const PICTURE_REPLY = "Here is a daisy for the packing list: white petals round a yellow middle.";

/** Plays a turn of the Packing chat up to a tool call whose input is still being written; the returned function plays the call's later events. */
export async function startLiveTool(app: App, id: string, name: string): Promise<(type: string, data: Record<string, unknown>) => Promise<void>> {
  const at = { sessionID: PACKING_SESSION_ID, assistantMessageID: "msg_fx_live_" + id };
  const emit = (type: string, data: Record<string, unknown>) => app.host.send("emit", { type, data: { ...at, ...data } });
  await emit("session.execution.started", {});
  await emit("session.step.started", { agent: "build", model: { providerID: "claude-agent", id: "claude-sonnet-5-5" }, started: Date.now() });
  await emit("session.tool.input.started", { id, name });
  await emit("session.tool.input.delta", { id, delta: '{"title":' });
  // The row is on screen before the input is whole, as when a model writes it.
  await app.wait(300);
  return (type, data) => emit(type, { id, ...data });
}
