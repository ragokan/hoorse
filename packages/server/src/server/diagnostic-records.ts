import { stripVTControlCharacters } from "node:util";
import { redactText } from "@hoorse/protocol/problem-log";

export interface DiagnosticMetadata {
  kind: "exception" | "log_record" | "lifecycle" | "listening";
  nativeLevel?: "trace" | "debug" | "info" | "warn" | "error" | "fatal";
  exception?:
    | "Error"
    | "TypeError"
    | "SyntaxError"
    | "RangeError"
    | "ReferenceError"
    | "AggregateError"
    | "EvalError"
    | "URIError";
}

const EXCEPTIONS = [
  "Error",
  "TypeError",
  "SyntaxError",
  "RangeError",
  "ReferenceError",
  "AggregateError",
  "EvalError",
  "URIError",
] as const;
const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
const PRIVATE_BLOCK =
  /(?:^|\n)\s*(?:export\s+)?(?:[A-Z][A-Z0-9_]*\s*=|["']?(?:env|environment|config|configuration|headers|credentials|password|passwd|token|secret|api[_-]?key|authorization)["']?\s*[:=])/i;

/** Only fixed enum values leave this classifier, never native text, fields or stack frames. */
export function nativeDiagnostic(record: string): DiagnosticMetadata | null {
  const exception = EXCEPTIONS.find((name) => record.startsWith(`${name}:`));
  if (exception) return { kind: "exception", exception, nativeLevel: "error" };
  const prefix = record.match(/^(TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\s/);
  const nativeLevel = LEVELS.find((level) => level.toUpperCase() === prefix?.[1]);
  if (nativeLevel) return { kind: "log_record", nativeLevel };
  try {
    const value: unknown = JSON.parse(record);
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const allowed = new Set([
      "level",
      "time",
      "timestamp",
      "msg",
      "message",
      "name",
      "service",
      "module",
      "pid",
      "hostname",
      "error",
      "err",
      "code",
    ]);
    if (!Object.keys(value).every((key) => allowed.has(key))) return null;
    const level = Reflect.get(value, "level");
    const index =
      typeof level === "number"
        ? [10, 20, 30, 40, 50, 60].indexOf(level)
        : LEVELS.findIndex((name) => name === level);
    if (
      index < 0 ||
      typeof (Reflect.get(value, "msg") ?? Reflect.get(value, "message")) !== "string"
    )
      return null;
    return { kind: "log_record", nativeLevel: LEVELS[index]! };
  } catch {
    return null;
  }
}

/** Bounded multiline inspection is defense in depth. Privacy does not depend on its boundaries:
 * even a delayed/unrecognized continuation can emit only fixed metadata or an omission count. */
export function captureDiagnosticRecords(options: {
  code: "opencode.stderr" | "daemon.manager.output";
  secrets: readonly string[];
  budget: number;
  describe(record: string): DiagnosticMetadata | null;
  write(fields: Record<string, unknown>): void;
}) {
  let line = "",
    record = "";
  let oversized = false,
    limited = false,
    bytes = 0;
  const omitted = new Map<string, number>();
  function emit(fields: Record<string, unknown>) {
    if (limited) return;
    bytes += Buffer.byteLength(JSON.stringify(fields)) + 256;
    if (bytes > options.budget) {
      limited = true;
      options.write({ code: `${options.code}.limit`, limitBytes: options.budget });
    } else options.write(fields);
  }
  function omit(reason: "private_record" | "unclassified" | "oversized") {
    const count = (omitted.get(reason) ?? 0) + 1;
    omitted.set(reason, count);
    if (count === 1) emit({ code: `${options.code}.omitted`, reason, count: 1 });
  }
  function finishRecord() {
    const original = stripVTControlCharacters(record).trim();
    record = "";
    if (oversized) {
      oversized = false;
      omit("oversized");
      return;
    }
    if (!original) return;
    let redacted = original;
    for (const secret of options.secrets)
      if (secret) redacted = redacted.replaceAll(secret, "[REDACTED]");
    redacted = redactText(redacted);
    if (redacted !== original || PRIVATE_BLOCK.test(original)) {
      omit("private_record");
      return;
    }
    const metadata = options.describe(redacted);
    if (metadata) emit({ code: options.code, ...metadata });
    else omit("unclassified");
  }
  function acceptLine() {
    const next = line;
    line = "";
    if (!next.trim()) {
      finishRecord();
      return;
    }
    // An oversized drop empties `record` but leaves its omission open, so it also ends here.
    if ((record || oversized) && options.describe(stripVTControlCharacters(next).trimEnd()))
      finishRecord();
    if (record.length + next.length > 8192) {
      oversized = true;
      record = "";
    } else if (!oversized) record += next;
  }
  const flush = () => {
    if (line) acceptLine();
    finishRecord();
  };
  return {
    push(chunk: string) {
      if (limited) return;
      for (const part of chunk.split(/(?<=\n)/)) {
        if (line.length + part.length > 4096) {
          // Preserve the pending record only when the bounded prefix starts a new one.
          if (
            record &&
            !oversized &&
            options.describe(
              stripVTControlCharacters(line + part.slice(0, 4096 - line.length)).trimEnd(),
            )
          )
            finishRecord();
          oversized = true;
          line = "";
        } else line += part;
        if (part.endsWith("\n")) acceptLine();
      }
    },
    flush,
    end() {
      flush();
      for (const [reason, count] of omitted)
        if (count > 1) emit({ code: `${options.code}.omitted`, reason, count: count - 1 });
    },
  };
}

/** Feeds stdin to `capture` until it closes, flushing a record after 25 ms without output. */
export async function drainStdin(capture: ReturnType<typeof captureDiagnosticRecords>) {
  process.stdin.setEncoding("utf8");
  let quiet: ReturnType<typeof setTimeout> | undefined;
  for await (const chunk of process.stdin) {
    clearTimeout(quiet);
    capture.push(String(chunk));
    quiet = setTimeout(capture.flush, 25);
  }
  clearTimeout(quiet);
  capture.end();
}
