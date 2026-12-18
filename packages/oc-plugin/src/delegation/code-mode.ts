import type { Options } from "@opencode/plugin/promise/tool";

/**
 * Read, wait, cancel and archive tools are reached inside `execute` as
 * `tools.delegation.<name>(input)`. Launching follows OpenCode's native direct placement, and
 * sending keeps its established direct name.
 */
export const delegationNamespace = {
  name: "delegation",
  description:
    "Inspect, wait for, cancel and archive delegated subagents; check same-host peer status. Launching and sending stay direct tools.",
} as const;

/**
 * The tools an agent needs on sight: how to wait for a child and read it. OpenCode lists a pinned
 * tool's whole signature in every request and leaves the others to `search` (the namespace line
 * says so), which is one `execute` turn on first use. Pinning all of them cost about 4,000
 * characters of every request, a subagent's included, for tools used rarely.
 */
const PINNED = new Set(["subagent_wait", "subagent_status"]);

/**
 * A fresh object per registration: the editor may replace options but never shares ours. The
 * permission action stays the tool's own name, not its namespaced ID, so a deny rule for
 * `subagent_wait` still removes it from the catalog and from direct listings.
 */
export function delegationCodeMode(permission: string): Options {
  return {
    codemode: { pinned: PINNED.has(permission) },
    namespace: delegationNamespace.name,
    permission,
  };
}

/** How agents call a tool in this namespace inside `execute`, for descriptions and guidance. */
export function delegationCall(name: string): string {
  return `tools.${delegationNamespace.name}.${name}`;
}

/**
 * The name OpenCode lists the tool under when an Agent denies `execute` and Code Mode tools become
 * direct tools: the namespace and the name, joined by an underscore.
 */
export function delegationDirectName(name: string): string {
  return `${delegationNamespace.name}_${name}`;
}

/**
 * Tools named in both conventions, briefly: "tools.delegation.a or tools.delegation.b (delegation_a
 * or delegation_b when execute is unavailable)". For descriptions that mention tools without a call.
 */
export function delegationNames(...names: string[]): string {
  const calls = names.map(delegationCall).join(" or ");
  const direct = names.map(delegationDirectName).join(" or ");
  return `${calls} (${direct} when execute is unavailable)`;
}

/**
 * A call to one of these tools in both conventions, for text an agent acts on: inside `execute`,
 * or as the direct tool when `execute` is unavailable. `input` is the argument list, as written.
 */
export function delegationUsage(name: string, input = ""): string {
  return `${delegationCall(name)}(${input}) inside execute, or ${delegationDirectName(name)} as a direct tool when execute is unavailable`;
}
