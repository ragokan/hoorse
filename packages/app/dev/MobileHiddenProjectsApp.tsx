// HiddenProjectsApp on a device: the entry the frames open on the Android emulator (see MobileFixtureApp).
import { Storage, platform } from "nsh";
import "./HiddenProjectsApp";

void Storage.setItem("harness.platform", platform.os);
