import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { waitFor } from "../../test-utils/bun";
import { startSettings } from "../config/fixtures/service";
import { problemsPlugin, reported } from "../../test-utils/fixtures";

test("native General overrides create no catalog warning", async () => {
  await using service = await startSettings("{}", undefined, [problemsPlugin]);
  const file = path.join(service.root, "config/opencode/agents/general.md");
  await mkdir(path.dirname(file));
  await Bun.write(
    file,
    "---\nmode: subagent\ndescription: Authored General\n---\nReturn a short answer.\n",
  );
  await waitFor(async () => {
    const catalog = await service.call<{ data: { id: string; description?: string }[] }>(
      "catalog.agent.list",
    );
    expect(catalog.data).toContainEqual(
      expect.objectContaining({ id: "general", description: "Authored General" }),
    );
  });
  const result = await service.call("info.get");
  expect(result).toEqual({ controlFolder: service.control, problems: [] });
  const { problems } = await reported(service.client, service.control);
  expect(problems.filter((problem) => problem.code.startsWith("delegation."))).toEqual([]);
  expect(await service.call("info.get")).toEqual(result);
}, 30_000);
