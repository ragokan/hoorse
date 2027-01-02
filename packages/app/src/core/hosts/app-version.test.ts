// The hello's appVersion must say this app's version: the daemon refuses another release than its
// own, and records it as the connected client's version (Settings > Devices). A stale literal here
// once said nsh-0.1.0 while the app was labelled 0.8.20 (nsh.json). appInfo().version is the version NSH built the
// app with: nsh.json's "version" for a development or test build, and what `nsh package`
// was given (nsh.json's version by default) for a packaged one. The test reads nsh.json
// too, so a runtime that disagreed with it would fail here.
//   nsh test -j 1 src/core/hosts/app-version.test.ts
import { appInfo } from "nsh";
import { describe, expect, test } from "nsh/test";
import nshJson from "../../../nsh.json";
import { helloAppVersion } from "./connection";

describe("helloAppVersion (the hello's appVersion)", () => {
  test("is nsh-<nsh.json's version>, read through appInfo()", () => {
    expect(appInfo().version?.trim()).toBe(nshJson.version);
    expect(helloAppVersion()).toBe(`nsh-${nshJson.version}`);
  });
});
