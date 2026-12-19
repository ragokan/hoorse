import { describe, expect, test } from "bun:test";
import {
  addProblem,
  clearProblems,
  createProblemLog,
  createProblemOccurrence,
  deleteProblems,
  expireProblems,
  formatProblemAsText,
  listProblems,
  mergeProblem,
  ProblemLogFileSchema,
  PROBLEM_CONTEXTS_KEPT,
  redactText,
  toProblemLogFile,
  type ProblemEntry,
  type ProblemInput,
} from "./problem-log.js";

const MB = 1024 * 1024;

function failAt(site: "load" | "save", message: string): Error {
  if (site === "load") return new Error(message);
  return new Error(message);
}

function occurrence(input: Partial<ProblemInput> & { at?: Date } = {}) {
  return createProblemOccurrence({
    level: "error",
    source: "app",
    message: "Timeline load failed",
    ...input,
  });
}

describe("grouping", () => {
  test("groups one problem across occurrences whose ids and numbers differ", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    // One throw site: both errors carry the same frames, only the message varies.
    const errors = [1, 2].map((attempt) =>
      failAt("load", `Request agent-1a2b3c4d5e timed out after ${attempt * 1000}ms`),
    );

    expect(
      addProblem(
        log,
        occurrence({
          message: "",
          error: errors[0],
          at: new Date("2026-10-30T10:00:00Z"),
          fields: { serverId: "srv_one" },
        }),
      ),
    ).toBe("added");
    expect(
      addProblem(
        log,
        occurrence({
          message: "",
          error: errors[1],
          at: new Date("2026-10-30T10:05:00Z"),
          fields: { serverId: "srv_two" },
        }),
      ),
    ).toBe("merged");

    const [entry] = listProblems(log);
    expect(listProblems(log)).toHaveLength(1);
    expect(entry?.count).toBe(2);
    expect(entry?.firstSeenAt).toBe("2026-10-30T10:00:00.000Z");
    expect(entry?.lastSeenAt).toBe("2026-10-30T10:05:00.000Z");
    expect(entry?.message).toBe("Request agent-1a2b3c4d5e timed out after 1000ms");
    expect(entry?.contexts.map((context) => context.fields.serverId)).toEqual([
      "srv_one",
      "srv_two",
    ]);
    // The later occurrence keeps its own wording next to its context.
    expect(entry?.contexts[1]?.message).toBe("Request agent-1a2b3c4d5e timed out after 2000ms");
    expect(entry?.contexts[0]?.message).toBeUndefined();
  });

  test("keeps problems from different throw sites apart", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(log, occurrence({ message: "", error: failAt("load", "boom") }));
    addProblem(log, occurrence({ message: "", error: failAt("save", "boom") }));
    expect(listProblems(log)).toHaveLength(2);
  });

  test("keeps problems with different causes apart", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    for (const cause of ["socket hang up", "certificate expired"]) {
      const error = new Error("Fetch failed", { cause: new Error(cause) });
      addProblem(log, occurrence({ message: "", error }));
    }
    expect(listProblems(log)).toHaveLength(2);
  });

  test("keeps levels and sources apart", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(log, occurrence({ level: "warn" }));
    addProblem(log, occurrence({ level: "error" }));
    addProblem(log, occurrence({ source: "desktop" }));
    expect(listProblems(log)).toHaveLength(3);
  });

  test("keeps only the latest contexts while the count keeps rising", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    for (let index = 0; index < 12; index += 1) {
      addProblem(
        log,
        occurrence({
          at: new Date(Date.UTC(2026, 9, 30, 10, index)),
          fields: { agentId: `agent-${index}` },
        }),
      );
    }
    const [entry] = listProblems(log);
    expect(entry?.count).toBe(12);
    expect(entry?.contexts).toHaveLength(PROBLEM_CONTEXTS_KEPT);
    expect(entry?.contexts.map((context) => context.fields.agentId)).toEqual([
      "agent-7",
      "agent-8",
      "agent-9",
      "agent-10",
      "agent-11",
    ]);
  });

  test("merging a reported group adds its count and recomputes its id", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(log, occurrence({ at: new Date("2026-10-30T10:00:00Z") }));
    const [entry] = listProblems(log);
    const result = mergeProblem(log, {
      ...entry,
      id: "chosen-by-the-client",
      count: 7,
      lastSeenAt: "2026-10-30T11:00:00.000Z",
      contexts: [{ at: "2026-10-30T11:00:00.000Z", fields: { route: "/sessions" } }],
    });

    expect(result).toBe("merged");
    const [merged] = listProblems(log);
    expect(merged?.id).toBe(entry?.id);
    expect(merged?.count).toBe(8);
    expect(merged?.lastSeenAt).toBe("2026-10-30T11:00:00.000Z");
    expect(merged?.contexts.at(-1)?.fields.route).toBe("/sessions");
  });
});

