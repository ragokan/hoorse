// Dev entry for the 300-folder sidebar bench (bench300.device.test.tsx): the fixture plus 300
// sessions, each in its own folder and project, so the sidebar's first render resolves 300 folder
// identities on one host. Base-vs-tip pairs run this same entry on the commit before the fix.
import { mount } from "nsh";
import { HoorseApp } from "../../../app";
import { coreFromStores, HostStore, SidebarPrefs } from "../../../core";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { buildFixture, FakeLink, FakeTransport } from "../../../core/fixtures";
import { registerAddProjectFeature } from "../../add-project";
import { registerUsageFeature } from "../../usage";
import { registerSidebarFeature } from "../register";

function bench300Core() {
  const data = buildFixture();
  const template = data.sessions.find((session) => session.id === "ses_fx_idle");
  if (!template) throw new Error("bench300 entry: the base fixture changed");
  const now = Date.now();
  for (let i = 0; i < 300; i++) {
    const directory = `/bench300/f${i}`;
    const at = now - i * 60_000;
    data.projects.push({
      id: `prj_bench300_${i}`,
      canonical: directory,
      vcs: "git",
      name: `Bench ${i}`,
      icon: { color: "#7c5cff" },
      time: { created: at, updated: at, active: at },
      sandboxes: [],
    });
    data.sessions.push({
      ...template,
      id: `ses_bench300_${i}`,
      projectID: `prj_bench300_${i}`,
      title: `Bench task ${i}`,
      location: { directory },
      time: { created: at, updated: at, busy: at, idle: at, viewed: at },
    });
  }
  const entry = { id: "local", kind: "local" as const, label: "", url: "ws://127.0.0.1:3737/ws" };
  const store = new HostStore("local", () => entry, new FakeLink(new FakeTransport(data)));
  return coreFromStores({ stores: [store], sidebar: new SidebarPrefs(false), fixture: true });
}

registerSidebarFeature();
registerAddProjectFeature();
registerUsageFeature();
const core = bench300Core();
withExtFixtures(core);
mount(() => <HoorseApp core={core} />);