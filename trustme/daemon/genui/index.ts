// Trustme daemon's GenUI side (track 4): the sealed /genui/frame response and the checklist tick
// store. Track 2's Trustme daemon entry imports these and wires them to its tunnel-host GET route
// and its request router (messages: OpenCode session.context; updateMessageMetadata: OpenCode
// message metadata write; emitTicked: tunnel broadcast).
export {
  GENUI_FRAME_PATH,
  WIDGET_FRAME_POLICY,
  genuiFrameResponse,
  genuiFrameRoute,
  widgetFrameHeaders,
} from "./frame";
export {
  GENUI_TICK_ERRORS,
  genuiTickResponse,
  genuiTickedMessage,
  persistGenuiTick,
  type GenuiDaemonDeps,
  type GenuiMessage,
  type GenuiMessagePart,
  type GenuiTickErrorCode,
  type GenuiTickOutcome,
} from "./ticks";