describe("stack and cause capture", () => {
  test("keeps the full stack and every cause in the chain", () => {
    const root = Object.assign(new Error("ECONNRESET"), { code: "ECONNRESET" });
    const middle = new Error("Socket closed", { cause: root });
    const error = new TypeError("Timeline fetch failed", { cause: middle });

    const captured = occurrence({ message: "Chat load failed", error });

    expect(captured.message).toBe("Chat load failed: TypeError: Timeline fetch failed");
    expect(captured.stack).toContain("TypeError: Timeline fetch failed\n    at ");
    expect(captured.stack).toContain("Caused by: Error: Socket closed\n    at ");
    expect(captured.stack).toContain("Caused by: Error: ECONNRESET\n    at ");
  });

  test("records an error's own fields and a non-Error cause", () => {
    const error = Object.assign(new Error("Request failed", { cause: { status: 503 } }), {
      requestType: "fetch_agent_timeline_request",
      code: "handler_error",
    });

    const captured = occurrence({ message: "", error });

    expect(captured.fields).toMatchObject({
      requestType: "fetch_agent_timeline_request",
      code: "handler_error",
    });
    expect(captured.stack).toContain('Caused by: {"status":503}');
  });

  test("lists the errors inside an AggregateError", () => {
    const error = new AggregateError(
      [new Error("host a"), new Error("host b")],
      "All hosts failed",
    );
    const captured = occurrence({ message: "", error });
    expect(captured.stack).toContain("Error 1 of 2: Error: host a");
    expect(captured.stack).toContain("Error 2 of 2: Error: host b");
  });

  test("stops at a circular cause", () => {
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    Object.defineProperty(first, "cause", { value: second });
    expect(occurrence({ message: "", error: first }).stack).toContain("[circular cause]");
  });

  test("describes a socket error event by its message", () => {
    const captured = occurrence({ message: "Relay failed", error: { message: "Network lost" } });
    expect(captured.message).toBe("Relay failed: Network lost");
    expect(captured.stack).toBeNull();
  });

  test("bounds a huge stack but keeps its top and its root cause", () => {
    const error = new Error("deep");
    error.stack = `Error: deep\n${"    at frame (file.js:1:1)\n".repeat(5_000)}Caused by: Error: root`;
    const captured = occurrence({ message: "", error });
    expect(captured.stack!.length).toBeLessThan(16_200);
    expect(captured.stack!.startsWith("Error: deep")).toBe(true);
    expect(captured.stack!.endsWith("Caused by: Error: root")).toBe(true);
  });
});

