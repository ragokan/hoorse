// How a "Fork with transcript" names tool calls: the timeline's display model of the call (`buildToolCallDisplayModel` over
// `openCodeToolDetail`), with an error state read as "failed" and a streaming one as "running". Core builds
// the transcript (`HostStore.forkTranscript`) and calls this for each tool call.
import { openCodeToolDetail, type TranscriptToolDescriber } from "../../../core/index";
import { buildToolCallDisplayModel } from "./tool-call-display";

export const describeTranscriptTool: TranscriptToolDescriber = (tool, cwd) => {
  const state = tool.state;
  const status = state.status === "error" ? "failed" : state.status === "streaming" ? "running" : state.status;
  return buildToolCallDisplayModel({
    name: tool.name,
    status,
    error: state.status === "error" ? state.error : null,
    detail: openCodeToolDetail(tool, undefined),
    metadata: "metadata" in state ? state.metadata : undefined,
    cwd,
  });
};