import { expect, test } from "nsh/test";
import { ALL_HOSTS, hostFilterLabel, hostStatusDotColor, hostStatusDotRing, hostStatusLabel, orderHostsLocalFirst } from "./host-filter";

const host = (id: string, local = false) => ({ id, name: id.toUpperCase(), isLocal: () => local, link: { status: () => "online" } });
const name = (entry: { name: string }) => entry.name;

test("hostFilterLabel: getHostPickerLabel's All hosts / the host / Host", () => {
  const hosts = [host("a"), host("b")];
  expect(hostFilterLabel(hosts, name, ALL_HOSTS, true)).toBe("All hosts");
  expect(hostFilterLabel(hosts, name, "b", true)).toBe("B");
  expect(hostFilterLabel(hosts, name, "gone", true)).toBe("All hosts");
  expect(hostFilterLabel(hosts, name, "gone", false)).toBe("Host");
  expect(hostFilterLabel(hosts, name, ALL_HOSTS, false)).toBe("Host");
});

test("orderHostsLocalFirst: the local host moves to the front, the rest keep their order", () => {
  expect(orderHostsLocalFirst([host("a"), host("b"), host("c", true)]).map((entry) => entry.id)).toEqual(["c", "a", "b"]);
  const plain = [host("a"), host("b")];
  expect(orderHostsLocalFirst(plain)).toBe(plain);
  expect(orderHostsLocalFirst([{ id: "x", link: { status: () => "idle" } }]).map((entry) => entry.id)).toEqual(["x"]);
});

test("HostStatusDot: online green, error red, else muted; connecting a neutral ring; named by its status", () => {
  const statuses = ["online", "connecting", "error", "offline", "idle"];
  expect(statuses.map(hostStatusDotColor)).toEqual([
    "status-success",
    "foreground-muted",
    "status-danger",
    "foreground-muted",
    "foreground-muted",
  ]);
  expect(statuses.map(hostStatusDotRing)).toEqual([false, true, false, false, false]);
  expect(hostStatusLabel("connecting")).toBe("Connecting");
});
