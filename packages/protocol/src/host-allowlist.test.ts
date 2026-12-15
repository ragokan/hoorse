import net from "node:net";
import { describe, expect, test } from "bun:test";
import {
  admitsBeyondDefaults,
  hostnameEntryProblem,
  isDefaultAllowedHostname,
  isIPv4,
  isIPv6,
  matchesHostnamePattern,
  normalizeHostname,
} from "./host-allowlist.js";

describe("the Host allowlist", () => {
  // The daemon's Host check read IP addresses through node:net; the app can't load it.
  test("reads IP addresses as node:net does", () => {
    const values = [
      "::1",
      "::",
      "1::",
      "fe80::1%en0",
      "fe80::1%25en0",
      "fe80::1%",
      "fe80::1%en0%x",
      "fe80::1%e n0",
      "::1%eth0.1",
      "::ffff:127.0.0.1",
      "::1.2.3.4",
      "1.2.3.4::",
      "1::2::3",
      ":1::2",
      "1:2:3:4:5:6:7:8",
      "1:2:3:4:5:6:7:8:9",
      "1:2:3:4:5:6:7::",
      "1:2:3:4:5:6:7:8::",
      "1:2:3:4:5:6::7",
      "1:2:3:4:5:6:1.2.3.4",
      "1:2:3:4:5:6:7:1.2.3.4",
      "::ffff:1.2.3.4.5",
      "00000::1",
      "::0:0:0:0:0:0:0",
      "FE80::1",
      "2001:db8::1",
      "[::1]",
      "1.2.3.4",
      "0.0.0.0",
      "255.255.255.255",
      "256.1.1.1",
      "01.2.3.4",
      "1.2.3",
      "1.2.3.4.5",
      "127.0.0.1 ",
      "",
      "localhost",
    ];
    expect(values.map((value) => [value, isIPv4(value), isIPv6(value)])).toEqual(
      values.map((value) => [value, net.isIPv4(value), net.isIPv6(value)]),
    );
  });

  test("refuse an entry no Host can match, by what is wrong with it", () => {
    const entries: Array<[string, ReturnType<typeof hostnameEntryProblem>]> = [
      ["hoorse.example.test", null],
      [".example.test", null],
      ["EXAMPLE.TEST.", null],
      [" hoorse.example.test ", null],
      ["xn--bcher-kva.example", null],
      ["_service.example.test", null],
      ["192.0.2.10", null],
      ["2001:db8::1", null],
      ["fe80::1%en0", null],
      ["localhost", null],
      ["hoorse.example.test:443", "port"],
      ["localhost:3737", "port"],
      ["https://hoorse.example.test", "scheme"],
      ["https://user:secret@hoorse.example.test", "scheme"],
      ["hoorse.example.test/path", "path"],
      ["*.example.test", "wildcard"],
      ["[2001:db8::1]", "brackets"],
      ["[2001:db8::1]:443", "brackets"],
      ["bücher.example", "non_ascii"],
      ["", "invalid"],
      [" ", "invalid"],
      [".", "invalid"],
      ["hoorse example", "invalid"],
      ["password: hunter2", "invalid"],
      [`${"a".repeat(250)}.test`, "invalid"],
    ];
    expect(entries.map(([entry]) => [entry, hostnameEntryProblem(entry)])).toEqual(entries);
  });

  // An entry counts when some Host it matches isn't accepted with no entry. Asking the matcher keeps
  // the rule from drifting into a list of names.
  test("count an entry when the matcher admits a Host through it that the defaults don't", () => {
    const entries = [
      "hoorse.example.test",
      ".example.test",
      "xn--bcher-kva.example",
      "EXAMPLE.TEST.",
      "localhost",
      "LOCALHOST.",
      "app.localhost",
      ".localhost",
      ".app.localhost",
      "localhost.example.test",
      "127.0.0.1",
      ".127.0.0.1",
      "127.0.0.1.example.test",
      "192.0.2.10",
      ".192.0.2.10",
      "0.0.0.0",
      "::1",
      "2001:db8::1",
      "fe80::1%en0",
    ];
    const throughMatcher = (entry: string) => {
      const base = normalizeHostname(entry).replace(/^\./, "");
      return [base, `evil.${base}`].some(
        (host) => matchesHostnamePattern(host, entry) && !isDefaultAllowedHostname(host),
      );
    };
    expect(entries.map((entry) => [entry, admitsBeyondDefaults(entry)])).toEqual(
      entries.map((entry) => [entry, throughMatcher(entry)]),
    );
    expect(entries.filter(admitsBeyondDefaults)).toEqual([
      "hoorse.example.test",
      ".example.test",
      "xn--bcher-kva.example",
      "EXAMPLE.TEST.",
      "localhost.example.test",
      ".127.0.0.1",
      "127.0.0.1.example.test",
      ".192.0.2.10",
    ]);
  });
});
