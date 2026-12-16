import { expect, test } from "bun:test";
import { ArkErrors } from "arktype/runtime";
import { FallbackOptions } from "#aot/src/model-fallback/model-fallback.schema.js";
import { chainOf, formatReference, nextModel, parseReference } from "./chains";

const chain = [
  "opendesign/deepseek-v4.1-flash-eco",
  "opendesign/deepseek-v4.1-flash",
  "opencode-go/deepseek-v4.1-flash",
].map(parseReference);
const all = new Map([
  ["opendesign/deepseek-v4.1-flash-eco", ["low", "high", "max"]],
  ["opendesign/deepseek-v4.1-flash", ["none", "low", "high", "max"]],
  ["opencode-go/deepseek-v4.1-flash", ["high"]],
]);
const none = () => 0;

test("references keep a model ID's slashes and an optional variant", () => {
  expect(parseReference("openrouter/anthropic/claude#high")).toEqual({
    providerID: "openrouter",
    id: "anthropic/claude",
    variant: "high",
  });
  expect(formatReference(parseReference("openai/gpt-6.2-sol"))).toBe("openai/gpt-6.2-sol");
});

test("a chain is found by its model under any variant; other models have none", () => {
  expect(chainOf([chain], parseReference("opendesign/deepseek-v4.1-flash#max"))).toBe(chain);
  expect(chainOf([chain], parseReference("openai/gpt-6.2-sol"))).toBeUndefined();
});

test("the next model is the first other chain entry the catalog offers and no cooldown holds", () => {
  const failed = parseReference("opendesign/deepseek-v4.1-flash-eco#max");
  expect(nextModel(chain, failed, all, none, 0)).toEqual(
    parseReference("opendesign/deepseek-v4.1-flash#max"),
  );
  // Preference order: an earlier model wins over the ones after the failed one.
  expect(nextModel(chain, parseReference("opendesign/deepseek-v4.1-flash"), all, none, 0)).toEqual(
    parseReference("opendesign/deepseek-v4.1-flash-eco"),
  );
  const cooling = (key: string) => (key.startsWith("opendesign/") ? 10 : 0);
  expect(nextModel(chain, failed, all, cooling, 5)).toEqual(
    parseReference("opencode-go/deepseek-v4.1-flash"),
  );
  // A cooldown that has ended no longer holds.
  expect(nextModel(chain, failed, all, cooling, 10)).toEqual(
    parseReference("opendesign/deepseek-v4.1-flash#max"),
  );
  const offered = new Map([...all].filter(([key]) => key.startsWith("opencode-go/")));
  expect(nextModel(chain, failed, offered, none, 0)).toEqual(
    parseReference("opencode-go/deepseek-v4.1-flash"),
  );
  expect(nextModel(chain, failed, new Map(), none, 0)).toBeUndefined();
});

test("a variant the target lacks gives way to its default; an entry's own variant must exist", () => {
  const onlyGo = new Map([["opencode-go/deepseek-v4.1-flash", ["high"]]]);
  expect(
    nextModel(chain, parseReference("opendesign/deepseek-v4.1-flash#max"), onlyGo, none, 0),
  ).toEqual(parseReference("opencode-go/deepseek-v4.1-flash"));
  const pinned = ["a/one", "b/two#low", "c/three#high"].map(parseReference);
  const offered = new Map([
    ["a/one", ["max"]],
    ["b/two", ["high"]],
    ["c/three", ["high"]],
  ]);
  expect(nextModel(pinned, parseReference("a/one#max"), offered, none, 0)).toEqual(
    parseReference("c/three#high"),
  );
});

test("options take chains of at least two references and a positive whole cooldown", () => {
  expect(FallbackOptions({ chains: [["a/b", "c/d/e#high"]], cooldownSeconds: 60 })).toEqual({
    chains: [["a/b", "c/d/e#high"]],
    cooldownSeconds: 60,
  });
  for (const options of [
    { chains: [["a/b"]] },
    { chains: [["a/b", "no-provider"]] },
    { chains: [["a/b", "c/d#"]] },
    { chains: [["a/b", "c/d"]], cooldownSeconds: 0 },
    { chains: [["a/b", "c/d"]], cooldownSeconds: 1.5 },
    {},
  ])
    expect(FallbackOptions(options)).toBeInstanceOf(ArkErrors);
});
