import { describe, expect, test as it, test } from "nsh/test";
import { each, extReady, until } from "../test-support";
import { connectionStatus, notRunning } from "./connection-failure";
import { FOLDERS, FIXTURE_CONTROL, fixtureTransport } from "../../fixtures";
import { createMcpActions } from "./actions";
import { hostMcp, mcpProjectOptions } from "./store";

describe("MCP connection failures", () => {
  const refused = "ECONNREFUSED: Unable to connect. Is the computer able to access the url?";
  const remote = { type: "remote", url: "http://127.0.0.1:9222/mcp" };
  const failed = (error: string) => ({ status: "failed", error }) as const;

  each([
    "MCP error -32603: upstream MCP server session expired: browseros",
    "Gateway reports MCP server session expired: browseros",
    "mcp server session expired: browseros",
  ])("does not mistake relayed or non-native expiry text for this server's expiry: %s", (error) => {
    expect(connectionStatus({ enabled: true, connection: failed(error) }).label).toBe("Failed");
  });

  it("uses the same concise failure status in Settings and the composer", () => {
    expect(
      connectionStatus({ enabled: true, connection: failed(refused), definition: remote }).label,
    ).toBe("Not running");
    expect(
      connectionStatus({ enabled: true, connection: failed("MCP server session expired: browseros") })
        .label,
    ).toBe("Expired");
    expect(connectionStatus({ enabled: true, connection: failed("Request timed out") })).toEqual({
      label: "Failed",
      detail: "Request timed out",
    });
    expect(
      connectionStatus({
        enabled: false,
        connection: failed("MCP server session expired: browseros"),
      }).label,
    ).toBe("Disabled");
    expect(
      connectionStatus({
        enabled: true,
        connection: failed("Error POSTing to endpoint: Not Found (HTTP 404)"),
      }).label,
    ).toBe("Failed");
  });

  describe("notRunning", () => {
    it("reports a refused connection to a remote endpoint with its host and port", () => {
      expect(notRunning(failed(refused), remote)).toEqual({
        endpoint: "127.0.0.1:9222",
        detail: refused,
      });
    });

    it("names the scheme's default port and brackets IPv6 hosts", () => {
      expect(
        notRunning(failed(refused), { type: "remote", url: "https://mcp.example.com/" }),
      ).toMatchObject({
        endpoint: "mcp.example.com:443",
      });
      expect(
        notRunning(failed(refused), { type: "remote", url: "http://localhost/mcp" }),
      ).toMatchObject({
        endpoint: "localhost:80",
      });
      expect(
        notRunning(failed(refused), { type: "remote", url: "http://[::1]:7/mcp" }),
      ).toMatchObject({
        endpoint: "[::1]:7",
      });
    });

    each([
      ["a closed stream", `Connection closed: ${refused}`],
      ["a stream reconnect", `Connection closed: Failed to reconnect SSE stream: ${refused}`],
      ["a version probe", `Version negotiation probe failed: ${refused}`],
    ])("recognizes the refusal inside %s", (_name, error) => {
      expect(notRunning(failed(error), remote)?.detail).toBe(error);
    });

    each([
      ["DNS failure", "getaddrinfo ENOTFOUND mcp.example.com"],
      ["timeout", "ETIMEDOUT: Connection timed out"],
      ["request timeout", "Request timed out"],
      ["reset", "ECONNRESET: The socket connection was closed unexpectedly."],
      ["TLS", "UNABLE_TO_VERIFY_LEAF_SIGNATURE: unable to verify the first certificate"],
      ["self-signed TLS", "DEPTH_ZERO_SELF_SIGNED_CERT: self signed certificate"],
      ["bare Bun hint", "Unable to connect. Is the computer able to access the url?"],
      ["HTTP 401", "Error POSTing to endpoint: Unauthorized (HTTP 401)"],
      ["a gateway's upstream refusal", "Error POSTing to endpoint: ECONNREFUSED (HTTP 502)"],
      ["an upstream refusal in a protocol error", "connect ECONNREFUSED 127.0.0.1:5432"],
      ["a server error naming the code", "MCP error -32603: Internal error: ECONNREFUSED"],
      ["protocol", 'Unsupported protocol version; the server supports 2025-03-26. Set "protocol".'],
      ["a closed connection", "Connection closed"],
    ])("leaves %s as its own failure", (_name, error) => {
      expect(notRunning(failed(error), remote)).toBeUndefined();
    });

    it("leaves other statuses alone", () => {
      expect(notRunning({ status: "needs_auth", error: refused }, remote)).toBeUndefined();
      expect(notRunning({ status: "connected" }, remote)).toBeUndefined();
      expect(notRunning({ status: "pending" }, remote)).toBeUndefined();
      expect(notRunning(undefined, remote)).toBeUndefined();
    });

    it("does not claim a port for a local command or an unreadable endpoint", () => {
      const local = { type: "local", command: ["bunx", "mcp-remote"] };
      expect(notRunning(failed(refused), local)).toBeUndefined();
      expect(notRunning(failed(refused), { type: "remote" })).toBeUndefined();
      expect(notRunning(failed(refused), { type: "remote", url: "not a url" })).toBeUndefined();
    });
  });
});

