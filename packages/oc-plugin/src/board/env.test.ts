import { afterEach, beforeEach, expect, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  boardEnvOptions,
  configureBoardEnv,
  noteTokenSource,
  ownersKeyPart,
  parseDotenv,
  readBoardSettings,
  refuseFileToken,
  resetBoardEnv,
} from "./env";

const TOKEN = "ghp_fake_board_token";
const OPTIONS = {
  boardEnvFile: "",
  boardTokenKey: "BOARD_TOKEN",
  boardOwnersKey: "BOARD_OWNERS",
};

let dir: string;
let file: string;
let t = 1_000_000;
let logged: Record<string, unknown>[] = [];
const log = (entry: Record<string, unknown>) => void logged.push(entry);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "board-env-"));
  file = join(dir, ".env");
  OPTIONS.boardEnvFile = file;
  t = 1_000_000;
  logged = [];
  resetBoardEnv();
});
afterEach(async () => {
  resetBoardEnv();
  await rm(dir, { recursive: true, force: true });
});

const configure = (options: Record<string, unknown> = OPTIONS) =>
  configureBoardEnv(options, { now: () => t, log });

test("dotenv lines: export, quotes, comments, blanks, CRLF, and the first line for a key wins", () => {
  const text = [
    "# a comment",
    "",
    "BOARD_TOKEN=first",
    "BOARD_TOKEN=second",
    'export BOARD_OWNERS="north wind, harbor"',
    "OTHER='kept out'",
    "BOARD_PLAIN=value # trailing comment",
    "BOARD_SINGLE='quoted # not a comment'",
    "BOARD_CRLF=crlf\r",
    "  BOARD_PADDED  =  padded  ",
    "BOARD_EMPTY=",
    "not a line",
    "=novalue",
  ].join("\n");
  const wanted = [
    "BOARD_TOKEN",
    "BOARD_OWNERS",
    "BOARD_PLAIN",
    "BOARD_SINGLE",
    "BOARD_CRLF",
    "BOARD_PADDED",
    "BOARD_EMPTY",
  ];
  expect(parseDotenv(text, wanted)).toEqual({
    BOARD_TOKEN: "first",
    BOARD_OWNERS: "north wind, harbor",
    BOARD_PLAIN: "value",
    BOARD_SINGLE: "quoted # not a comment",
    BOARD_CRLF: "crlf",
    BOARD_PADDED: "padded",
  });
  // A key nobody asked for is never held.
  expect(Object.keys(parseDotenv(text, ["BOARD_TOKEN"]))).toEqual(["BOARD_TOKEN"]);
});

test("the options: an absolute path or ~/, and keys that are names; anything else is ignored and named once", () => {
  expect(boardEnvOptions({})).toEqual({ options: undefined, invalid: [] });
  expect(boardEnvOptions(undefined)).toEqual({ options: undefined, invalid: [] });
  expect(boardEnvOptions(OPTIONS)).toEqual({
    options: { file, tokenKey: "BOARD_TOKEN", ownersKey: "BOARD_OWNERS" },
    invalid: [],
  });
  expect(boardEnvOptions({ boardEnvFile: "~/.config/x/.env", boardTokenKey: "T_1" })).toEqual({
    options: { file: join(homedir(), ".config/x/.env"), tokenKey: "T_1" },
    invalid: [],
  });
  // Either key may be left out; a file with no key is nothing to read.
  expect(boardEnvOptions({ boardEnvFile: file })).toEqual({ options: { file }, invalid: [] });
  const bad = boardEnvOptions({
    boardEnvFile: "relative/.env",
    boardTokenKey: "has space",
    boardOwnersKey: 7,
  });
  expect(bad).toEqual({
    options: undefined,
    invalid: ["boardEnvFile", "boardTokenKey", "boardOwnersKey"],
  });
  // A bad key is dropped, the file and the other key stay.
  expect(
    boardEnvOptions({ boardEnvFile: file, boardTokenKey: "1BAD", boardOwnersKey: "OK" }),
  ).toEqual({ options: { file, ownersKey: "OK" }, invalid: ["boardTokenKey"] });
});

