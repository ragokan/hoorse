import { Plugin, Skill } from "@opencode/plugin";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const bundled = [
  {
    name: "hoorse",
    description: "OpenCode sessions and local subagents through opencode-improved.",
    autoinvoke: true,
  },
] as const;

export async function registerBundledSkills(ctx: Plugin.Context) {
  const skills = await Promise.all(
    bundled.map(async ({ name, description, autoinvoke }) => {
      const file = new URL(`./assets/${name}/SKILL.md`, import.meta.url);
      const content = (await readFile(file, "utf8")).trim();
      return Skill.Info.make({
        id: Skill.ID.make(name),
        name: Skill.Name.make(name),
        description,
        autoinvoke,
        path: Skill.Info.fields.path.make(fileURLToPath(file)),
        content,
      });
    }),
  );
  await ctx.skill.transform((editor) => {
    for (const skill of skills) editor.add(skill);
  });
}
