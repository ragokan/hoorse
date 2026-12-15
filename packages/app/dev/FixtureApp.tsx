// The whole app on the fixture core (synthetic data, no daemon): the integrated headless tests open it, and
// `nsh run dev/FixtureApp.tsx --target macos` shows it without touching real sessions.
import { mount } from "nsh";
import { HoorseApp } from "../src/app";
import { createFixtureCore } from "../src/core/fixtures";
import { withExtFixtures } from "../src/core/ext/fixtures";
import { registerFeatures } from "../src/features";

const core = createFixtureCore();
// Host-level sample data (automations, machine, usage, MCP, agents, models, logs) for src/core/ext.
withExtFixtures(core);
registerFeatures(core);

mount(() => <HoorseApp core={core} />);
