import { expect, test } from "bun:test";
import { deliveryMode, isRecord, object, record, recordOrEmpty } from "./values.js";

const objects = [{}, { a: 1 }, Object.create(null), new Date(0)];
const others = [null, undefined, [], [{}], "text", "", 0, 1, true, false, Symbol("x"), 1n];

test("isRecord accepts every non-null, non-array object and nothing else", () => {
  for (const value of objects) expect(isRecord(value)).toBe(true);
  for (const value of others) expect(isRecord(value)).toBe(false);
});

test("record returns the very object for objects and undefined for everything else", () => {
  for (const value of objects) expect(record(value)).toBe(value);
  for (const value of others) expect(record(value)).toBeUndefined();
});

test("recordOrEmpty returns the very object for objects and no fields for everything else", () => {
  for (const value of objects) expect(recordOrEmpty(value)).toBe(value);
  for (const value of others) expect(recordOrEmpty(value)).toEqual({});
});

test("object is the strict reader: it copies objects and throws a tool error for the rest", () => {
  const input = { a: 1 };
  const copy = object(input);
  expect(copy).toEqual(input);
  expect(copy).not.toBe(input);
  for (const value of others)
    expect(() => object(value)).toThrow(expect.objectContaining({ message: "Expected an object" }));
});

test("deliveryMode steers unless the caller asks for queue", () => {
  expect(deliveryMode("queue")).toBe("queue");
  expect(deliveryMode("steer")).toBe("steer");
  for (const value of [undefined, null, "", "Queue", "later", 0, {}, ["queue"]])
    expect(deliveryMode(value)).toBe("steer");
});
