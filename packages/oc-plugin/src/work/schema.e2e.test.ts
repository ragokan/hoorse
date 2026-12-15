import { expect, test } from "bun:test";
import { join } from "node:path";
import { startOpenCode } from "../../test-utils/opencode";
import { workStateMethods } from "./rpc";
import { schemaProbeResponses } from "./fixtures/schema-probe/responses";

/**
 * The strict `work.state` output schema, exercised over the real RPC path with a registered handler
 * returning the maximal responses. If the schema rejected any field, the RPC would refuse the reply.
 */
test("work.state's strict output schema accepts the maximal response shapes and round-trips them unchanged", async () => {
  const probe = join(import.meta.dir, "fixtures/schema-probe");
  const service = await startOpenCode({ plugins: [probe], config: { snapshots: false } });
  try {
    for (const [sessionID, expected] of Object.entries(schemaProbeResponses)) {
      const reply = await service.client.rpc.call({
        rpcID: "opencode-improved",
        method: "work.state",
        input: { sessionID },
        location: { directory: service.directory },
      });
      expect(reply.output).toEqual(expected);
      // The maximal tree carries every optional link field, a last commit, a branch PR and a remote.
      if (sessionID === "ses_tree_maximal") {
        const output = reply.output as typeof expected;
        expect(output.links["acme/widget#680"]).toMatchObject({
          checks: { passed: 7, total: 9, state: "fail", failed: expect.any(Array) },
          review: "changes",
          merge: "review",
          base: "acme/widget#679",
        });
        expect(output.repo).toMatchObject({
          kind: "tree",
          checkout: {
            last: { sha: expect.any(String), subject: expect.any(String), at: expect.any(Number) },
            pr: { ref: expect.any(String), number: expect.any(Number), checks: expect.any(Object) },
            remote: "acme/widget",
          },
        });
      }
      if (sessionID === "ses_checkouts_maximal") {
        const output = reply.output as typeof expected;
        expect(output.repo).toMatchObject({ kind: "checkouts", root: "rendair" });
        if (output.repo?.kind !== "checkouts") throw new Error("expected checkouts");
        expect(output.repo.shown).toHaveLength(2);
        expect(output.repo.others).toHaveLength(2);
      }
    }
    // The host may strip undeclared output fields instead of refusing: either way they never reach the caller.
    const extra = await service.client.rpc.call({
      rpcID: "opencode-improved",
      method: "work.state",
      input: { sessionID: "ses_extra" },
      location: { directory: service.directory },
    });
    expect(extra.output).not.toHaveProperty("extra");
  } finally {
    await service.stop();
  }
}, 60_000);

/**
 * Every object schema the output declares, at every depth: named properties, array items, union
 * branches and the values of maps (the `links` map has arbitrary keys, so the map itself is not
 * strict, but each value it holds is).
 */
function objectSchemas(
  schema: unknown,
  out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (Array.isArray(schema)) {
    for (const item of schema) objectSchemas(item, out);
    return out;
  }
  if (typeof schema !== "object" || schema === null) return out;
  const node = schema as Record<string, unknown>;
  // A map (arbitrary keys, like `links`) declares no properties and has a schema as its
  // additionalProperties: it is not strict itself, but the values it holds must be.
  const isMap =
    node.additionalProperties !== undefined && typeof node.additionalProperties === "object";
  if (!isMap && (node.type === "object" || "properties" in node)) out.push(node);
  const properties = node.properties;
  if (typeof properties === "object" && properties !== null)
    for (const value of Object.values(properties)) objectSchemas(value, out);
  if (node.items !== undefined) objectSchemas(node.items, out);
  for (const branch of ["anyOf", "oneOf"] as const)
    if (Array.isArray(node[branch])) objectSchemas(node[branch], out);
  // A map's additionalProperties is a schema (the links map): recurse into its values.
  if (typeof node.additionalProperties === "object" && node.additionalProperties !== null)
    objectSchemas(node.additionalProperties, out);
  return out;
}

test("every object in work.state's output schema is strict (additionalProperties: false)", () => {
  const output = workStateMethods["work.state"].output as Record<string, unknown>;
  expect(output.required).toEqual(["links", "repo", "gh"]);
  const nodes = objectSchemas(output);
  // Top level, LinkState, ChecksSummary, BranchPr, CheckoutState, LastCommit, otherCheckout and
  // both repoState branches: every one strict.
  expect(nodes.length).toBeGreaterThanOrEqual(9);
  for (const node of nodes) expect(node.additionalProperties).toBe(false);
  // The links map is keyed by ref and holds a strict LinkState as each value.
  const links = (output.properties as Record<string, unknown>).links as Record<string, unknown>;
  expect(links.additionalProperties).toMatchObject({ type: "object", additionalProperties: false });
  expect(nodes).toContain(links.additionalProperties as Record<string, unknown>);
});
