// coreHostsSource's loaded flag across a Cmd+R Core swap (src/app/core-hosts.ts): registryLoaded
// must be the CURRENT Core's own loaded state. The shared signal it used to keep could be set true
// by a stale Core's registry promise resolving after the swap, while the current Core had not
// loaded its hosts yet — the window in which a gone-host clear must never happen.
//   nsh test -j 1 src/app/core-hosts.test.ts
import { signal } from "nsh";
import { expect, test } from "nsh/test";
import type { Core } from "../core";
import { coreHostsSource } from "./core-hosts";

function fakeCore(ready: Promise<void>): Core {
  return { registry: { ready } } as unknown as Core;
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

test("registryLoaded follows the current Core, not a stale Core whose registry resolves later", async () => {
  let resolveA: () => void = () => {};
  const readyA = new Promise<void>((resolve) => {
    resolveA = resolve;
  });
  let resolveB: () => void = () => {};
  const readyB = new Promise<void>((resolve) => {
    resolveB = resolve;
  });
  const current = signal<Core>(fakeCore(readyA));
  const hosts = coreHostsSource(() => current());
  expect(hosts.registryLoaded()).toBe(false);
  // Swap to B before A loads (two quick Cmd+R reloads): A's later resolution is stale.
  current.set(fakeCore(readyB));
  expect(hosts.registryLoaded()).toBe(false);
  resolveA();
  await tick();
  expect(hosts.registryLoaded()).toBe(false);
  resolveB();
  await tick();
  expect(hosts.registryLoaded()).toBe(true);
});

test("hosts answer through one host object per Core, built once, not once per question", () => {
  let registryReads = 0;
  const core = {
    get registry() {
      registryReads++;
      return { ready: Promise.resolve() };
    },
    host: () => ({ session: () => ({ location: { directory: "/work/app" } }) }),
  } as unknown as Core;
  const current = signal<Core>(core);
  const hosts = coreHostsSource(() => current());
  for (let question = 0; question < 6; question++) expect(hosts.sessionFolder("local", "ses_a")).toBe("/work/app");
  // Building a host object reads the registry's promise: once, for the six questions.
  expect(registryReads).toBe(1);
  // A swapped Core is a new host object, built once as well.
  let otherReads = 0;
  const other = {
    get registry() {
      otherReads++;
      return { ready: Promise.resolve() };
    },
    host: () => ({ session: () => ({ location: { directory: "/other" } }) }),
  } as unknown as Core;
  current.set(other);
  for (let question = 0; question < 6; question++) expect(hosts.sessionFolder("local", "ses_a")).toBe("/other");
  expect(otherReads).toBe(1);
  expect(registryReads).toBe(1);
});
test("a link outside the folder asks what the path is, never for a listing", async () => {
  const asked: string[][] = [];
  const host = {
    files: {
      list: async () => {
        throw new Error("Only folders inside a project can be listed");
      },
      stat: async (folder: string, path: string) => {
        asked.push([folder, path]);
        if (path.endsWith("gone")) throw new Error("Requested path does not exist");
        return path.endsWith(".md") ? "file" : "directory";
      },
    },
  };
  const hosts = coreHostsSource(() => ({ registry: { ready: Promise.resolve() }, host: () => host }) as unknown as Core);
  expect(await hosts.isDirectory!("h", "/Users/me/app", "/Users/me/other")).toBe(true);
  expect(await hosts.isDirectory!("h", "/Users/me/app", "~/projects")).toBe(true);
  expect(await hosts.isDirectory!("h", "/", "/etc/notes.md")).toBe(false);
  expect(await hosts.isDirectory!("h", "/Users/me/app", "~/gone")).toBe(false);
  // Asked from the disk root: the daemon confines the answer to the folder the request names.
  expect(asked).toEqual([
    ["/", "/Users/me/other"],
    ["/", "~/projects"],
    ["/", "/etc/notes.md"],
    ["/", "~/gone"],
  ]);
});

test("a link's folder test asks the host to list, except in the folders the daemon refuses to list", async () => {
  const listed: string[][] = [];
  const host = {
    homeDirectory: async () => "/Users/me",
    files: {
      list: async (folder: string, path: string) => {
        listed.push([folder, path]);
        if (path.endsWith(".html")) throw new Error("Requested path is not a directory");
      },
    },
  };
  const hosts = coreHostsSource(() => ({ registry: { ready: Promise.resolve() }, host: () => host }) as unknown as Core);
  // A session started in the home folder or at the disk root: nothing is asked, the link stays a file.
  expect(await hosts.isDirectory!("h", "/Users/me", "context-viz/chart.html")).toBe(false);
  expect(await hosts.isDirectory!("h", "/Users/me/", "docs")).toBe(false);
  expect(await hosts.isDirectory!("h", "/", "etc")).toBe(false);
  expect(await hosts.isDirectory!("h", "C:\\", "Users")).toBe(false);
  expect(listed).toEqual([]);
  // Any other folder is asked, and a refusal there means a file.
  expect(await hosts.isDirectory!("h", "/Users/me/app", "docs")).toBe(true);
  expect(await hosts.isDirectory!("h", "/Users/me/app", "chart.html")).toBe(false);
  expect(listed).toEqual([
    ["/Users/me/app", "docs"],
    ["/Users/me/app", "chart.html"],
  ]);
});