describe("MCP store", () => {
  describe("host catalog", () => {
    test("lists servers in name order with their hints, and toggles the host default", async () => {
      const { core, host, ext } = await extReady();
      const mcp = hostMcp(host);
      const release = mcp.retain();
      await until(() => mcp.state().phase === "ready", "the catalog read");
      expect(mcp.rows().map((row) => [row.name, row.displayName, row.hint])).toEqual([
        ["docs", "Docs", "Stdio. Default on"],
        ["github", "GitHub", "HTTP. Default on"],
        ["sentry", "sentry", "Defined outside host settings"],
      ]);
      expect(mcp.writable(true)).toBe(true);
      await mcp.setDefaultEnabled("github", false);
      expect(ext.config.mcp.github!.value).toEqual({ type: "remote", url: "https://api.githubcopilot.com/mcp/", disabled: true });
      await until(() => mcp.rows().find((row) => row.name === "github")!.hint === "HTTP. Default off", "the re-read");
      await mcp.remove("docs");
      expect(ext.config.mcp.docs).toBeUndefined();
      release();
      core.dispose();
    });

    test("offers every project but the control folder", async () => {
      const { core, host } = await extReady();
      const mcp = hostMcp(host);
      const release = mcp.retain();
      await until(() => mcp.state().phase === "ready", "the catalog read");
      const options = mcp.projectOptions();
      expect(options.some((option) => option.id === FIXTURE_CONTROL)).toBe(false);
      expect(options.find((option) => option.id === FOLDERS.aurora)?.label).toBe("Aurora");
      expect(mcpProjectOptions([{ canonical: "/a/b/" }], null)).toEqual([]);
      expect(mcpProjectOptions([{ canonical: "/a/repo" }], "/c")[0]!.label).toBe("repo");
      release();
      core.dispose();
    });

    test("leaves out the projects the user hid and the throwaway ones the host marked", async () => {
      const { core, host } = await extReady();
      const mcp = hostMcp(host);
      const release = mcp.retain();
      await until(() => mcp.state().phase === "ready", "the catalog read");
      await host.hideProject("prj_harbor");
      Object.assign(fixtureTransport(core).data.projects.find((project) => project.id === "prj_lab")!, { temporary: true });
      await host.retryProjects();
      const folders = mcp.projectOptions().map((option) => option.id);
      expect(folders).toContain(FOLDERS.aurora);
      expect(folders).not.toContain(FOLDERS.harbor);
      expect(folders).not.toContain(FOLDERS.lab);
      release();
      core.dispose();
    });
  });

  describe("project folder", () => {
    test("shows each server's project state and connection", async () => {
      const { core, host } = await extReady();
      const mcp = hostMcp(host);
      const folder = mcp.folder(FOLDERS.aurora);
      const releases = [mcp.retain(), folder.retain()];
      await until(() => folder.rows().length === 3, "the folder rows");
      const rows = Object.fromEntries(folder.rows().map((row) => [row.name, row]));
      expect(rows.github!.hint).toBe("From host default. Connected");
      expect(rows.docs!.status).toEqual({ label: "Failed", detail: "MCP error -32000: Connection closed" });
      expect(rows.sentry!.hint).toBe("From host default. Disabled");
      expect(host.events.demand().folders).toContain(FOLDERS.aurora);
      releases.forEach((release) => release());
      core.dispose();
    });

    test("sets, inherits and reconnects with the acknowledged policy", async () => {
      const { core, host, ext } = await extReady();
      const folder = hostMcp(host).folder(FOLDERS.harbor);
      const release = folder.retain();
      await until(() => folder.rows().length === 3, "the folder rows");
      await folder.setEnabled("sentry", true);
      const sentry = () => folder.rows().find((row) => row.name === "sentry")!;
      expect(sentry().enabled).toBe(true);
      expect(sentry().overridden).toBe(true);
      expect(sentry().status.label).toBe("Not running");
      expect(sentry().status.endpoint).toBe("127.0.0.1:8123");
      expect(ext.mcpOverrides.get(FOLDERS.harbor)).toEqual({ sentry: true });
      await folder.inherit("sentry");
      expect(sentry().enabled).toBe(false);
      expect(sentry().canReset).toBe(false);
      await folder.reconnect("docs");
      await until(() => folder.rows().find((row) => row.name === "docs")!.status.label === "Connected", "the reconnect");
      release();
      core.dispose();
    });

    test("a revision conflict fails; the action tracker's retry re-reads the revision first", async () => {
      const { core, host, ext } = await extReady();
      const folder = hostMcp(host).folder(FOLDERS.lab);
      const release = folder.retain();
      await until(() => folder.rows().length === 3, "the folder rows");
      ext.mcpRevisions.set(FOLDERS.lab, 7);
      const actions = createMcpActions();
      expect(await actions.run("save", () => folder.setEnabled("github", false), () => folder.setEnabled("github", false, true))).toBe(false);
      const failed = actions.getState().save!;
      expect(failed.status === "failed" && failed.error.message).toBe("The MCP selection changed. Refresh and try again.");
      expect(await actions.retry("save")).toBe(true);
      expect(ext.mcpOverrides.get(FOLDERS.lab)).toEqual({ github: false });
      actions.close();
      release();
      core.dispose();
    });
  });
});
