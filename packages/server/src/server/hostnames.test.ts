import { describe, it, expect } from "bun:test";
import {
  isEncryptedOnlyHost,
  isHostnameAllowed,
  mergeEncryptedHostnames,
  mergeHostnames,
  parseHostnamesEnv,
} from "./hostnames.js";

describe("encrypted hostnames", () => {
  it("match only the listed names, with no localhost or IP defaults", () => {
    const listed = ["backup.example.com", ".tunnel.example.net"];
    expect(isEncryptedOnlyHost("Backup.Example.com", listed)).toBe(true);
    expect(isEncryptedOnlyHost("backup.example.com:443", listed)).toBe(true);
    expect(isEncryptedOnlyHost("a.tunnel.example.net", listed)).toBe(true);
    expect(isEncryptedOnlyHost("example.com", listed)).toBe(false);
    expect(isEncryptedOnlyHost("localhost:3737", listed)).toBe(false);
    expect(isEncryptedOnlyHost("127.0.0.1:3737", listed)).toBe(false);
    expect(isEncryptedOnlyHost("[::1]:3737", listed)).toBe(false);
    expect(isEncryptedOnlyHost("backup.example.com", [])).toBe(false);
  });

  it("read a trailing dot as the same name, in both lists", () => {
    expect(isEncryptedOnlyHost("backup.example.com.", ["backup.example.com"])).toBe(true);
    expect(isEncryptedOnlyHost("BACKUP.example.com.:443", ["backup.example.com."])).toBe(true);
    expect(isHostnameAllowed("backup.example.com.", ["backup.example.com"])).toBe(true);
    expect(isHostnameAllowed("localhost.:3737", undefined)).toBe(true);
  });

  it("fail closed on a Host that is not one hostname, and leave a missing Host alone", () => {
    const listed = ["backup.example.com"];
    for (const host of [
      "backup.example.com, backup.example.com",
      "backup.example.com backup",
      "backup..example.com",
      "backup.example.com:443:443",
      "backup.example.com:port",
      "[backup.example.com]",
      "[::1",
      "bäckup.example.com",
    ]) {
      expect(isEncryptedOnlyHost(host, listed)).toBe(true);
    }
    expect(isEncryptedOnlyHost(undefined, listed)).toBe(false);
    expect(isEncryptedOnlyHost("  ", listed)).toBe(false);
  });

  it("merge config and the comma-separated environment, dropping blanks and repeats", () => {
    expect(mergeEncryptedHostnames(undefined, undefined)).toEqual([]);
    expect(mergeEncryptedHostnames(["a.example", " "], " b.example, a.example,,")).toEqual([
      "a.example",
      "b.example",
    ]);
  });
});

describe("hostnames (vite-style)", () => {
  it.each<[string, string, true | undefined, boolean]>([
    ["allows localhost by default", "localhost:3737", undefined, true],
    ["allows subdomains of .localhost by default", "foo.localhost:3737", undefined, true],
    ["allows IPv4 addresses by default", "127.0.0.1:3737", undefined, true],
    ["allows IPv6 addresses by default", "[::1]:3737", undefined, true],
    ["rejects non-default hosts when no allowlist is provided", "evil.com:3737", undefined, false],
    ["allows any host when set to true", "evil.com:3737", true, true],
  ])("%s", (_label, host, config, expected) => {
    expect(isHostnameAllowed(host, config)).toBe(expected);
  });

  it("supports leading-dot patterns", () => {
    const hostnames = [".example.com"];
    expect(isHostnameAllowed("example.com:3737", hostnames)).toBe(true);
    expect(isHostnameAllowed("foo.example.com:3737", hostnames)).toBe(true);
    expect(isHostnameAllowed("foo.bar.example.com:3737", hostnames)).toBe(true);
    expect(isHostnameAllowed("notexample.com:3737", hostnames)).toBe(false);
  });

  it("merges arrays (append + de-dupe) and short-circuits on true", () => {
    expect(mergeHostnames([["a"], ["a", "b"]])).toEqual(["a", "b"]);
    expect(mergeHostnames([["a"], true, ["b"]])).toBe(true);
  });

  it("parses env var values", () => {
    expect(parseHostnamesEnv(undefined)).toBeUndefined();
    expect(parseHostnamesEnv("")).toBeUndefined();
    expect(parseHostnamesEnv("true")).toBe(true);
    expect(parseHostnamesEnv("localhost,.example.com")).toEqual(["localhost", ".example.com"]);
  });
});
