import { expect, test } from "bun:test";
import {
  isNativeError,
  isSessionNotFound,
  locationGone,
  missingLocation,
  missingSession,
} from "./native-errors.js";

class Tagged extends Error {
  readonly location?: unknown;
  constructor(
    readonly _tag: string,
    location?: unknown,
  ) {
    super(_tag);
    if (location !== undefined) this.location = location;
  }
}

test("a native error is identified by its tag, whether or not it is an Error", () => {
  expect(isNativeError(new Tagged("MessageNotFoundError"), "MessageNotFoundError")).toBe(true);
  expect(isNativeError({ _tag: "InboxConflictError" }, "InboxConflictError")).toBe(true);
  expect(isNativeError(new Tagged("A"), "B", "A")).toBe(true);
  expect(isNativeError(new Tagged("A"), "B")).toBe(false);
  expect(isNativeError(new Tagged("A"))).toBe(false);
});

test("only the tag identifies an error: not its message, name or a non-string tag", () => {
  expect(isNativeError(new Error("SessionNotFoundError"), "SessionNotFoundError")).toBe(false);
  expect(isNativeError({ name: "SessionNotFoundError" }, "SessionNotFoundError")).toBe(false);
  expect(isNativeError({ _tag: 1 }, "1")).toBe(false);
  for (const value of [null, undefined, "SessionNotFoundError", 0, [], ["SessionNotFoundError"]])
    expect(isNativeError(value, "SessionNotFoundError")).toBe(false);
});

test("a missing session reads as undefined and every other failure rethrows", async () => {
  expect(isSessionNotFound(new Tagged("SessionNotFoundError"))).toBe(true);
  expect(isSessionNotFound(new Tagged("FormNotFoundError"))).toBe(false);
  expect(
    await Promise.reject(new Tagged("SessionNotFoundError")).catch(missingSession),
  ).toBeUndefined();
  const other = new Tagged("FormNotFoundError");
  await expect(Promise.reject(other).catch(missingSession)).rejects.toBe(other);
  const plain = new Error("transport");
  await expect(Promise.reject(plain).catch(missingSession)).rejects.toBe(plain);
});

const named = (directory: unknown) => new Tagged("LocationNotFoundError", { directory });

test("a Location error naming the observed folder reads as undefined", async () => {
  expect(
    await Promise.reject(named("/work/tree")).catch(missingLocation("/work/tree")),
  ).toBeUndefined();
  expect(locationGone({ _tag: "LocationNotFoundError", location: { directory: "/a" } }, "/a")).toBe(
    true,
  );
});

test("a Location error that names another folder, or none, is not this member's and rethrows", async () => {
  for (const error of [
    named("/work/elsewhere"),
    named("/work/tree/"),
    named(""),
    named(undefined),
    named(7),
    new Tagged("LocationNotFoundError"),
    Object.assign(new Tagged("LocationNotFoundError"), { location: "/work/tree" }),
    Object.assign(new Tagged("LocationNotFoundError"), { location: null }),
  ])
    await expect(Promise.reject(error).catch(missingLocation("/work/tree"))).rejects.toBe(error);
});

test("without an observed Location no error is verified as the member's", async () => {
  const error = named("/work/tree");
  await expect(Promise.reject(error).catch(missingLocation(undefined))).rejects.toBe(error);
  expect(locationGone(error, undefined)).toBe(false);
});

test("only a lone, tagged Location error can be a missing Location", async () => {
  for (const error of [
    new Tagged("SessionNotFoundError", { directory: "/work/tree" }),
    new Tagged("ServiceUnavailableError", { directory: "/work/tree" }),
    Object.assign(new Error("LocationNotFoundError"), { location: { directory: "/work/tree" } }),
    // `joined` wraps simultaneous failures: only a lone, tagged error is a missing Location.
    new AggregateError([named("/work/tree")], "Plugin work failed"),
  ])
    await expect(Promise.reject(error).catch(missingLocation("/work/tree"))).rejects.toBe(error);
});
