// Headless tests of a saved host's Addresses (routes-section.tsx): reordering and removing backup addresses, over the
// settings dev entry with a saved registry (it never connects, so nothing is dialed).
//   nsh test src/features/hosts/dev/routes.test.tsx
import { expect, open, test } from "nsh/test";

const ENTRY = "../../settings/dev/Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800 };
const HOSTS = { kind: "settings", page: "hosts" };

test("a host's page: a backup address moves up, and Remove asks first, then deletes it from the saved host", async () => {
  const backup = (n: number) => ({ id: `direct:100.64.0.${n}:7011`, type: "directTcp", endpoint: `100.64.0.${n}:7011` });
  const saved = {
    remotes: [
      { id: "devbox", label: "Dev box", url: "ws://192.168.0.211:7011/ws", e2eePublicKey: "CzBVep_E6Q4zWH2ix-wRNluApcrvFDleg6jN8hc8YYY", backups: [backup(1), backup(2)] },
    ],
  };
  using app = await open(ENTRY, {
    ...WINDOW,
    storage: { "@hoorse:dev/settings-route": JSON.stringify(HOSTS), "@hoorse:dev/settings-core": "saved", "core.hosts.v1": JSON.stringify(saved) },
  });
  const savedBackups = () => (JSON.parse(app.storage()["core.hosts.v1"] ?? "{}").remotes?.[0]?.backups ?? []).map((route: { endpoint: string }) => route.endpoint);
  const order = () => app.texts().filter((text) => text.startsWith("100.64.0."));
  await app.press("id:settings-hosts-row-devbox");
  await app.waitFor("id:host-route-2");
  expect(order()).toEqual(["100.64.0.1:7011", "100.64.0.2:7011"]);
  // The second backup moves above the first, on screen and in the saved host.
  await app.press("id:host-route-2-actions");
  await app.press("id:host-route-2-move-up");
  await app.waitUntil(() => order()[0] === "100.64.0.2:7011");
  await app.waitUntil(() => savedBackups()[0] === "100.64.0.2:7011");
  // Remove asks first: Cancel keeps the address.
  await app.press("id:host-route-2-actions");
  await app.press("id:host-route-2-remove");
  await app.waitFor("id:confirm-dialog");
  expect(app.accessibility("id:confirm-dialog-message")?.name).toBe("Remove 100.64.0.1:7011 from Dev box? Its access token is removed too.");
  await app.press("id:confirm-dialog-cancel");
  await app.waitFor("id:confirm-dialog", { state: "gone" });
  expect(savedBackups()).toEqual(["100.64.0.2:7011", "100.64.0.1:7011"]);
  // Remove deletes it from the page and the saved host; the other backup stays.
  await app.press("id:host-route-2-actions");
  await app.press("id:host-route-2-remove");
  await app.waitFor("id:confirm-dialog");
  await app.press("id:confirm-dialog-confirm");
  await app.waitUntil(() => app.count("id:host-route-2") === 0);
  await app.waitUntil(() => savedBackups().length === 1);
  expect(savedBackups()).toEqual(["100.64.0.2:7011"]);
  expect(order()).toEqual(["100.64.0.2:7011"]);
});
