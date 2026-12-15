import { expect, test } from "nsh/test";
import { featureCommand, folderRelativePath } from "./feature-commands";

test("paths become folder-relative; paths outside the folder are refused", () => {
  expect(folderRelativePath("/Users/me/app", "/Users/me/app/src/a.ts")).toBe("src/a.ts");
  expect(folderRelativePath("/Users/me/app/", "/Users/me/app")).toBe("");
  expect(folderRelativePath("/Users/me/app", "./src//b/../a.ts/")).toBe("src/a.ts");
  expect(folderRelativePath("/Users/me/app", "/Users/me/application/a.ts")).toBe(null);
  expect(folderRelativePath("/Users/me/app", "/etc/hosts")).toBe(null);
  expect(folderRelativePath("/Users/me/app", "../other.ts")).toBe(null);
});

test("a feature command runs its newest handler; false when none or it declines", () => {
  const command = featureCommand<{ n: number }>("test.command");
  expect(featureCommand("test.command") === (command as unknown)).toBe(true);
  expect(command.available()).toBe(false);
  expect(command.run({ n: 1 })).toBe(false);
  const seen: string[] = [];
  const offA = command.handle((p) => void seen.push(`a${p.n}`));
  const offB = command.handle((p) => {
    seen.push(`b${p.n}`);
    return p.n > 2;
  });
  expect(command.run({ n: 2 })).toBe(false);
  expect(command.run({ n: 3 })).toBe(true);
  offB();
  expect(command.run({ n: 4 })).toBe(true);
  offA();
  expect(command.available()).toBe(false);
  expect(seen).toEqual(["b2", "b3", "a4"]);
});