import type { JsonValue } from "@opencode/client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../../config/file";
import { readMcpPresentation, updateMcpPresentation } from "../../config/mcp-presentation";
import { readSettings } from "../../config/read";
import { Editor, writeSettings } from "../../config/write";
import { mutations, roots, values } from "cc-proxy/testing/golden";
import { memoryContext } from "../../runtime/fixtures/storage";
import { outcome, type Probe } from "../probe";
import { seededContext } from "./seeded";

const base = `{
  // existing settings
  "model": "openai/gpt-5",
  "agents": {
    "review": { "description": "Old", "request": { "headers": { "x-key": "saved" } } }
  },
  "mcp": {
    "servers": {
      "docs": { "type": "remote", "url": "https://old.example.invalid", "headers": { "A": "1" } },
      "tool": { "type": "local", "command": ["x"] }
    }
  }
}
`;
const agentSet = {
  op: "agent.set",
  id: "review",
  agent: {
    description: "Reviewer",
    mode: "subagent",
    model: { providerID: "anthropic", model: "claude-opus-5-5" },
    requestHeaders: { "x-key": { keep: true }, "x-new": { value: "v" }, "x-old": { remove: true } },
  },
};
const mcpSet = {
  op: "mcp.set",
  name: "docs",
  displayName: "Docs",
  server: {
    type: "remote",
    url: { keep: true },
    headers: { A: { keep: true }, B: { value: "2" } },
    oauth: true,
    timeout: { execution: 10 },
  },
};
const request = { expectedRevision: "rev", edits: [{ op: "model.set", value: null }] };
const presentation = { revision: "r1", labels: { docs: "Docs", tool: "Tool" } };
const deny = new Proxy(memoryContext(), {
  get() {
    throw new Error("reached");
  },
});

export const configProbes: Record<string, Probe> = {
  "config.parse": {
    cases: () => [
      ...values(
        "text",
        "",
        [],
        [
          "",
          "   ",
          "{}",
          '{"a":1,}',
          '// c\n{"a": [1,2,],}',
          "[]",
          "1",
          "null",
          '"x"',
          "{",
          '{"a":1} x',
          "{'a':1}",
        ],
      ),
    ],
    run: parseConfig,
  },
  "config.edit": {
    cases: () => [
      ...mutations("agent", agentSet, 5),
      ...mutations("mcp", mcpSet, 5),
      ...mutations("model", { op: "model.set", value: "anthropic/claude-opus-5-5#high" }),
      ...mutations("default", { op: "default_agent.set", value: "review" }),
      ...values(
        "ops",
        {},
        [],
        [
          { op: "agent.remove", id: "review" },
          { op: "agent.set", id: "__proto__", agent: {} },
          { op: "agent.set", id: "fresh", agent: {} },
          { op: "mcp.remove", name: "docs" },
          { op: "mcp.set", name: "tool", server: { type: "remote", url: { keep: true } } },
          {
            op: "mcp.set",
            name: "tool",
            server: { type: "remote", url: "https://n.example.invalid" },
          },
          { op: "mcp.set", name: "docs", server: { type: "local", command: ["y"] } },
          { op: "model.set", value: null },
          { op: "default_agent.set", value: null },
          { op: "other" },
        ],
      ),
      ...roots,
    ],
    run: (edit) => {
      const editor = new Editor(base);
      editor.apply(edit);
      return editor.text;
    },
  },
  "config.presentation.read": {
    cases: () => [
      ...mutations("names", presentation, 4, (path) =>
        path.startsWith("labels.") ? "none" : "types",
      ),
      ...roots,
      ...values("names", presentation, ["labels", "docs"], ["", " ", "\t", "ok"]),
    ],
    run: async (value: JsonValue | undefined) => {
      const file = "/tmp/opencode.jsonc";
      const { ctx } = seededContext(`config.mcp.names/${encodeURIComponent(file)}`, value);
      return readMcpPresentation(ctx, file);
    },
  },
  "config.presentation.update": {
    cases: () => [
      ...mutations(
        "edits",
        [
          { op: "mcp.set", name: "docs", displayName: "New docs" },
          { op: "mcp.remove", name: "tool" },
          { op: "agent.set", name: 1 },
        ],
        4,
        (path) => (/^\[\d+\]$/.test(path) ? "none" : "types"),
      ),
      ...roots.filter(([, value]) => Array.isArray(value)),
    ],
    run: (edits: Record<string, unknown>[]) => {
      const next = updateMcpPresentation(presentation, edits);
      return next === presentation ? "unchanged" : next && { labels: next.labels };
    },
  },
  "config.write.request": {
    cases: () => [
      ...mutations("request", request, 4, "none"),
      ...roots,
      // A missing file's revision is "": the only expectedRevision that reaches the write.
      ...values("request", request, ["expectedRevision"], [""]),
    ],
    run: async (input) => {
      const previous = process.env.XDG_CONFIG_HOME;
      const home = mkdtempSync(join(tmpdir(), "oci-golden-"));
      process.env.XDG_CONFIG_HOME = home;
      try {
        // The write is done; the fake context cannot reload native config, which is where it throws.
        const ctx = memoryContext();
        const reload = new Error("Native reload unreachable");
        Object.defineProperty(ctx, "location", {
          get() {
            throw reload;
          },
        });
        return await writeSettings(ctx, input, async () => {}).catch((error) => {
          if (error === reload) return "written, native reload unreachable";
          throw error;
        });
      } finally {
        if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
        else process.env.XDG_CONFIG_HOME = previous;
        rmSync(home, { recursive: true, force: true });
      }
    },
  },
  "config.read.request": {
    cases: () => [
      ...mutations("request", { directory: "/tmp/oci-golden-none" }),
      ...roots,
      ...values("request", {}, ["directory"], ["relative/dir", "/abs", "", undefined]),
    ],
    run: (input) => outcome(() => readSettings(deny, input)),
  },
};
