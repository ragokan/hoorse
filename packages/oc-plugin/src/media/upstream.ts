import { Effect } from "effect";
import { diagnosticReason } from "../runtime/problems";
import { budgetBody, type TrimResult } from "./anthropic";
import { NotJson } from "./json-spans";

const MESSAGES = /\/v1\/messages(?:\/count_tokens)?$/;

type Transport = (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;
type Entry = Record<string, unknown>;

interface BudgetLog {
  /** A request the trim failed on and sent as it was. */
  warn?: (entry: Entry) => void;
  /** A request the trim skipped because it is not one it can read. */
  debug?: (entry: Entry) => void;
}

function messagesBody(input: Parameters<typeof fetch>[0], init: RequestInit | undefined) {
  if (init?.method !== "POST" || !(init.body instanceof Uint8Array)) return undefined;
  // cc-proxy forwards with a URL string; a Request is not one of its requests.
  if (typeof input !== "string" && !(input instanceof URL)) return undefined;
  if (!MESSAGES.test(new URL(input).pathname)) return undefined;
  return init.body;
}

function sending(init: RequestInit, body: Uint8Array<ArrayBuffer>): RequestInit {
  const headers = new Headers(init.headers);
  headers.set("content-length", String(body.length));
  return { ...init, headers, body };
}

function logRetry(result: TrimResult) {
  Effect.runSync(
    Effect.logInfo({
      code: "media.request_too_large_retry",
      message:
        "A Claude request was refused as too large; retried once with only the newest images",
      removed: result.removed,
      before: result.before,
      after: result.after,
    }),
  );
}

/**
 * cc-proxy's upstream transport with the image budget: each Messages request goes upstream with
 * its images downscaled and the oldest past the budget replaced by a note, and a request upstream
 * refuses with 413 is sent once more keeping only the newest images. Every other request passes
 * through, and so does any request the budget cannot read or fails on: the body is then sent
 * exactly as it came, with one warning for a failure and one debug line for a skip, per reason.
 *
 * The downscale lives here, and not in the context hook, because claude-agent resumes a Claude
 * session only while the history it hashes is the one it hashed before: images edited in the hook
 * would restart every existing session once.
 */
export function imageBudgetFetch(
  base: Transport = (input, init) => fetch(input, init),
  log: BudgetLog = {},
) {
  const warn = log.warn ?? ((entry: Entry) => Effect.runSync(Effect.logWarning(entry)));
  const debug = log.debug ?? ((entry: Entry) => Effect.runSync(Effect.logDebug(entry)));
  const told = new Set<string>();
  const once = (reason: string, tell: (entry: Entry) => void, entry: Entry) => {
    if (told.has(reason)) return;
    told.add(reason);
    tell({ reason, ...entry });
  };

  async function prepared(init: RequestInit, body: Uint8Array, hard: boolean) {
    const encoding = new Headers(init.headers).get("content-encoding");
    if (encoding && encoding.toLowerCase() !== "identity") {
      once("compressed", debug, {
        code: "media.budget_skipped",
        message: "A compressed Messages request was sent without the image budget",
      });
      return undefined;
    }
    try {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
      } catch {
        // Re-encoding would not give the same bytes back.
        throw new NotJson("not UTF-8");
      }
      const done = await budgetBody(text, { hard });
      return done && { result: done.result, body: new TextEncoder().encode(done.text) };
    } catch (error) {
      if (error instanceof NotJson)
        once("not-json", debug, {
          code: "media.budget_skipped",
          message: "A Messages request that is not JSON was sent without the image budget",
        });
      else
        once("failed", warn, {
          code: "media.budget_failed",
          message: "The image budget failed on a Messages request, which was sent as it came",
          detail: diagnosticReason(error),
        });
      return undefined;
    }
  }

  const wrapped = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const body = messagesBody(input, init);
    if (!body) return base(input, init);
    const budget = await prepared(init!, body, false);
    const response = await base(input, budget ? sending(init!, budget.body) : init);
    if (response.status !== 413) return response;
    const hard = await prepared(init!, body, true);
    if (!hard || hard.body.length >= (budget?.body ?? body).length) return response;
    await response.body?.cancel().catch(() => {});
    logRetry(hard.result);
    return base(input, sending(init!, hard.body));
  };
  const preconnect: typeof fetch.preconnect = (url, options) => fetch.preconnect(url, options);
  return Object.assign(wrapped, { preconnect });
}