test("an invalid option is logged once, with its name and never its value", async () => {
  const secret = "not valid " + TOKEN;
  configure({ boardEnvFile: file, boardTokenKey: secret });
  expect(await readBoardSettings()).toEqual({});
  configure({ boardEnvFile: file, boardTokenKey: secret });
  expect(logged).toEqual([{ code: "board.env_options_invalid", options: ["boardTokenKey"] }]);
  expect(JSON.stringify(logged)).not.toContain(TOKEN);
});

test("no options, no file, or no key: nothing to read and nothing wrong", async () => {
  resetBoardEnv();
  expect(await readBoardSettings()).toEqual({});
  configure();
  expect(await readBoardSettings()).toEqual({});
  await writeFile(file, "SOMETHING_ELSE=1\n");
  t += 61_000;
  expect(await readBoardSettings()).toEqual({});
  expect(logged).toEqual([]);
});

test("the token is read on the first call; the file is looked at again once a minute and re-read only when it changed", async () => {
  await writeFile(file, "BOARD_TOKEN=" + TOKEN + "\n");
  const before = new Date(Date.UTC(2026, 11, 1));
  await utimes(file, before, before);
  configure();
  expect(await readBoardSettings()).toEqual({ token: TOKEN });
  // Inside the minute, a change isn't looked at.
  await writeFile(file, "BOARD_TOKEN=ghp_fake_second_token\n");
  t += 59_000;
  expect((await readBoardSettings()).token).toBe(TOKEN);
  // Past it, the changed file is read again.
  t += 2_000;
  expect((await readBoardSettings()).token).toBe("ghp_fake_second_token");
  // The same size and modification time: looked at, not read again.
  const stamp = new Date(Date.UTC(2026, 11, 2));
  await utimes(file, stamp, stamp);
  t += 61_000;
  await readBoardSettings();
  await writeFile(file, "BOARD_TOKEN=ghp_fake_third_token_\n");
  await utimes(file, stamp, stamp);
  t += 61_000;
  expect((await readBoardSettings()).token).toBe("ghp_fake_second_token");
  // The file going away takes the token with it.
  await rm(file);
  t += 61_000;
  expect(await readBoardSettings()).toEqual({});
  expect(logged).toEqual([]);
});

test("a token GitHub refused is gone until the file changes", async () => {
  await writeFile(file, "BOARD_TOKEN=" + TOKEN + "\n");
  configure();
  expect((await readBoardSettings()).token).toBe(TOKEN);
  refuseFileToken(TOKEN);
  expect(await readBoardSettings()).toEqual({});
  // A refusal of some other token (gh's) doesn't touch the file's.
  t += 61_000;
  expect(await readBoardSettings()).toEqual({});
  await writeFile(file, "BOARD_TOKEN=ghp_fake_new_token\n");
  t += 61_000;
  expect(await readBoardSettings()).toEqual({ token: "ghp_fake_new_token" });
  refuseFileToken("not the file's token");
  expect((await readBoardSettings()).token).toBe("ghp_fake_new_token");
  expect(logged).toEqual([{ code: "board.token_rejected" }]);
});

test("the token stays in memory: in no log line and in no process environment", async () => {
  await writeFile(file, "BOARD_TOKEN=" + TOKEN + "\n");
  configure();
  await readBoardSettings();
  noteTokenSource("file");
  refuseFileToken(TOKEN);
  noteTokenSource("gh");
  expect(JSON.stringify(logged)).not.toContain(TOKEN);
  expect(Object.values(process.env)).not.toContain(TOKEN);
  expect(Object.keys(process.env)).not.toContain("BOARD_TOKEN");
});

test("the token's source is logged once, each time it changes", () => {
  configure();
  noteTokenSource("gh");
  noteTokenSource("gh");
  noteTokenSource("file");
  noteTokenSource("file");
  noteTokenSource("gh");
  expect(logged).toEqual([
    { code: "board.token_source", source: "gh" },
    { code: "board.token_source", source: "file" },
    { code: "board.token_source", source: "gh" },
  ]);
});

test("with no settings file configured the source says nothing", () => {
  noteTokenSource("gh");
  noteTokenSource("file");
  configureBoardEnv({}, { now: () => t, log });
  noteTokenSource("gh");
  expect(logged).toEqual([]);
});

