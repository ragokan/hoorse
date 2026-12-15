import { expect, mock, test } from "bun:test";
import { createListenerSet } from "./listener-set.js";

test("notifies every listener with the arguments until it unsubscribes", () => {
  const listeners = createListenerSet<[number, string]>();
  const a = mock((_n: number, _s: string) => {});
  const b = mock((_n: number, _s: string) => {});
  const offA = listeners.subscribe(a);
  listeners.subscribe(b);
  listeners.notify(1, "x");
  offA();
  listeners.notify(2, "y");
  expect(a.mock.calls).toEqual([[1, "x"]]);
  expect(b.mock.calls).toEqual([
    [1, "x"],
    [2, "y"],
  ]);
  expect(listeners.size).toBe(1);
});

test("keeps subscribe and notify stable when detached from the set", () => {
  const listeners = createListenerSet();
  const { subscribe, notify } = listeners;
  expect(subscribe).toBe(listeners.subscribe);
  const seen: string[] = [];
  subscribe(() => seen.push("called"));
  notify();
  expect(seen).toEqual(["called"]);
});

test("runs first when the set fills and last when it empties", () => {
  const order: string[] = [];
  const listeners = createListenerSet({
    first: () => {
      order.push(`first:${listeners.size}`);
    },
    last: () => {
      order.push(`last:${listeners.size}`);
    },
  });
  const listener = () => {};
  const offA = listeners.subscribe(listener);
  listeners.subscribe(listener);
  const offB = listeners.subscribe(() => {});
  offA();
  offA();
  offB();
  const offC = listeners.subscribe(() => {});
  offC();
  expect(order).toEqual(["first:1", "last:0", "first:1", "last:0"]);
});

test("lets first notify the listener that started it", () => {
  const seen: string[] = [];
  const listeners = createListenerSet({
    first: () => {
      listeners.notify();
    },
  });
  listeners.subscribe(() => seen.push("started"));
  expect(seen).toEqual(["started"]);
});

test("clear drops listeners without running last", () => {
  const last = mock(() => {});
  const listener = mock(() => {});
  const listeners = createListenerSet({ last });
  listeners.subscribe(listener);
  listeners.clear();
  listeners.notify();
  expect(listener).not.toHaveBeenCalled();
  expect(last).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
});
