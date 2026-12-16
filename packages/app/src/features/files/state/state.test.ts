// Merged from several smaller test files (app-features-a): each former file keeps its tests under its own describe.
// Run: nsh test src/features/files/state/state.test.ts
import { expect, test, describe } from "nsh/test";
import type { HostStore } from "../../../core";
import type { SidePanelScope } from "../../../app";
import { folderFileActions } from "../components/file-actions-menu";
import { hostFileSession } from "./file-session";
import { findEntries } from "./host-actions";

describe("file-session.image-urls.test", () => {
  test("a file tab's image is a blob: URL of its bytes, and a 4 MiB image holds no base64 string", async () => {
    const bytes = new Uint8Array(4 * 1024 * 1024).fill(7);
    const created = await hostFileSession({} as HostStore).createUrl({ target: { cwd: "/work", path: "a.png" }, bytes, mimeType: "image/png" });
    console.log(`MEASURE N04 base64 string bytes held for a 4 MiB file-tab image: ${created.url.length} (bytes: ${bytes.byteLength})`);
    expect(created.url.startsWith("blob:")).toBe(true);
    expect(created.url.length).toBeLessThan(200);
    created.release();
  });
});

describe("host-actions.test", () => {
  function stubHost(find: HostStore["files"]["find"], listCalls: string[]): HostStore {
    const list = async (_cwd: string, path: string) => {
      listCalls.push(path);
      return {
        path,
        entries: [
          { name: "backoff.ts", path: "src/backoff.ts", kind: "file", size: 1, modifiedAt: "" },
        ],
      };
    };
    return { files: { find, list } } as unknown as HostStore;
  }

  test("folderFileActions offers Delete for an entry, never for the folder root itself", () => {
    const scope = { hostId: "local", folder: "/repo", sessionId: "ses" } as unknown as SidePanelScope;
    const host = {} as HostStore;
    expect(folderFileActions(scope, "/repo", { kind: "directory", host }).onDelete).toBeUndefined();
    expect(folderFileActions(scope, ".", { kind: "directory", host }).onDelete).toBeUndefined();
    expect(typeof folderFileActions(scope, "docs", { kind: "directory", host }).onDelete).toBe("function");
    expect(typeof folderFileActions(scope, "docs/plan.md", { kind: "file", host }).onDelete).toBe("function");
  });

  describe("findEntries", () => {
    test("asks the daemon's search and returns its ranked entries", async () => {
      const listCalls: string[] = [];
      const seen: unknown[] = [];
      const host = stubHost(async (...args) => {
        seen.push(args);
        return [{ path: "src/backoff.ts", kind: "file" }];
      }, listCalls);
      expect(await findEntries(host, "/repo", "backoff", { limit: 10, includeDirectories: true })).toEqual([
        { path: "src/backoff.ts", kind: "file" },
      ]);
      expect(seen).toEqual([["/repo", "backoff", { limit: 10, includeFiles: true, includeDirectories: true }]]);
      expect(listCalls).toEqual([]);
    });

    test("a failed search propagates instead of walking the folder with listings", async () => {
      const listCalls: string[] = [];
      const host = stubHost(async () => {
        throw Object.assign(new Error("This host does not support searching files."), { code: "unsupported" });
      }, listCalls);
      await expect(findEntries(host, "/repo", "backoff", { limit: 10, includeDirectories: true })).rejects.toThrow(
        "This host does not support searching files.",
      );
      expect(listCalls).toEqual([]);
    });
  });
});