describe("redaction", () => {
  test.each([
    ["password=hunter2&next=1", "password=[redacted]&next=1"],
    ['{"token":"abc.def","count":3}', '{"token":"[redacted]","count":3}'],
    ["ws://relay/ws?relayToken=s3cr3t-value", "ws://relay/ws?relayToken=[redacted]"],
    ["protocols hoorse.bearer.shared-secret", "protocols hoorse.bearer.[redacted]"],
    [
      "hash $2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234 stored",
      "hash [redacted] stored",
    ],
    ["jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4", "jwt [redacted]"],
    ["key sk-ant-api03-abcdefghijklmnopqrst", "key [redacted]"],
    ["https://user:pa55@example.com/repo.git", "https://[redacted]@example.com/repo.git"],
    ["secretKeyB64: q83vEjRWeJA=", "secretKeyB64: [redacted]"],
  ])("redacts %s", (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  test("redacts message, stack and context fields before anything is kept", () => {
    const error = new Error("login failed for password=hunter2");
    const captured = occurrence({
      message: "Auth header Bearer abcdef123456",
      error,
      fields: { authorization: "Basic dXNlcjpwYXNz", relayKey: "x", serverId: "srv_1" },
    });

    const kept = JSON.stringify(captured);
    expect(kept).not.toContain("hunter2");
    expect(kept).not.toContain("abcdef123456");
    expect(kept).not.toContain("dXNlcjpwYXNz");
    expect(captured.fields).toMatchObject({ authorization: "[redacted]", serverId: "srv_1" });
  });

  test("keeps a boolean in a field named like a secret, and redacts every other value there", () => {
    const captured = occurrence({
      fields: {
        hasToken: false,
        hasPassword: true,
        token: "plain-token",
        password: "false",
        apiKey: 12345n,
        pin_password: 123456,
        accessToken: 847291,
        secret: 0,
      },
    });

    expect(captured.fields).toEqual({
      hasToken: "false",
      hasPassword: "true",
      token: "[redacted]",
      password: "[redacted]",
      apiKey: "[redacted]",
      pin_password: "[redacted]",
      accessToken: "[redacted]",
      secret: "[redacted]",
    });
  });

  test("keeps a true or false after a has-flag key in text, and redacts every other value", () => {
    expect(redactText("hasToken: false")).toBe("hasToken: false");
    expect(redactText('{"hasToken":false,"hasPassword":true}')).toBe(
      '{"hasToken":false,"hasPassword":true}',
    );
    expect(redactText("req.hasCredentials=true, path=/api/status")).toBe(
      "req.hasCredentials=true, path=/api/status",
    );
    expect(redactText("token=false-secret&x=1")).toBe("token=[redacted]&x=1");
    expect(redactText("hasToken=falsey")).toBe("hasToken=[redacted]");
    expect(redactText("hasToken=sk-abc123")).toBe("hasToken=[redacted]");
    expect(redactText('{"hasToken":"false"}')).toBe('{"hasToken":"[redacted]"}');
    expect(redactText("password=trueblue")).toBe("password=[redacted]");
  });

  test.each([
    ["password=null", "password=[redacted]"],
    ["secret: false,", "secret: [redacted],"],
    ["token: true", "token: [redacted]"],
    ["password=false", "password=[redacted]"],
    ["hasToken=null", "hasToken=[redacted]"],
    ["pashasToken=false", "pashasToken=[redacted]"],
    ["password-hasToken=false", "password-hasToken=[redacted]"],
    ["hastoken: false", "hastoken: [redacted]"],
  ])("redacts %s, which is no has-flag", (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });
});

function reported(overrides: Partial<ProblemEntry> = {}): ProblemEntry {
  return {
    id: "chosen-by-sender",
    level: "error",
    source: "app",
    message: "Relay channel failed",
    stack: "Error: Relay channel failed\n    at open (relay.js:1:1)",
    count: 3,
    firstSeenAt: "2026-10-30T10:00:00.000Z",
    lastSeenAt: "2026-10-30T10:05:00.000Z",
    contexts: [{ at: "2026-10-30T10:05:00.000Z", fields: { serverId: "srv_one" } }],
    ...overrides,
  };
}

// What the daemon records for each input, and what a second pass over it must leave as it is.
const REDACTED_VALUES: Array<[string, string]> = [
  // A number under a secret key is a PIN or a password.
  ["PASSWORD=123456", "PASSWORD=[redacted]"],
  ["password: 123456", "password: [redacted]"],
  ["DB_PASSWORD=0042 npm start", "DB_PASSWORD=[redacted] npm start"],
  ["secret = 31415", "secret = [redacted]"],
  ["token=847291", "token=[redacted]"],
  ["API_KEY=1234567890", "API_KEY=[redacted]"],
  ['{"pin_password": 123456, "user": "bob"}', '{"pin_password": [redacted], "user": "bob"}'],
  ["https://x.test/?password=123456&next=1", "https://x.test/?password=[redacted]&next=1"],
  // Whatever characters the value holds.
  ["password=p@ss:w0rd!#$%^*()", "password=[redacted]"],
  ["token=a/b+c==", "token=[redacted]"],
  ["export DB_PASSWORD=hunter2", "export DB_PASSWORD=[redacted]"],
  ["API_KEY=abc123 npm start", "API_KEY=[redacted] npm start"],
  // A quoted value is redacted to its closing quote.
  ['password="correct horse battery"', 'password="[redacted]"'],
  ["password='correct horse battery' --next", "password='[redacted]' --next"],
  [
    '{"password": "correct horse battery", "user": "bob"}',
    '{"password": "[redacted]", "user": "bob"}',
  ],
  ['password="a \\"b\\" c" tail', 'password="[redacted]" tail'],
  // Quotes side by side are one value: YAML escapes a single quote by doubling it, and a shell joins
  // the strings.
  ["password: 'a''unique789VALUE' next", "password: '[redacted]' next"],
  ['export TOKEN="a""b" run', 'export TOKEN="[redacted]" run'],
  ['export SECRET="multi word value"; echo done', 'export SECRET="[redacted]"; echo done'],
  ["apiKey: 'two words'", "apiKey: '[redacted]'"],
  // The same JSON inside a JSON string, where the quotes are escaped.
  [
    '{"msg":"{\\"password\\":\\"correct horse battery\\"}"}',
    '{"msg":"{\\"password\\":\\"[redacted]\\"}"}',
  ],
  // A quote that never closes takes the rest of the line.
  ['password="correct horse', 'password="[redacted]'],
  ['password="correct horse\nnext line', 'password="[redacted]\nnext line'],
  ["--token=abc123 run", "--token=[redacted] run"],
  ["--password hunter2 --verbose", "--password [redacted] --verbose"],
  ["--token abc123 run", "--token [redacted] run"],
  ["--api-key 123456", "--api-key [redacted]"],
  ["-password hunter2", "-password [redacted]"],
  ['--password "correct horse battery" next', '--password "[redacted]" next'],
  ["--password='correct horse' next", "--password='[redacted]' next"],
  // URL userinfo and query.
  ["redis://:123456@cache:6379", "redis://[redacted]@cache:6379"],
  [
    "postgres://app:s3cr3t@db/app?sslmode=require&password=123456",
    "postgres://[redacted]@db/app?sslmode=require&password=[redacted]",
  ],
  [
    "https://x.test/cb?access_token=abc.def&state=1",
    "https://x.test/cb?access_token=[redacted]&state=1",
  ],
  // Headers carry a scheme and a credential, or a list, so the whole value goes.
  ["Authorization: Bearer abcdef123456", "Authorization: [redacted]"],
  ["Authorization: Basic dXNlcjpwYXNz", "Authorization: [redacted]"],
  [
    'Authorization: Digest username="bob", realm="x", response="abc123"',
    "Authorization: [redacted]",
  ],
  ["Proxy-Authorization: Negotiate YIIabc", "Proxy-Authorization: [redacted]"],
  ["Cookie: sid=abc; theme=dark", "Cookie: [redacted]"],
  ["Set-Cookie: sid=abc; Path=/; HttpOnly", "Set-Cookie: [redacted]"],
  ["X-Api-Key: 123456", "X-Api-Key: [redacted]"],
  [
    "GET /x\nAuthorization: Bearer abcdef123456\nHost: example.test",
    "GET /x\nAuthorization: [redacted]\nHost: example.test",
  ],
  [
    '{"headers":{"authorization":"Bearer abc def","host":"x"}}',
    '{"headers":{"authorization":"[redacted]","host":"x"}}',
  ],
  // A quoted header value, in an object print, goes to its closing quote and no further.
  [
    "headers: { authorization: 'Bearer abc', cookie: 'sid=1; b=2', host: 'x' }",
    "headers: { authorization: '[redacted]', cookie: '[redacted]', host: 'x' }",
  ],
  // JSON whitespace, newlines included, between a quoted key, its separator and its value; escaped
  // in JSON inside a JSON string.
  ['{\n "password"\n :\n "hunter2"\n}', '{\n "password"\n :\n "[redacted]"\n}'],
  ['{"password":\n "hunter2"}', '{"password":\n "[redacted]"}'],
  ['{"password" :\r\n\t"hunter2"}', '{"password" :\r\n\t"[redacted]"}'],
  ['{"password":\n  123456}', '{"password":\n  [redacted]}'],
  [
    '{"msg":"{\\"password\\":\\n  \\"hunter2\\"}"}',
    '{"msg":"{\\"password\\":\\n  \\"[redacted]\\"}"}',
  ],
  // A YAML value on the next, indented line. A block scalar takes every line indented under it.
  ["password:\n  hunter2", "password:\n  [redacted]"],
  ["db:\n  password:\n    correct horse\n  host: x", "db:\n  password:\n    [redacted]\n  host: x"],
  ["password: |\n  hunter2\n  secret part\nnext: 1", "password: |\n  [redacted]\nnext: 1"],
  ["password: >-\n  one\n  two", "password: >-\n  [redacted]"],
  // A block scalar is the lines indented deeper than its key, all of them, and no sibling.
  [
    "db:\n  password: |\n    alphaVALUE\n  host: db.example\n  port: 5432\nnext: useful",
    "db:\n  password: |\n    [redacted]\n  host: db.example\n  port: 5432\nnext: useful",
  ],
  ["- password: |\n    secret\n  host: x", "- password: |\n    [redacted]\n  host: x"],
  ["password: |2\n  secret\nnext: 1", "password: |2\n  [redacted]\nnext: 1"],
  ["password: | # keep\n  secret\nnext: 1", "password: | # keep\n  [redacted]\nnext: 1"],
  ["password: |\n  a\n\n  b\nnext: 1", "password: |\n  [redacted]\nnext: 1"],
  ["password: |\r\n  a\r\n  b\r\nnext: 1", "password: |\r\n  [redacted]\r\nnext: 1"],
  ["db:\n  password:\n    one\n    two\n  host: x", "db:\n  password:\n    [redacted]\n  host: x"],
  // A marker after `=` is a value, and `:` followed by more than the marker is one too.
  ["password=|", "password=[redacted]"],
  ["token=>", "token=[redacted]"],
  ["secret=|-", "secret=[redacted]"],
  ["password: |x", "password: [redacted]"],
  // A header inside a quoted string ends at that quote.
  [
    "curl -H 'Authorization: Bearer abcdef123456' https://example.test/a",
    "curl -H 'Authorization: [redacted]' https://example.test/a",
  ],
  [
    'curl -H "Cookie: sid=1; b=2" https://example.test/a',
    'curl -H "Cookie: [redacted]" https://example.test/a',
  ],
  // The closing quote is the one that is not escaped, in plain text and in JSON inside JSON.
  [
    'curl -H "Cookie: name=\\"alice\\"; sid=unique789VALUE" https://example.test',
    'curl -H "Cookie: [redacted]" https://example.test',
  ],
  [
    '{"cmd":"curl -H \\"Cookie: sid=1; b=2\\" url"}',
    '{"cmd":"curl -H \\"Cookie: [redacted]\\" url"}',
  ],
  ['curl -H "Cookie: sid=1', 'curl -H "Cookie: [redacted]'],
  // A value is redacted whatever the lines around it are taken for: a folded header, or a block
  // scalar, that holds the key of a value on a later line, or the closing quote of an earlier one.
  ['Cookie: a=b\n {"password":\n"uniqueVALUE"}', 'Cookie: [redacted]\n"[redacted]"}'],
  ['Cookie: a=b\n "password":\n"uniqueVALUE"', 'Cookie: [redacted]\n"[redacted]"'],
  ['token: |\n  {"password":\n"uniqueVALUE"}', 'token: |\n  [redacted]\n"[redacted]"}'],
  ['token:\n  {"password":\n"uniqueVALUE"}', 'token:\n  [redacted]\n"[redacted]"}'],
  // The lines folded under the header are the header's, the closing quote on the last of them
  // included, so the quoted value ends where they do.
  ['export PASSWORD="top\nuniqueVALUE\nCookie: a=b\n  bottom"', 'export PASSWORD="[redacted]'],
  ['password="top\nuniqueVALUE\nCookie: a=b\n  bottom"', 'password="[redacted]'],
  ['secret="top\nuniqueVALUE\npassword: |\n  bottom"', 'secret="[redacted]'],
  ['--password "top\nuniqueVALUE\nCookie: a=b\n  bottom"', '--password "[redacted]'],
  // A quote that never closes pairs with the next one, and a secret with a key of its own after it
  // is still redacted: in valid YAML around a shell example, and in a YAML string around one.
  [
    'description: |\n  Example --password "top\npassword:\n  "PRIVATE_SENTINEL"\nnext: useful',
    'description: |\n  Example --password "[redacted]\nnext: useful',
  ],
  [
    "command: 'echo ''run --password \"abc'''\nsecret:\n  \"uniqueVALUE\"",
    "command: 'echo ''run --password \"[redacted]",
  ],
  // A comment after a block marker holds no key: what is under the key ends where its siblings
  // begin.
  [
    "- password: | # token:\n    privateVALUE\n  host: useful",
    "- password: | # token:\n    [redacted]\n  host: useful",
  ],
  // Whatever Unicode counts as a space or a line break is one after a key, as in a regex's `\s`.
  ["password:\u00a0PRIVATE", "password:\u00a0[redacted]"],
  ["password:\u3000\u2003PRIVATE", "password:\u3000\u2003[redacted]"],
  ["--token\u00a0PRIVATE next", "--token\u00a0[redacted] next"],
  ["password:\u2028  PRIVATE", "password:\u2028  [redacted]"],
  ["password:\u2029  PRIVATE\nnext: 1", "password:\u2029  [redacted]\nnext: 1"],
  ["Cookie:\u2028 sid=PRIVATE", "Cookie:\u2028 [redacted]"],
  ["password: |\u2028  PRIVATE\u2028next: 1", "password: |\u2028  [redacted]\u2028next: 1"],
  // A block scalar under a quoted key, and a header in quotes that continues on the next line.
  [
    '- "password": |\n    privateVALUE\n  host: useful',
    '- "password": |\n    [redacted]\n  host: useful',
  ],
  // The string goes on over the folded line, whose closing quote is the redaction's too.
  ['curl -H "Cookie: a=privateVALUE;\n b=tailVALUE" URL', 'curl -H "Cookie: [redacted]'],
  // A header's value continued on an indented line, or more than one.
  ["Authorization:\n Bearer abcdef123456", "Authorization:\n [redacted]"],
  ["Cookie:\n sid=abcdef; second=hunter2", "Cookie:\n [redacted]"],
  ["Cookie: name=alice;\n sid=unique789VALUE", "Cookie: [redacted]"],
  ["Cookie: a=1;\n b=2;\n\tc=3\nHost: x", "Cookie: [redacted]\nHost: x"],
  ["Cookie: a=1;\r\n b=2\r\nHost: x", "Cookie: [redacted]\r\nHost: x"],
  [
    "headers:\n  Cookie: a=1\n  Host: x\n  Accept: y",
    "headers:\n  Cookie: [redacted]\n  Host: x\n  Accept: y",
  ],
  // Only a source file's line and column are exempt, which have no blank after the colon.
  ["password: 12:34", "password: [redacted]"],
  ["secret=12:34", "secret=[redacted]"],
  // Keys that start with pass are secrets too, whatever follows it.
  ["passcode=hunter2", "passcode=[redacted]"],
  ["passHash=hunter2", "passHash=[redacted]"],
  ["pass_hash=abcdef", "pass_hash=[redacted]"],
  ["passwd=abcdef", "passwd=[redacted]"],
  ["PASS=123456", "PASS=[redacted]"],
  ['{"passcode":"hunter2"}', '{"passcode":"[redacted]"}'],
  ['{"passHash": "two words"}', '{"passHash": "[redacted]"}'],
  // Keys that are no key name at all.
  ["AWS_ACCESS_KEY_ID=AKIA0123456789ABCDEF", "AWS_ACCESS_KEY_ID=[redacted]"],
  ["temporary ASIA0123456789ABCDEF here", "temporary [redacted] here"],
  [
    "x github_pat_11AAAAAAAAAAAAAAAAAAAAAA_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb y",
    "x [redacted] y",
  ],
  ['{"value":"ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"}', '{"value":"[redacted]"}'],
  ["x gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "x [redacted]"],
  ["x ghu_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "x [redacted]"],
  ["x ghs_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "x [redacted]"],
  ["x ghr_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "x [redacted]"],
  ["x sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "x [redacted]"],
  ["x sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789", "x [redacted]"],
  ["x xoxa-1234567890-abcdefghij", "x [redacted]"],
  ["x xoxb-1234567890-abcdefghij", "x [redacted]"],
  ["x xoxp-1234567890-abcdefghij", "x [redacted]"],
  ["x xoxr-1234567890-abcdefghij", "x [redacted]"],
];

describe("redaction of key-named values", () => {
  test.each(REDACTED_VALUES)("redacts %s", (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  test.each(REDACTED_VALUES.map(([, redacted]) => redacted))(
    "leaves %j as it is when redacted again",
    (redacted) => {
      expect(redactText(redacted)).toBe(redacted);
    },
  );

  test("a block marker's comment is read to the end of its line, however long", () => {
    const comment = `# ${"note ".repeat(100)}`;
    const text = `password: | ${comment}\n  secret\nnext: 1`;

    expect(redactText(text)).toBe(`password: | ${comment}\n  [redacted]\nnext: 1`);
  });

  test.each([
    // Counts, locations and flags are no secrets, though their keys hold a secret word.
    "inputTokens: 1200 at token-store.js:10:3",
    "maxTokens=4096, max_tokens: 1024, tokenCount: 5",
    "--max-tokens 4096",
    "at login (/app/src/password-reset.ts:42:17)",
    "at /app/src/token.json:7 and /app/secret.test.ts:3:9)",
    "hasAuthorization: true, hasCookie: false",
    "tests passed: 12",
    "passes=3, passing: true, passage: 4",
    "Error: Invalid password:\n    at login (/app/auth.ts:1:1)",
    "--password --verbose",
    'password=""',
    // Prose that only mentions the word.
    "Your password must be at least 12 characters",
    "Invalid password. Try again.",
    "Reset your password",
    "passwords do not match",
    "Password reset email sent to a@b.test",
    "The token expired at 12:30",
    "No credentials were provided",
    "Enter password:",
    "Enter password:\nNext step",
    "Enter password:\u2028Next step",
    "Enter password:\u00a0",
    "cookie banner shown",
    // Nothing under the key is deeper than it.
    "password: |\nnext: useful",
    "password:\nnext: useful",
    "Cookie:\nHost: x",
  ])("leaves %j alone", (input) => {
    expect(redactText(input)).toBe(input);
  });
});

describe("redaction inside serialized JSON", () => {
  const SECRETS = [
    "alpha beta gamma",
    'alpha "beta" gamma',
    "alpha 'beta' gamma",
    "alpha \\ beta",
    'alpha\\"beta gamma',
    "alpha\nbeta gamma",
    "alpha\r\nbeta gamma",
  ];

  // Each level of JSON inside a JSON string escapes the quotes and the backslashes of the one
  // inside it, so the closing quote of a value is `\"`, `\\\"` and `\\\\\\\"` one level down at a
  // time. There is no deepest level.
  const DEPTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12];
  test.each(SECRETS.flatMap((secret) => DEPTHS.map((depth) => [secret, depth] as const)))(
    "redacts the password %j at depth %i and leaves the JSON around it intact",
    (secret, depth) => {
      let json = JSON.stringify({ password: secret, user: "bob" });
      for (let level = 0; level < depth; level += 1) json = JSON.stringify({ msg: json });

      let unwrapped = redactText(json);
      for (let level = 0; level < depth; level += 1) {
        const parsed: { msg: string } = JSON.parse(unwrapped);
        unwrapped = parsed.msg;
      }

      expect(JSON.parse(unwrapped)).toEqual({ password: "[redacted]", user: "bob" });
    },
  );
});

// Redaction is one pass of independent matchers over the text as it came in, so a secret that is
// hidden when it stands alone is hidden next to any other: the text around it can pair its quote
// with another quote, fold it under a header, or make it part of a block scalar, and the key or
// the quote it needs is still where the matcher looks.
describe("secrets in company", () => {
  interface Shape {
    name: string;
    text: string;
    secrets: string[];
  }

  const TOKENS = {
    github: "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    aws: "AKIA0123456789ABCDEF",
    jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkw.SflKxwRJSMeKKF2QT4fwpMeJf36",
  };

  // Each shape is a place a secret sits, as a flag, a key, JSON, YAML, a header or a URL, whole or
  // with a quote that never closes. Every secret has a name of its own, so a leak says which.
  const SHAPE_TEMPLATES: Array<[string, (s: string) => string]> = [
    ["a bare assignment", (s: string) => `password=${s}`],
    ["a quoted assignment", (s: string) => `PASSWORD="${s} and more"`],
    ["an exported single-quoted value", (s: string) => `export TOKEN='${s}'`],
    ["a flag", (s: string) => `run --password ${s}`],
    ["a quoted flag", (s: string) => `run --token "${s} two"`],
    ["a JSON field", (s: string) => `{"password":"${s}"}`],
    ["a JSON field on the next line", (s: string) => `{"password":\n "${s}"}`],
    ["JSON inside JSON", (s: string) => `{"msg":"{\\"password\\":\\"${s}\\"}"}`],
    ["a YAML value on the next line", (s: string) => `password:\n  ${s}`],
    ["a quoted YAML value on the next line", (s: string) => `secret:\n  "${s}"`],
    ["a block scalar", (s: string) => `password: |\n  ${s}\n  more ${s}`],
    ["a block scalar with a sibling", (s: string) => `- password: |\n    ${s}\n  host: useful`],
    ["a block scalar under a quoted key", (s: string) => `"password": |\n  ${s}`],
    ["a folded block scalar", (s: string) => `token: >-\n  ${s}`],
    ["an underscored key", (s: string) => `db_password: ${s}`],
    ["an Authorization header", (s: string) => `Authorization: Bearer ${s}`],
    ["a proxy header", (s: string) => `Proxy-Authorization: Negotiate ${s}`],
    ["a Cookie header", (s: string) => `Cookie: a=b; sid=${s}`],
    ["a Set-Cookie header", (s: string) => `Set-Cookie: sid=${s}; Path=/`],
    ["a Cookie header with a folded line", (s: string) => `Cookie: a=b;\n sid=${s}`],
    [
      "a header in a quoted string",
      (s: string) => `curl -H "Cookie: a=\\"x\\"; sid=${s}" https://example.test`,
    ],
    ["a password in a URL", (s: string) => `postgres://app:${s}@db/app`],
    ["a flag whose quote never closes", (s: string) => `run --password "${s}`],
    ["an assignment whose quote never closes", (s: string) => `password="${s}`],
  ];
  const SHAPES: Shape[] = [
    ...SHAPE_TEMPLATES.map(([name, make], index) => {
      const secret = `secret${index}Value`;
      return {
        name,
        text: make(secret),
        secrets: [secret],
      };
    }),
    { name: "a GitHub token", text: `use ${TOKENS.github} here`, secrets: [TOKENS.github] },
    { name: "an AWS key id", text: `id ${TOKENS.aws}`, secrets: [TOKENS.aws] },
    { name: "a JWT", text: `jwt ${TOKENS.jwt}`, secrets: [TOKENS.jwt] },
  ];

  function indented(text: string, columns: number): string {
    return text
      .split("\n")
      .map((line) => " ".repeat(columns) + line)
      .join("\n");
  }

  function leaked(text: string, secrets: string[]): string[] {
    return secrets.filter((secret) => text.includes(secret));
  }

  test.each(SHAPES.map((shape) => shape.name))("%s is hidden on its own", (name) => {
    const shape = SHAPES.find((candidate) => candidate.name === name);
    expect(leaked(redactText(shape?.text ?? ""), shape?.secrets ?? [])).toEqual([]);
  });

  // Every shape first, and then each of the others after it: on the next line, after a blank line,
  // and indented under it by two columns and by six, as if it were the YAML or the folded lines
  // under it.
  const COMPANY = [
    (second: string) => `\n${second}`,
    (second: string) => `\n\n${second}`,
    (second: string) => `\n${indented(second, 2)}`,
    (second: string) => `\n${indented(second, 6)}`,
  ];

  test.each(SHAPES.map((shape) => shape.name))(
    "%s hides every secret that is hidden in company, before and after it",
    (name) => {
      const shape = SHAPES.find((candidate) => candidate.name === name);
      if (shape === undefined) throw new Error(`no shape ${name}`);
      const failures: string[] = [];
      for (const other of SHAPES) {
        for (const [index, join] of COMPANY.entries()) {
          for (const [first, second] of [
            [shape, other],
            [other, shape],
          ] as const) {
            const text = first.text + join(second.text);
            const alone = [
              ...(leaked(redactText(first.text), first.secrets).length === 0 ? first.secrets : []),
              ...(leaked(redactText(join(second.text)), second.secrets).length === 0
                ? second.secrets
                : []),
            ];
            const exposed = leaked(redactText(text), alone);
            if (exposed.length > 0)
              failures.push(`${index}: ${first.name} + ${second.name}: ${exposed.join(",")}`);
          }
        }
      }

      expect(failures).toEqual([]);
    },
  );

  // Three shapes at random, in a seeded order, with the lines of each indented at random.
  test("three shapes in any order and indentation hide what each hides alone", () => {
    let seed = 20_260_511;
    const next = (bound: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % bound;
    };
    const failures: string[] = [];
    for (let round = 0; round < 1_500; round += 1) {
      const picked = [0, 0, 0].map(() => SHAPES[next(SHAPES.length)] ?? SHAPES[0]);
      const pieces = picked.map((shape) =>
        indented(shape?.text ?? "", [0, 0, 2, 4, 6][next(5)] ?? 0),
      );
      const text = pieces.join(["\n", "\n\n"][next(2)] ?? "\n");
      const hidden = picked.flatMap((shape, index) =>
        leaked(redactText(pieces[index] ?? ""), shape?.secrets ?? []).length === 0
          ? (shape?.secrets ?? [])
          : [],
      );
      const exposed = leaked(redactText(text), hidden);
      if (exposed.length > 0) failures.push(`${JSON.stringify(text)}: ${exposed.join(",")}`);
    }

    expect(failures).toEqual([]);
  });
});

// Recording and report receipt redact on the daemon's event loop, before the text is cut to size,
// so the time redaction takes has to grow with the text. Each family is one hostile shape that a
// quadratic pattern turns into seconds at 64 KiB and minutes at 1 MiB. A fixed number of
// milliseconds passes on a fast machine and fails on a busy one, so a family is held to its own
// 64 KiB time: 1 MiB is sixteen times the text and may take up to 64 times as long, which a linear
// scan stays well under and a quadratic one (256 times) does not. The ratio is of the thread's CPU
// time, so a pause while the machine is busy does not count; the ceilings are wall time, and far
// above what a linear scan takes.
describe("redaction time", () => {
  type Family = (size: number) => string;

  // One long run of one kind of character: a linear scan reads it in a few milliseconds a MiB,
  // and a quadratic one reads it once for each of its characters.
  const LONG_RUNS: Record<string, Family> = {
    "a next line of blanks": (size) => `password:\n${" ".repeat(size)}[redacted]`,
    "a next line of blanks, then a frame": (size) =>
      `password:\n${" ".repeat(size)}at login (/app/auth.ts:1:1)`,
    "a block scalar line of blanks": (size) => `password: |\n${" ".repeat(size)}[redacted]`,
    "a header and a next line of blanks, then a quote": (size) =>
      `Authorization:\n${" ".repeat(size)}"value"`,
    "a folded header of blanks": (size) => `Cookie:\n${" ".repeat(size)}a=b`,
    "a folded header that is redacted": (size) => `Cookie:\n${" ".repeat(size)}[redacted]`,
    "blanks inside a JSON key": (size) => `{"password"${" ".repeat(size)}: "value"}`,
    "backslashes inside a JSON key": (size) => `{"password"${"\\".repeat(size)}n: "value"}`,
    "backslashes before a JSON key": (size) => `${"\\".repeat(size)}"password\\":"x`,
    "bearer and blanks": (size) => `bearer${" ".repeat(size)}`,
    "a flag and blanks": (size) => `--password${" ".repeat(size)}`,
    "a header and blanks, then a quote": (size) => `Authorization:${" ".repeat(size)}"`,
    "a quoted header of escaped quotes": (size) => `"Cookie: ${'\\"'.repeat(size / 2)}`,
    "a block marker and blanks": (size) => `password=|${" ".repeat(size)}`,
  };

  // Tens of thousands of small matches in a MiB, each of which costs something.
  const MANY_MATCHES: Record<string, Family> = {
    "scheme-like words": (size) => "a.".repeat(size / 2),
    "scheme-like words that end in a scheme": (size) => `${"a-".repeat(size / 2)}://`,
    "userinfo-like pieces": (size) => `http://${"a:".repeat(size / 2)}`,
    "words that end in a secret word": (size) => `${"a".repeat(60)}password`.repeat(size / 68),
    "a quote that never closes": (size) => `password="${"a".repeat(size)}`,
    "many quotes that never close": (size) => 'password="a '.repeat(size / 13),
    "repeated flags": (size) => "--password --password ".repeat(size / 22),
    "repeated headers": (size) => "Authorization: ".repeat(size / 15),
    "quoted headers that never close": (size) => '"Cookie: a '.repeat(size / 11),
    "keys with a value on the next line": (size) => "password:\n  a\n".repeat(size / 14),
    "block scalars": (size) => "password: |\n  a\n".repeat(size / 17),
    "keys with no value": (size) => "password: ".repeat(size / 10),
    "block markers with comments": (size) => "password: | #".repeat(size / 13),
    "tab-indented keys": (size) => "token:\n\t".repeat(size / 8),
    "list item keys": (size) => "- password: |\n".repeat(size / 14),
  };

  const FAMILIES = { ...LONG_RUNS, ...MANY_MATCHES };
  const SMALL = 64 * 1024;
  const LARGE = MB;
  const SAMPLES = 3;
  const SMALL_CEILING_MS = 250;
  const LARGE_CEILING_MS = 2_000;
  const MAX_RATIO = 64;
  const MIN_BASELINE_MS = 1;

  interface Sample {
    wallMs: number;
    /** The thread's CPU time, user and system. */
    cpuMs: number;
  }

  function sampleOf(run: (text: string) => void, text: string): Sample {
    const cpuBefore = process.threadCpuUsage();
    const started = performance.now();
    run(text);
    const wallMs = performance.now() - started;
    const cpu = process.threadCpuUsage(cpuBefore);
    return { wallMs, cpuMs: (cpu.user + cpu.system) / 1_000 };
  }

  function median(values: number[]): number {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
  }

  // The inputs are built before anything is timed, `run` is warmed on the small one, and the small
  // and the large input are timed in turns. A small input that is already slow stops the test before
  // the large one is run: a quadratic scan of 1 MiB would take minutes.
  function expectLinear(make: Family, run: (text: string) => void): void {
    const small = make(SMALL);
    const large = make(LARGE);
    run(small);
    const smalls: Sample[] = [];
    const larges: Sample[] = [];
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const quick = sampleOf(run, small);
      expect(quick.wallMs).toBeLessThan(SMALL_CEILING_MS);
      smalls.push(quick);
      larges.push(sampleOf(run, large));
    }

    expect(Math.max(...larges.map((sample) => sample.wallMs))).toBeLessThan(LARGE_CEILING_MS);
    const smallCpu = median(smalls.map((sample) => sample.cpuMs));
    const largeCpu = median(larges.map((sample) => sample.cpuMs));
    expect(largeCpu).toBeLessThanOrEqual(MAX_RATIO * Math.max(smallCpu, MIN_BASELINE_MS));
  }

  test.each(Object.keys(FAMILIES))("redacting %s takes time in proportion to its size", (name) => {
    const make = FAMILIES[name];
    if (make === undefined) throw new Error(`no family ${name}`);

    expectLinear(make, (text) => redactText(text));
  });

  test.each(["a next line of blanks", "a folded header of blanks", "scheme-like words"])(
    "recording a problem of %s takes time in proportion to its size",
    (name) => {
      const make = FAMILIES[name];
      if (make === undefined) throw new Error(`no family ${name}`);

      expectLinear(make, (message) => occurrence({ message }));
    },
  );
});

function sizeOf(...occurrences: ReturnType<typeof occurrence>[]): number {
  const probe = createProblemLog({ file: null, maxBytes: MB });
  for (const item of occurrences) addProblem(probe, item);
  return probe.bytes;
}

describe("ceiling", () => {
  test("counts UTF-8 bytes when admitting and reloading problems", () => {
    const log = createProblemLog({ file: null, maxBytes: 800 });
    expect(addProblem(log, occurrence({ message: "🙂".repeat(200) }))).toBe("refused");
    addProblem(log, occurrence({ message: "small 界" }));
    const reloaded = createProblemLog({ file: toProblemLogFile(log), maxBytes: 800 });
    expect(reloaded.bytes).toBeGreaterThanOrEqual(
      Buffer.byteLength(JSON.stringify(listProblems(reloaded)[0])),
    );
  });

  test("counts a repeated problem without growing its contexts past the byte ceiling", () => {
    const log = createProblemLog({ file: null, maxBytes: 1024 });
    addProblem(log, occurrence({ message: "same problem" }));
    addProblem(log, occurrence({ message: "same problem", fields: { detail: "界".repeat(500) } }));
    expect(listProblems(log)[0]?.count).toBe(2);
    expect(Buffer.byteLength(JSON.stringify(listProblems(log)))).toBeLessThanOrEqual(1024);
    expect(log.bytes).toBeLessThanOrEqual(1024);
  });

  test("refuses new problems past the ceiling, keeps counting known ones, never drops old ones", () => {
    const first = occurrence({ message: "first", error: failAt("load", "first") });
    const second = occurrence({ message: "second", error: failAt("save", "second") });
    const log = createProblemLog({ file: null, maxBytes: sizeOf(first, second) });

    expect(addProblem(log, first)).toBe("added");
    expect(addProblem(log, second)).toBe("added");
    expect(addProblem(log, occurrence({ message: "third", stack: null }))).toBe("refused");
    expect(addProblem(log, occurrence({ message: "fourth", stack: null }))).toBe("refused");
    expect(addProblem(log, first)).toBe("merged");

    expect(log.refused).toBe(2);
    expect(listProblems(log).map((entry) => entry.message)).toEqual(
      expect.arrayContaining(["first", "second"]),
    );
    expect(listProblems(log).find((entry) => entry.message === "first")?.count).toBe(2);
  });

  test("deleting an entry frees its space and clearing resets the refused count", () => {
    const first = occurrence({ message: "first" });
    const log = createProblemLog({ file: null, maxBytes: sizeOf(first) + 10 });
    addProblem(log, first);
    expect(addProblem(log, occurrence({ message: "second" }))).toBe("refused");

    const [entry] = listProblems(log);
    expect(deleteProblems(log, [entry.id, "missing"])).toEqual([entry.id]);
    expect(log.bytes).toBe(0);
    expect(addProblem(log, occurrence({ message: "second" }))).toBe("added");

    clearProblems(log);
    expect(listProblems(log)).toHaveLength(0);
    expect(log.refused).toBe(0);
  });
});

describe("merging", () => {
  test("a lower merge ceiling refuses new entries but still counts known ones", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    expect(mergeProblem(log, reported())).toBe("added");
    expect(mergeProblem(log, reported({ message: "another" }), { maxBytes: log.bytes })).toBe(
      "refused",
    );
    expect(mergeProblem(log, reported(), { maxBytes: log.bytes })).toBe("merged");
    expect(log.refused).toBe(3);
    expect(listProblems(log)[0]?.count).toBe(6);
  });
});

describe("file", () => {
  test("round-trips through its file and keeps its size accounting", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(log, occurrence({ error: new Error("boom") }));
    addProblem(log, occurrence({ level: "warn", message: "slow" }));
    log.refused = 3;

    const text = JSON.stringify(toProblemLogFile(log));
    const reloaded = createProblemLog({
      file: ProblemLogFileSchema.assert(JSON.parse(text)),
      maxBytes: MB,
    });

    expect(listProblems(reloaded)).toEqual(listProblems(log));
    expect(reloaded.refused).toBe(3);
    expect(reloaded.bytes).toBeGreaterThan(0);
  });

  test("formats an entry as plain text with its stack and contexts", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(
      log,
      occurrence({ error: new Error("boom"), fields: { serverId: "srv_1" }, at: new Date(0) }),
    );
    const text = formatProblemAsText(listProblems(log)[0]);
    expect(text).toContain("[error] app: Timeline load failed: boom");
    expect(text).toContain("Seen 1 time, first 1970-01-01T00:00:00.000Z");
    expect(text).toContain("Stack:\nError: boom\n    at ");
    expect(text).toContain("At 1970-01-01T00:00:00.000Z: serverId=srv_1");
  });
});
describe("expiry", () => {
  const now = new Date("2026-11-12T12:00:00Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  test("a warning that stopped a week ago goes, an error that stopped a month ago goes", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(log, occurrence({ level: "warn", message: "Old warning", at: daysAgo(8) }));
    addProblem(log, occurrence({ level: "warn", message: "Recent warning", at: daysAgo(6) }));
    addProblem(log, occurrence({ level: "error", message: "Old error", at: daysAgo(31) }));
    addProblem(log, occurrence({ level: "error", message: "Recent error", at: daysAgo(20) }));
    const bytesBefore = log.bytes;

    const expired = expireProblems(log, now);

    expect(expired).toHaveLength(2);
    expect(
      listProblems(log)
        .map((entry) => entry.message)
        .sort(),
    ).toEqual(["Recent error", "Recent warning"]);
    expect(log.bytes).toBeLessThan(bytesBefore);
  });

  test("a problem that keeps recurring is never old, however long ago it began", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    addProblem(log, occurrence({ level: "warn", message: "Loop", at: daysAgo(40) }));
    addProblem(log, occurrence({ level: "warn", message: "Loop", at: daysAgo(1) }));

    expect(expireProblems(log, now)).toEqual([]);
    expect(listProblems(log)[0]).toMatchObject({
      count: 2,
      firstSeenAt: daysAgo(40).toISOString(),
    });
  });

  test("an entry with an unreadable time stays, and the refused count survives expiry", () => {
    const log = createProblemLog({ file: null, maxBytes: MB });
    log.refused = 3;
    addProblem(log, occurrence({ level: "warn", message: "Odd time", at: daysAgo(1) }));
    const [entry] = listProblems(log);
    log.entries.set(entry.id, { ...entry, lastSeenAt: "not a time" });

    expect(expireProblems(log, now)).toEqual([]);
    expect(log.refused).toBe(3);
  });
});
