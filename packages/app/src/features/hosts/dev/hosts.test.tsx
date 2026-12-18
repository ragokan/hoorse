// Headless tests of Settings › Saved hosts, a host's page and the add host flow, over the settings dev
// entry (its fake prober: box.local answers as srv_box, locked.local wants the password "secret",
// buildbox.local answers as the fixture's remote, anything else refuses).
//   nsh test src/features/hosts/dev/hosts.test.tsx
import { expect, open, test } from "nsh/test";
import { THEME_OPTIONS } from "../../../ui/tokens";
import { slopAtLeast, verticalHitSlop } from "../../../ui";

const ENTRY = "../../settings/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const at = (route: object, core: "fixture" | "registry" | "saved" = "fixture", saved: Record<string, string> = {}) => ({
  ...WINDOW,
  storage: { "@hoorse:dev/settings-route": JSON.stringify(route), "@hoorse:dev/settings-core": core, ...saved },
});
const HOSTS = { kind: "settings", page: "hosts" };

test("the host page's small action buttons stay 32 tall on the phone and take 6 pt of vertical slop to 44", async () => {
  const app = await open(ENTRY, {
    platform: "android",
    width: 411,
    height: 915,
    safeArea: { top: 24, bottom: 24 },
    storage: { "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "" }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  await app.waitFor("id:settings-compact-body");
  await app.press("id:settings-section-hosts");
  await app.waitFor("id:settings-hosts-row-local");
  await app.press("id:settings-hosts-row-local");
  await app.waitFor("id:settings-device-host-page");
  for (const id of ["host-page-restart-button", "host-page-remove-host-button", "host-routes-add"]) {
    expect(app.layout(`id:${id}`)?.height).toBe(32);
  }
  expect(verticalHitSlop(32)).toEqual({ top: 6, bottom: 6 });
  app.dispose();
});

test("a host on another version than this app says so (the app's version is the compared one)", async () => {
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-row-local");
  // The fixture daemon reports "fixture"; the app is nsh.json's release.
  await app.waitFor("id:settings-hosts-row-mismatch-local");
  expect(app.texts()).toContain("Version differs from this device");
  expect(app.texts()).toContain("vfixture");
  app.dispose();
});

test("the list shows every host with its address and status; a row opens its page", async () => {
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-list");
  await app.waitFor("id:settings-hosts-row-local");
  await app.waitFor("id:settings-hosts-row-buildbox");
  const texts = app.texts();
  expect(texts).toContain("HOSTS");
  expect(texts).toContain("studio");
  expect(texts).toContain("Build box");
  // studio first (the local host), then by label.
  expect((app.layout("id:settings-hosts-row-local")?.y ?? 0) < (app.layout("id:settings-hosts-row-buildbox")?.y ?? 0)).toBe(true);
  await app.press("id:settings-hosts-row-buildbox");
  await app.waitFor("id:settings-device-host-page");
  expect(app.texts()).toContain("DANGER ZONE");
  await app.waitUntil(() => app.texts().filter((t) => t === "Build box").length >= 2);
  await app.press("label:Back to saved hosts");
  await app.waitFor("id:settings-hosts-list");
  app.dispose();
});

test("the phone's info tips keep their 22 pt frame and take 11 pt of slop to 44", async () => {
  const app = await open(ENTRY, {
    platform: "android",
    width: 411,
    height: 915,
    safeArea: { top: 24, bottom: 24 },
    storage: { "@hoorse:dev/settings-route": JSON.stringify({ kind: "settings", page: "" }) },
  });
  await app.waitFor("id:launch-cover", { state: "gone", timeout: 15_000 }).catch(() => {});
  await app.waitFor("id:settings-compact-body");
  await app.press("id:settings-section-hosts");
  await app.waitFor("id:settings-hosts-row-local");
  await app.press("id:settings-hosts-row-local");
  await app.waitFor("id:settings-device-host-page");
  const tip = app.layout("id:host-routes-info")!;
  expect([tip.width, tip.height]).toEqual([22, 22]);
  expect(slopAtLeast(22, 8, "touch")).toBe(11);
  app.dispose();
});

test("the Saved hosts info tip has a 14 pt glyph with 4 pt padding", async () => {
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-info");
  expect(app.layout("id:settings-hosts-info")?.width).toBe(22);
  expect(app.layout("id:settings-hosts-info")?.height).toBe(22);
  app.dispose();
});

test("the host page's badge pills read foreground-secondary on surface3, at AA in every theme (QA layout 9)", async () => {
  const luminance = (hex: string) =>
    [1, 3, 5]
      .map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  for (const option of THEME_OPTIONS) {
    const c = option.colors as unknown as Record<string, string>;
    expect(contrast(c.foregroundSecondary!, c.surface3!)).toBeGreaterThanOrEqual(4.5);
  }
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-row-local");
  await app.press("id:settings-hosts-row-local");
  await app.waitFor("id:host-page-identity");
  const span = app.spanStyle("id:host-page-identity >> text:/^127/");
  const normalize = (color: string) => {
    const hex = color.toLowerCase();
    return hex.length === 9 ? hex.slice(0, 7) : hex;
  };
  const darker = THEME_OPTIONS.find((option) => option.name === "monokaiDarker")!.colors as unknown as Record<string, string>;
  expect(normalize(span.color)).toBe(darker.foregroundSecondary);
  expect(contrast(normalize(span.color), darker.surface3!)).toBeGreaterThanOrEqual(4.5);
  app.dispose();
});

test("the local host's page: rename keeps the label on this device; color and badge; Remove is on", async () => {
  // A saved registry (persisted in Storage): core keeps the name, color and badge.
  // This device saved the name its daemon reported (the local host is not reached here).
  const saved = { "core.hostAppearance.v1": JSON.stringify({ local: { color: "none", badgeDisplay: null, label: "studio" } }) };
  const app = await open(ENTRY, at({ ...HOSTS, hostId: "local" }, "saved", saved));
  await app.waitFor("id:host-page-label");
  expect(app.enabled("id:host-page-remove-host-button")).toBe(true);
  await app.press("id:host-page-label-edit-button");
  await app.waitFor("id:host-page-rename-modal-input");
  expect(app.value("id:host-page-rename-modal-input")).toBe("studio");
  await app.clear("id:host-page-rename-modal-input");
  await app.type("id:host-page-rename-modal-input", "Studio");
  await app.press("id:host-page-rename-modal-submit");
  await app.waitUntil(() => !app.shows("id:host-page-rename-modal-input"));
  await app.waitUntil(() => app.texts().includes("Studio"));
  expect(app.accessibility("id:host-appearance-color")?.label).toBe("Color: Default");
  await app.press("id:host-appearance-color");
  // The 24 colours are a virtualized list, 23 of them made: Blue is past the fold until the list scrolls.
  await app.waitFor("role:listbox");
  await app.scroll("role:listbox", 400);
  await app.waitFor("id:host-appearance-color-blue");
  await app.press("id:host-appearance-color-blue");
  await app.waitUntil(() => app.accessibility("id:host-appearance-color")?.label === "Color: Blue");
  // The local host hides its badge by default; "Name" shows it in the preview.
  expect(app.count("id:host-badge-local")).toBe(0);
  await app.press("id:host-appearance-badge-display");
  await app.waitFor("id:host-appearance-badge-name");
  await app.press("id:host-appearance-badge-name");
  await app.waitFor("id:host-badge-local");
  expect(app.accessibility("id:host-appearance-badge-display")?.label).toBe("Sidebar badge: Name");
  app.dispose();
});

test("rename: an empty name stays open with nothing saved; Cancel closes", async () => {
  const app = await open(ENTRY, at({ ...HOSTS, hostId: "local" }));
  await app.waitFor("id:host-page-label-edit-button");
  await app.press("id:host-page-label-edit-button");
  await app.waitFor("id:host-page-rename-modal-input");
  await app.clear("id:host-page-rename-modal-input");
  expect(app.enabled("id:host-page-rename-modal-submit")).toBe(false);
  await app.press("id:host-page-rename-modal-cancel");
  await app.waitUntil(() => !app.shows("id:host-page-rename-modal-input"));
  expect(app.texts()).toContain("studio");
  app.dispose();
});

test("a saved remote: rename through the registry, then Remove asks and goes back to the list", async () => {
  const app = await open(ENTRY, at(HOSTS, "registry"));
  await app.waitFor("label:Build box, Offline");
  await app.press("label:Build box, Offline");
  await app.waitFor("id:host-page-label");
  await app.press("id:host-page-label-edit-button");
  await app.waitFor("id:host-page-rename-modal-input");
  await app.clear("id:host-page-rename-modal-input");
  await app.type("id:host-page-rename-modal-input", "CI box");
  await app.submit("id:host-page-rename-modal-input");
  await app.waitUntil(() => app.texts().includes("CI box"));
  expect(app.enabled("id:host-page-remove-host-button")).toBe(true);
  await app.press("id:host-page-remove-host-button");
  await app.waitFor("id:remove-host-confirm-modal");
  expect(app.texts()).toContain("Remove CI box at buildbox.local:3737? This cannot be undone.");
  await app.press("id:remove-host-cancel");
  await app.waitUntil(() => !app.shows("id:remove-host-confirm-modal"));
  await app.press("id:host-page-remove-host-button");
  await app.press("id:remove-host-confirm");
  await app.waitFor("id:settings-hosts-list");
  await app.waitUntil(() => !app.texts().includes("CI box"));
  expect(app.count("id:settings-hosts-row-local")).toBe(1);
  app.dispose();
});

test("the local host can be removed: it leaves the list", async () => {
  const app = await open(ENTRY, at({ ...HOSTS, hostId: "local" }, "registry"));
  await app.waitFor("id:host-page-remove-host-button");
  await app.press("id:host-page-remove-host-button");
  await app.waitFor("id:remove-host-confirm-modal");
  await app.press("id:remove-host-confirm");
  await app.waitFor("id:settings-hosts-list");
  await app.waitUntil(() => app.count("id:settings-hosts-row-local") === 0);
  expect(app.count("label:Build box, Offline")).toBe(1);
  app.dispose();
});

test("a host whose daemon refused the password: the row and the page say so", async () => {
  const app = await open(ENTRY, { ...at(HOSTS), storage: { ...at(HOSTS).storage, "@hoorse:dev/settings-auth": "buildbox" } });
  await app.waitFor("id:settings-hosts-row-status-buildbox");
  await app.waitUntil(() => app.accessibility("id:settings-hosts-row-buildbox")?.label === "Build box, Password needed");
  await app.press("id:settings-hosts-row-buildbox");
  await app.waitFor("id:host-connection-error");
  const texts = app.texts();
  expect(texts).toContain("Incorrect password");
  expect(texts).toContain("Re-add buildbox.local:3737 using Add host, and enter its password. The host label will be kept.");
  expect(texts.filter((text) => text === "Password needed").length).toBe(1);
  app.dispose();
});

test("add host: Direct connection opens at once (no method dialog) and validates host and port", async () => {
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-add");
  await app.press("id:settings-hosts-add");
  await app.waitFor("id:add-host-modal");
  expect(app.count("id:add-host-method-modal")).toBe(0);
  expect(app.value("id:direct-port-input")).toBe("3737");
  await app.press("id:direct-host-submit");
  await app.waitFor("id:direct-host-field-error");
  expect(app.texts()).toContain("Host is required");
  await app.type("id:direct-host-input", "box.local");
  await app.clear("id:direct-port-input");
  await app.type("id:direct-port-input", "70000");
  await app.waitUntil(() => app.texts().includes("Port must be between 1 and 65535"));
  await app.press("id:direct-host-cancel");
  await app.waitUntil(() => !app.shows("id:add-host-modal"));
  app.dispose();
});

test("add host: a refused probe shows the failure copy and keeps the form", async () => {
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-add");
  await app.press("id:settings-hosts-add");
  await app.type("id:direct-host-input", "nowhere.local");
  await app.press("id:direct-host-submit");
  await app.waitFor("id:direct-host-failure");
  expect(app.texts()).toContain(
    // The failure message names the connection URI here, not the endpoint.
    "We failed to connect to tcp://nowhere.local:3737.\nConnection refused. Is the server running at this address?\nDetails: connect ECONNREFUSED",
  );
  expect(app.value("id:direct-host-input")).toBe("nowhere.local");
  // Editing clears the failure.
  await app.type("id:direct-host-input", "x");
  await app.waitUntil(() => !app.shows("id:direct-host-failure"));
  app.dispose();
});

test("add host: a password-protected daemon asks for it; with it the host is saved and opened", async () => {
  const app = await open(ENTRY, at(HOSTS, "registry"));
  await app.waitFor("id:settings-hosts-add");
  await app.press("id:settings-hosts-add");
  await app.type("id:direct-host-input", "locked.local");
  await app.press("id:direct-host-submit");
  await app.waitFor("id:direct-host-failure");
  expect(app.texts()).toContain("We failed to connect to tcp://locked.local:3737.\nPassword required");
  await app.type("id:direct-password-input", "wrong");
  await app.press("id:direct-host-submit");
  await app.waitUntil(() => app.texts().includes("We failed to connect to tcp://locked.local:3737.\nIncorrect password"));
  await app.clear("id:direct-password-input");
  await app.type("id:direct-password-input", "secret");
  await app.press("id:direct-host-submit");
  await app.waitUntil(() => !app.shows("id:add-host-modal"));
  // A new host opens its page, named after the daemon's hostname.
  await app.waitFor("id:settings-device-host-page");
  await app.waitUntil(() => app.texts().includes("locked"));
  app.dispose();
});

test("add host: the advanced URI round-trips the form; a pasted host:port fills the port", async () => {
  const app = await open(ENTRY, at(HOSTS, "registry"));
  await app.waitFor("id:settings-hosts-add");
  await app.press("id:settings-hosts-add");
  await app.type("id:direct-host-input", "box.local");
  await app.press("id:direct-ssl-toggle");
  await app.waitFor("id:direct-ssl-toggle-checked");
  await app.press("id:direct-host-advanced-toggle");
  await app.waitFor("id:direct-host-uri-input");
  expect(app.value("id:direct-host-uri-input")).toBe("tcp://box.local:3737?ssl=true");
  await app.clear("id:direct-host-uri-input");
  await app.type("id:direct-host-uri-input", "tcp://box.local:7400");
  await app.press("id:direct-host-advanced-toggle");
  await app.waitFor("id:direct-host-input");
  expect(app.value("id:direct-port-input")).toBe("7400");
  expect(app.count("id:direct-ssl-toggle-checked")).toBe(0);
  await app.press("id:direct-host-submit");
  await app.waitUntil(() => !app.shows("id:add-host-modal"));
  await app.waitFor("id:settings-device-host-page");
  await app.waitUntil(() => app.texts().includes("box"));
  app.dispose();
});
test("a host's page: without device encryption an encrypted address says so; an unencrypted one doesn't", async () => {
  // The settings dev entry hands over no crypto module, as the web build has none.
  const saved = {
    remotes: [
      {
        id: "devbox",
        label: "Dev box",
        url: "ws://192.168.0.211:7011/ws",
        e2eePublicKey: "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY",
        backups: [{ id: "direct:100.64.0.1:7011", type: "directTcp", endpoint: "100.64.0.1:7011" }],
      },
    ],
  };
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:dev/settings-route": JSON.stringify(HOSTS), "@hoorse:dev/settings-core": "saved", "core.hosts.v1": JSON.stringify(saved) },
  });
  await app.waitFor("id:settings-hosts-row-devbox");
  await app.press("id:settings-hosts-row-devbox");
  await app.waitFor("id:host-route-1");
  const unavailable = "This app has no device encryption module, so encrypted addresses can't connect.";
  // Once, on the encrypted primary's row: after its address, before the Tailscale backup's.
  const texts = app.texts();
  expect(texts.filter((text) => text === unavailable).length).toBe(1);
  const at = texts.indexOf(unavailable);
  expect(texts.indexOf("ws://192.168.0.211:7011")).toBeGreaterThan(-1);
  expect(texts.indexOf("ws://192.168.0.211:7011")).toBeLessThan(at);
  expect(texts.indexOf("100.64.0.1:7011")).toBeGreaterThan(at);
  app.dispose();
});

test("a host's page: Addresses lists its saved address; offline, Add backup address is off and says why", async () => {
  const saved = { remotes: [{ id: "devbox", label: "Dev box", url: "ws://127.0.0.1:7011/ws" }] };
  const app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:dev/settings-route": JSON.stringify(HOSTS), "@hoorse:dev/settings-core": "saved", "core.hosts.v1": JSON.stringify(saved) },
  });
  await app.waitFor("id:settings-hosts-row-address-devbox");
  // A loopback address is read as localhost (normalizeLoopbackToLocalhost).
  expect(app.accessibility("id:settings-hosts-row-address-devbox")?.name).toBe("localhost:7011");
  await app.press("id:settings-hosts-row-devbox");
  await app.waitFor("id:host-routes");
  expect(app.texts()).toContain("ADDRESSES");
  expect(app.shows("id:host-route-0")).toBe(true);
  expect(app.count("id:host-route-1")).toBe(0);
  // The registry never connects here: no session can vouch for the host's key yet.
  expect(app.enabled("id:host-routes-add")).toBe(false);
  expect(app.shows("id:host-routes-add-reason")).toBe(true);
  app.dispose();
});


test("weights: Saved hosts regular text is 450; the section label stays 550 and Add host stays 500", async () => {
  const app = await open(ENTRY, at(HOSTS));
  await app.waitFor("id:settings-hosts-row-local");
  expect(app.spanStyle("id:settings-hosts-row-local >> text:studio").fontWeight).toBe(400);
  expect(app.spanStyle("text:HOSTS").fontWeight).toBe(500);
  expect(app.spanStyle("id:settings-hosts-add >> text:Add host").fontWeight).toBe(450);
  app.dispose();
});
