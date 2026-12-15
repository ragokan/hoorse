// A Code Mode script that ran in the background, read from its session's messages: its code is the `execute` call's
// input (the call carries the job's id in its metadata), and what it returned and logged is the notice OpenCode adds
// when it ends (a synthetic message with the same id). The job record itself holds neither.
import type { MessageInfo } from "../types";
import { backgroundNoticeBody } from "./rows";

export type ScriptEnd = "completed" | "error" | "cancelled";

export interface ScriptJob {
  /** The script, once the `execute` call that started it is among the messages. */
  code?: string;
  /** What it returned and logged, and how it ended; absent while it runs. */
  result?: { output: string; end: ScriptEnd };
}

const ENDS: readonly unknown[] = ["completed", "error", "cancelled"];

/** The code and result of job `jobID` in `messages` (in any order); either is absent where those messages are not. */
export function scriptJob(messages: readonly MessageInfo[], jobID: string): ScriptJob {
  const job: ScriptJob = {};
  for (const message of messages) {
    if (message.type === "assistant") {
      for (const part of message.content) {
        if (part.type !== "tool" || part.name !== "execute" || part.state.status === "streaming") continue;
        const { input, metadata } = part.state;
        if (metadata?.jobID === jobID && typeof input.code === "string") job.code = input.code;
      }
    } else if (message.type === "synthetic" && message.metadata?.source === "codemode" && message.metadata.jobID === jobID) {
      const end = message.metadata.state;
      if (ENDS.includes(end)) job.result = { output: backgroundNoticeBody(message.text, "codemode"), end: end as ScriptEnd };
    }
  }
  return job;
}