test("configuring again with the same options keeps what was read", async () => {
  await writeFile(file, "BOARD_TOKEN=" + TOKEN + "\n");
  configure();
  expect((await readBoardSettings()).token).toBe(TOKEN);
  refuseFileToken(TOKEN);
  // Every Location registers the area and configures it.
  configure();
  expect(await readBoardSettings()).toEqual({});
  // Other options are another setting.
  configure({ boardEnvFile: file, boardTokenKey: "BOARD_TOKEN" });
  expect((await readBoardSettings()).token).toBe(TOKEN);
});

test("owners: split on commas, trimmed, lower-cased and de-duplicated, in the order given", async () => {
  await writeFile(
    file,
    "BOARD_TOKEN=" + TOKEN + "\nBOARD_OWNERS= Northwind , harbor,NORTHWIND ,\n",
  );
  configure();
  expect(await readBoardSettings()).toEqual({ token: TOKEN, owners: ["northwind", "harbor"] });
  expect(logged).toEqual([]);
});

test("an entry that isn't a GitHub login is dropped, and the drops are counted in one log line", async () => {
  await writeFile(
    file,
    "BOARD_OWNERS=northwind, not a login, -lead, x_y," + "a".repeat(40) + ",harbor\n",
  );
  configure();
  expect((await readBoardSettings()).owners).toEqual(["northwind", "harbor"]);
  expect(logged).toEqual([{ code: "board.owners_invalid", count: 4 }]);
});

test("an empty value, or nothing valid in it, is no owners at all", async () => {
  for (const [value, count] of [
    ["", 0],
    [" , ,", 0],
    ["bad name", 1],
  ] as const) {
    resetBoardEnv();
    logged = [];
    await writeFile(file, "BOARD_OWNERS=" + value + "\n");
    configure();
    expect(await readBoardSettings()).toEqual({});
    expect(logged).toEqual(count === 0 ? [] : [{ code: "board.owners_invalid", count }]);
  }
});

test("more than ten owners keep the first ten, and the rest are counted as dropped", async () => {
  const names = Array.from({ length: 12 }, (_, index) => "owner" + index);
  await writeFile(file, "BOARD_OWNERS=" + names.join(",") + "\n");
  configure();
  expect((await readBoardSettings()).owners).toEqual(names.slice(0, 10));
  expect(logged).toEqual([{ code: "board.owners_invalid", count: 2 }]);
});

test("the owners need no token and the token no owners: either key may be left out of the options", async () => {
  await writeFile(file, "BOARD_TOKEN=" + TOKEN + "\nBOARD_OWNERS=northwind\n");
  configure({ boardEnvFile: file, boardOwnersKey: "BOARD_OWNERS" });
  expect(await readBoardSettings()).toEqual({ owners: ["northwind"] });
  configure({ boardEnvFile: file, boardTokenKey: "BOARD_TOKEN" });
  expect(await readBoardSettings()).toEqual({ token: TOKEN });
});

test("a refused token leaves the owners in force", async () => {
  await writeFile(file, "BOARD_TOKEN=" + TOKEN + "\nBOARD_OWNERS=northwind\n");
  configure();
  await readBoardSettings();
  refuseFileToken(TOKEN);
  expect(await readBoardSettings()).toEqual({ owners: ["northwind"] });
});

test("an edit changes the owners within a minute; the key part is the sorted list, and nothing when unset", async () => {
  await writeFile(file, "BOARD_OWNERS=northwind\n");
  configure();
  expect((await readBoardSettings()).owners).toEqual(["northwind"]);
  await writeFile(file, "BOARD_OWNERS=harbor,aurora\n");
  t += 61_000;
  const owners = (await readBoardSettings()).owners;
  expect(owners).toEqual(["harbor", "aurora"]);
  expect(ownersKeyPart(owners)).toBe(":owners=aurora,harbor");
  expect(ownersKeyPart(["aurora", "harbor"])).toBe(ownersKeyPart(owners));
  expect(ownersKeyPart(undefined)).toBe("");
  expect(ownersKeyPart([])).toBe("");
});
