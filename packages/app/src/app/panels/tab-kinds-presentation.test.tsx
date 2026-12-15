// The tab kinds' presentation the side panel row reads: unread and status follow the kind (reactive).
//   nsh test src/app/panels/tab-kinds-presentation.test.tsx
import { signal, Text } from "nsh";
import { expect, test } from "nsh/test";
import { registerPanelTabKind, tabStatus, tabTitle, tabUnread } from "./tab-kinds";

test("unread and status come from the kind (workspace-tab-presentation.tsx unread / statusBucket); none without them", () => {
  const unread = signal(true);
  const off = registerPanelTabKind<{ kind: "probe"; id: string }>({
    kind: "probe",
    title: (target) => `Probe ${target.id}`,
    unread: () => unread(),
    status: (target) => (target.id === "busy" ? "running" : null),
    render: () => <Text>probe</Text>,
  });
  expect(tabTitle({ kind: "probe", id: "a" })).toBe("Probe a");
  expect(tabUnread({ kind: "probe", id: "a" })).toBe(true);
  unread.set(false);
  expect(tabUnread({ kind: "probe", id: "a" })).toBe(false);
  expect(tabStatus({ kind: "probe", id: "busy" })).toBe("running");
  expect(tabStatus({ kind: "probe", id: "a" })).toBe(null);
  // Files and unknown kinds: neither.
  expect(tabUnread({ kind: "files" })).toBe(false);
  expect(tabStatus({ kind: "nothing" })).toBe(null);
  off();
});
