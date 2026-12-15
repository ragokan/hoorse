import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { render, renderError, toCommandError } from "./index.js";
import type { OutputOptions, SingleResult } from "./index.js";

it("preserves the message of an Error with an RPC code in JSON output", () => {
  const error = Object.assign(
    new Error("Workspace requires Hoorse >=0.8.0. Your daemon is 0.7.2."),
    {
      code: "handler_error",
      requestId: "request-1",
    },
  );
  expect(JSON.parse(renderError(toCommandError(error), { format: "json" }))).toEqual({
    error: {
      code: "handler_error",
      requestId: "request-1",
      message: "Workspace requires Hoorse >=0.8.0. Your daemon is 0.7.2.",
    },
  });
});

describe("render", () => {
  const data = { id: "a1", title: "First" };
  const plain: OutputOptions = { format: "table", noColor: true };
  const result: SingleResult<typeof data> = {
    type: "single",
    data,
    schema: { renderHuman: (single) => `${single.data.id}: ${single.data.title}` },
  };

  it("renders JSON data, or the schema's human text", () => {
    expect(JSON.parse(render(result, { format: "json" }))).toEqual(data);
    expect(render(result, plain)).toBe("a1: First");
  });
});

it("toCommandError gives a plain Error the unknown code and passes a CommandError through", () => {
  expect(toCommandError(new Error("went wrong"))).toMatchObject({
    code: "UNKNOWN_ERROR",
    message: "went wrong",
  });
  const error = { code: "CUSTOM", message: "Custom error" };
  expect(toCommandError(error)).toEqual(error);
});

describe("renderError colour", () => {
  const error = { code: "BOOM", message: "it broke" };
  const envKeys = ["FORCE_COLOR", "NO_COLOR", "NODE_DISABLE_COLORS"] as const;
  const streams = [process.stdout, process.stderr] as const;
  const savedEnv: Record<string, string | undefined> = {};
  const savedTty = new Map<NodeJS.WriteStream, PropertyDescriptor | undefined>();

  const setTty = (stream: NodeJS.WriteStream, value: boolean) =>
    Object.defineProperty(stream, "isTTY", { value, configurable: true });

  // styleText decides on its stream's isTTY and the environment, so fake both instead of
  // needing a PTY.
  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    for (const stream of streams) {
      savedTty.set(stream, Object.getOwnPropertyDescriptor(stream, "isTTY"));
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    for (const stream of streams) {
      const descriptor = savedTty.get(stream);
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else delete (stream as { isTTY?: boolean }).isTTY;
    }
  });

  it("has no ANSI codes when stderr is not a TTY, even if stdout is", () => {
    setTty(process.stdout, true);
    setTty(process.stderr, false);
    expect(renderError(error)).toBe("Error: it broke");
  });

  it("colours the prefix when stderr is a TTY, even if stdout is not", () => {
    setTty(process.stdout, false);
    setTty(process.stderr, true);
    expect(renderError(error)).toBe("\u001b[31mError: \u001b[39mit broke");
  });

  it("never colours with noColor", () => {
    setTty(process.stdout, true);
    setTty(process.stderr, true);
    expect(renderError(error, { noColor: true })).toBe("Error: it broke");
  });
});
