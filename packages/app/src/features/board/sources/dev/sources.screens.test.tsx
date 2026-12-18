// Screens of the Board Sources sheet over the fake Board source, drawn headless in Chrome:
//   nsh test --target web src/features/board/sources/dev/sources.screens.test.tsx
// Saved to artifacts/board-sources/.
import { type App, open, test } from "nsh/test";

const CONFIG_KEY = "@hoorse:dev/board-sources";
let drawn = true;

async function frame(
  config: object,
  width: number,
  height: number,
  platform: "macos" | "android" = "macos",
  safeArea?: { top: number; bottom: number },
): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform,
    width,
    height,
    ...(safeArea ? { safeArea } : {}),
    storage: { [CONFIG_KEY]: JSON.stringify(config) },
  });
  await app.waitFor("id:sources-project-row", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("Aurora v2"));
  await app.wait(300);
  return app;
}

async function shot(app: App, name: string) {
  if (!drawn) return;
  try {
    await app.screenshot("artifacts/board-sources/" + name + ".png");
  } catch (error) {
    if (!/real platform/.test(String(error))) throw error;
    drawn = false;
  }
}

test("01 mac sheet", async () => {
  using app = await frame({}, 1440, 900);
  await shot(app, "01-mac-sheet");
});

test("02 mac add-project error", async () => {
  using app = await frame({}, 1440, 900);
  await app.press("id:sources-project-change");
  await app.waitFor("id:sources-project-input");
  await app.clear("id:sources-project-input");
  await app.type("id:sources-project-input", "acme/projects/999");
  await app.press("id:sources-project-confirm");
  await app.waitUntil(() => app.texts().includes("Not found or no access"));
  await app.wait(150);
  await shot(app, "02-mac-add-project-error");
});

test("03 phone sheet", async () => {
  using app = await frame({}, 390, 844);
  await shot(app, "03-phone-sheet");
});

test("04 phone add-project error", async () => {
  using app = await frame({}, 390, 844);
  await app.press("id:sources-project-change");
  await app.waitFor("id:sources-project-input");
  await app.clear("id:sources-project-input");
  await app.type("id:sources-project-input", "acme/projects/999");
  await app.press("id:sources-project-confirm");
  await app.waitUntil(() => app.texts().includes("Not found or no access"));
  await app.wait(150);
  await shot(app, "04-phone-add-project-error");
});

test("05 mac sheet with an owner set on the host", async () => {
  using app = await frame({ owners: ["northwind"] }, 1440, 900);
  await app.waitFor("id:sources-owners");
  await shot(app, "05-mac-sheet-owners");
});

test("06 phone sheet with two owners set on the host", async () => {
  using app = await frame({ owners: ["northwind", "harbor"] }, 390, 844);
  await app.waitFor("id:sources-owners");
  await shot(app, "06-phone-sheet-owners");
});

/** Two hosts, the second keeping the Board fresh: the sheet once the probe has answered, reading on the second. */
async function hostsFrame(width: number, height: number): Promise<App> {
  const app = await open("./Entry.tsx", {
    platform: "macos",
    width,
    height,
    storage: { [CONFIG_KEY]: JSON.stringify({ twoHosts: true, refreshing: true }) },
  });
  await app.waitFor("id:sources-reader-line", { timeout: 20_000 });
  await app.waitFor("id:sources-project-row", { timeout: 20_000 });
  await app.waitUntil(() => app.texts().includes("Read on Build box · keeps the Board fresh every 5 minutes"));
  await app.wait(600);
  return app;
}

test("07 mac two hosts, one keeps the Board fresh", async () => {
  using app = await hostsFrame(1440, 900);
  await shot(app, "07-mac-hosts-refreshing");
});

test("08 phone two hosts, one keeps the Board fresh", async () => {
  // Tall, so the hosts below the form show without scrolling.
  using app = await hostsFrame(390, 1300);
  await shot(app, "08-phone-hosts-refreshing");
});
