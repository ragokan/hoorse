import { describe, expect, test } from "bun:test";
import { CARD_KINDS, parseCardInput, readCards } from "./cards";

const NOW = 1_700_000_000_000;
const ok = (input: unknown) => {
  const result = parseCardInput(input, NOW);
  if ("error" in result) throw new Error(result.error);
  return result.card;
};
const refused = (input: unknown) => {
  const result = parseCardInput(input, NOW);
  if (!("error" in result)) throw new Error("expected a refusal");
  return result.error;
};

describe("dashboard cards", () => {
  test("a number card is a Stat: the title is its label, and a small tile unless told", () => {
    expect(
      ok({
        id: "unread-mail",
        kind: "number",
        title: "Unread mail",
        value: 12,
        delta: "-3",
        trend: "down",
        spark: [15, 14, 12],
      }),
    ).toEqual({
      id: "unread-mail",
      kind: "number",
      title: "Unread mail",
      size: "small",
      props: { label: "Unread mail", value: 12, delta: "-3", trend: "down", spark: [15, 14, 12] },
      updatedAt: NOW,
    });
  });

  test("a chart card is the Chart's props, wide by default, checked against the catalog", () => {
    const card = ok({
      id: "spend",
      kind: "chart",
      title: "Spending",
      chart: { variant: "hbar", data: [{ label: "Rent", value: 1200 }] },
    });
    expect(card).toMatchObject({ kind: "chart", size: "wide", props: { variant: "hbar" } });
    expect(
      refused({ id: "spend", kind: "chart", title: "Spending", chart: { variant: "donut" } }),
    ).toContain("expected one of");
    expect(refused({ id: "spend", kind: "chart", title: "Spending" })).toContain("chart");
  });

  test("a note card is Markdown; empty or oversized notes are refused", () => {
    expect(
      ok({ id: "tip", kind: "note", title: "Tip", text: "Water the plants", size: "large" }),
    ).toMatchObject({ size: "large", props: { value: "Water the plants" } });
    expect(refused({ id: "tip", kind: "note", title: "Tip", text: "  " })).toContain("text");
    expect(refused({ id: "tip", kind: "note", title: "Tip", text: "x".repeat(2_001) })).toContain(
      "2000",
    );
  });

  test("the fields are checked, each refusal saying what to fix", () => {
    expect(refused({ id: "Bad Id", kind: "note", title: "T", text: "x" })).toContain("id");
    expect(refused({ id: "a", kind: "gauge", title: "T" })).toContain(CARD_KINDS.join(", "));
    expect(refused({ id: "a", kind: "number", title: "", value: 1 })).toContain("title");
    expect(refused({ id: "a", kind: "number", title: "T", value: 1, size: "huge" })).toContain(
      "size",
    );
    expect(refused({ id: "a", kind: "number", title: "T" })).toContain("value");
    expect(refused("a card")).toContain("fields");
  });

  test("reading a file keeps the well-formed cards in order and drops a damaged one, a repeated id or the 13th", () => {
    const card = (id: string) => ({
      id,
      kind: "note",
      title: "T",
      size: "wide",
      props: { value: "x" },
      updatedAt: 1,
    });
    expect(
      readCards({ cards: [card("a"), { id: "b" }, card("a"), card("c")] }).map((entry) => entry.id),
    ).toEqual(["a", "c"]);
    expect(readCards({ cards: Array.from({ length: 15 }, (_, i) => card("c" + i)) })).toHaveLength(
      12,
    );
    expect(readCards("nonsense")).toEqual([]);
    expect(readCards(null)).toEqual([]);
  });
});
