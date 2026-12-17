// The picker of the "Hide these from Hoorse" report: the real projects beside the folders agents leave behind.
// `marked` plays the plugin's rule (`temporary` on a project in a temp root or a tmp/.tmp/temp folder); unmarked,
// it is the list as it was before the rule. b20 and verify sit under ~/.local/state, so only Hide removes them.
import type { Core } from "../core";
import { fixtureTransport } from "./index";
import { FIXTURE_HOME } from "./data";
import type { Project } from "../types";

const DAY = 24 * 60 * 60 * 1000;
const SCRATCH = "/private/tmp/claude-501/-Users-demo-coding";
const STATE = `${FIXTURE_HOME}/.local/state/hoorse`;

/** [id, canonical folder, whether the plugin marks it throwaway]. */
const ROWS: readonly (readonly [string, string, boolean])[] = [
  ["prj_coding", `${FIXTURE_HOME}/coding`, false],
  ["prj_godwito", `${FIXTURE_HOME}/coding/godwito`, false],
  ["prj_golearn", `${FIXTURE_HOME}/coding/golearn`, false],
  ["prj_hoorse", `${FIXTURE_HOME}/coding/hoorse`, false],
  ["prj_rendair", `${FIXTURE_HOME}/rendair`, false],
  ["prj_warper", `${FIXTURE_HOME}/coding/warper`, false],
  ["prj_b20", `${STATE}/live-switch/b20`, false],
  ["prj_verify", `${STATE}/oc-plugin-move/verify`, false],
  ["prj_hard", `${SCRATCH}/3f0c6e1a-52d4-4f0e-9a37-0c1d7a5b8e21/scratchpad/hard`, true],
  ["prj_imgtest", `${SCRATCH}/3f0c6e1a-52d4-4f0e-9a37-0c1d7a5b8e21/scratchpad/imgtest`, true],
  ["prj_smoke", `${SCRATCH}/7b9d2c44-8e10-41a6-b5f3-6a0e93d1c7f8/scratchpad/smoke`, true],
  ["prj_scratch_1", `${SCRATCH}/0b087041-fb55-4433-bcd0-907e5fa8385a/scratchpad`, true],
  ["prj_scratch_2", `${SCRATCH}/5e2a91d3-0c77-4b68-8d14-2f6b3a9c0e57/scratchpad`, true],
  ["prj_scratch_3", `${SCRATCH}/c41f7a08-6b3e-4d92-a8c5-91e0d27b4f63/scratchpad`, true],
  ["prj_session_dir", "/private/var/folders/wt/l8vt1_kx3hjgcpmfh1bl0fs00000gn/T/opencode/btw-repro/session-dir", true],
];

/** Adds the report's projects to the local fixture host and reads them. `hidden` ids are hidden through the host, as Hide does. */
export async function addThrowawayProjects(core: Core, options: { marked: boolean; hidden?: readonly string[] }) {
  const fake = fixtureTransport(core);
  const now = Date.now();
  const rows: Project[] = ROWS.map(([id, canonical, throwaway], index) => ({
    id,
    canonical,
    name: "",
    time: { created: now - 30 * DAY, updated: now - index * DAY, active: now - index * DAY },
    sandboxes: [],
    ...(options.marked && throwaway ? { temporary: true } : {}),
  }));
  fake.data.projects.push(...rows);
  const host = core.host("local");
  await host?.sync();
  for (const id of options.hidden ?? []) await host?.hideProject(id);
}
