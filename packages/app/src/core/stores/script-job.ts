// A script job's code and result from its session's history, when the loaded messages do not hold them: pages
// back from the newest message (as the task list's scan does) until the `execute` call that started it. The
// notice that ends a script comes after the call, so it has been passed by then. A read, not a store: nothing is kept.
import { scriptJob, type ScriptJob } from "../model/script-job";
import type { HostStore } from "./host-store";

const PAGE = 100;
/** 1000 messages: a script that began further back than this reads as not found. */
const MAX_PAGES = 10;

export async function readScriptJob(host: HostStore, sessionID: string, jobID: string, signal: AbortSignal): Promise<ScriptJob> {
  const found: ScriptJob = {};
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const read = await host.readMessagePage({ sessionID, limit: PAGE, ...(cursor ? { cursor } : { order: "desc" as const }) }, signal);
    const here = scriptJob(read.data, jobID);
    found.code ??= here.code;
    found.result ??= here.result;
    cursor = read.cursor?.next;
    if (found.code !== undefined || !cursor) break;
  }
  return found;
}
