// The integrated app (every feature on the fixture Core) with a dev host event that answers the fixture's caching
// question from another device: the daemon drops the form and relays `form.replied`, as it does when a phone
// answers. For src/app/answer-elsewhere.test.tsx.
import { host, mount } from "nsh";
import { createFixtureCore, fixtureIds, fixtureTransport } from "../../core/fixtures";
import { registerFeatures } from "../../features";
import { HoorseApp } from "../root";

const core = createFixtureCore();
registerFeatures(core);
const fake = fixtureTransport(core);

host.on("dev.answer-elsewhere", () => {
  const form = fake.forms.find((entry) => entry.sessionID === fixtureIds.needsAnswer);
  if (!form) return;
  fake.forms = fake.forms.filter((entry) => entry !== form);
  fake.emit("form.replied", { sessionID: form.sessionID, id: form.id, answer: { q0: "redis" } });
});

mount(() => <HoorseApp core={core} />);
