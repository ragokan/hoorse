import { expect, spyOn, test } from "bun:test";
import { printError, toCommandError } from "./output.js";

test("an Error with an RPC code keeps its message in the printed JSON", () => {
  const error = Object.assign(
    new Error("Workspace requires Hoorse >=0.8.0. Your daemon is 0.7.2."),
    {
      code: "handler_error",
      requestId: "request-1",
    },
  );
  const written: string[] = [];
  const write = spyOn(process.stderr, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  try {
    printError(error);
  } finally {
    write.mockRestore();
  }
  expect(JSON.parse(written.join(""))).toEqual({
    error: {
      code: "handler_error",
      requestId: "request-1",
      message: "Workspace requires Hoorse >=0.8.0. Your daemon is 0.7.2.",
    },
  });
});

test("toCommandError gives a plain Error the unknown code and passes a CommandError through", () => {
  expect(toCommandError(new Error("went wrong"))).toMatchObject({
    code: "UNKNOWN_ERROR",
    message: "went wrong",
  });
  const error = { code: "CUSTOM", message: "Custom error" };
  expect(toCommandError(error)).toEqual(error);
});
