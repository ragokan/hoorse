// Trustme's generative UI wire schema and public entry. Pure spec/replay helpers live in
// genui-core.ts so the OpenCode plugin (which imports no runtime dependencies) can share them; the
// app and daemon import this module, which adds the ArkType wire Types for checklist ticks.
import "@hoorse/protocol/arktype.config";
import { type } from "arktype";

export * from "./genui-core.js";

export const GenuiTickRequest = type({
  type: "'trustme.genui.tick.request'",
  requestId: "string",
  sessionId: "1 <= string <= 256",
  partId: "1 <= string <= 256",
  key: "1 <= string <= 512",
  checked: "boolean",
});
export const GenuiTickResponse = type({
  type: "'trustme.genui.tick.response'",
  payload: { requestId: "string" },
});
export const GenuiTickedEvent = type({
  type: "'trustme.genui.ticked'",
  payload: {
    sessionId: "1 <= string <= 256",
    partId: "1 <= string <= 256",
    key: "1 <= string <= 512",
    checked: "boolean",
  },
});
