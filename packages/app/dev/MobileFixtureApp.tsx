// FixtureApp on a device: the composer's device tests open this entry. A test cannot read the platform, so the app
// writes it to its storage (`app.storage()["harness.platform"]`), which names the artifact folder
// (artifacts/mobile/<platform>/) and which src/features/composer/dev/mobile.screens.test.tsx waits for first.
import { Storage, platform } from "nsh";
import "./FixtureApp";

void Storage.setItem("harness.platform", platform.os);
