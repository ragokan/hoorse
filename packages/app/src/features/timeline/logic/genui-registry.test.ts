import { describe, expect, test } from "nsh/test";
import type { GenuiBuild } from "../../../trustme/genui/contract";
import { genuiBuild, registerGenui } from "./genui-registry";

const build = { isTool: (name: string) => name === "show_widget", Slot: () => null } as unknown as GenuiBuild;

describe("the GenUI registry", () => {
  test("Hoorse registers no build, so the timeline keeps its standard tool rows", () => {
    expect(genuiBuild()).toBe(null);
  });

  test("a registered build is read until it unregisters", () => {
    const unregister = registerGenui(build);
    expect(genuiBuild()).toBe(build);
    unregister();
    expect(genuiBuild()).toBe(null);
  });
});
