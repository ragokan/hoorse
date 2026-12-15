// The app over the fixture Core (synthetic hosts and sessions, no daemon): what App.test.tsx and the
// macOS screenshot test open. Not shipped: App.tsx is the entry.
import { mount } from "nsh";
import { createFixtureCore } from "../../core/fixtures";
import { HoorseApp } from "../root";

mount(() => <HoorseApp core={createFixtureCore()} />);