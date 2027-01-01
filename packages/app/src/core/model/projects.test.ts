// Project colour rules: the Default colour keys on the project name alone; a stored project.icon.color is a
// host palette name (OpenCode's own avatar keys map onto it), optionally stamped `<name>@<ms>`; picks resolve by
// their stamps (an unstamped row does not compete), ties by host order.
import { describe, expect, test } from "nsh/test";
import { testProject } from "../fixtures/test-helpers";
import {
  projectColorName,
  projectIconDataUri,
  projectIconDataUriFor,
  projectIdentityKey,
  resolveHostProjectPresentations,
  resolveProjectPresentations,
} from "./projects";

const rendair = (...hosts: Parameters<typeof resolveProjectPresentations>[0]) => resolveProjectPresentations(hosts).get("rendair")?.color;

describe("project colour", () => {
  test("the Default colour keys on the project name alone", () => {
    expect(projectIdentityKey("Rendair")).toBe(projectIdentityKey("  rendair "));
    expect(projectIdentityKey("Rendair")).not.toBe(projectIdentityKey("Aurora"));
  });

  test("a stored colour is a host palette name; OpenCode's own avatar colours map onto the palette", () => {
    for (const color of ["violet", "sky", "emerald", "orange", "pink", "indigo", "teal", "red", "amber", "blue"])
      expect(projectColorName(color)).toBe(color as never);
    // OpenCode's AVATAR_COLOR_KEYS: pink, mint, orange, purple, cyan, lime.
    // OpenCode names these itself, and so does the palette now.
    expect(projectColorName("pink")).toBe("pink");
    expect(projectColorName("orange")).toBe("orange");
    expect(projectColorName("mint")).toBe("mint");
    expect(projectColorName("cyan")).toBe("cyan");
    expect(projectColorName("lime")).toBe("lime");
    // OpenCode's purple is the palette's violet.
    expect(projectColorName("purple")).toBe("violet");
    // Anything else is Default: an old hex value, an empty string, null.
    expect(projectColorName("#7c5cff")).toBeUndefined();
    expect(projectColorName("")).toBeUndefined();
    expect(projectColorName(undefined)).toBeUndefined();
    // Pick stamps: the suffix is stripped; default and image stamps are not colours.
    expect(projectColorName("violet@100")).toBe("violet");
    expect(projectColorName("purple@100")).toBe("violet");
    expect(projectColorName("default@200")).toBeUndefined();
    expect(projectColorName("image@300")).toBeUndefined();
    expect(projectColorName("bogus@400")).toBeUndefined();
  });

  test("hosts' colours resolve per project name: the newest stamp wins, ties by host order", () => {
    const older = { ...testProject("a", "/a/rendair", "Rendair", 100), icon: { color: "red@100" } };
    const newer = { ...testProject("b", "/b/rendair", "rendair", 200), icon: { color: "teal@200" } };
    expect(rendair([older], [newer])).toBe("teal");
    expect(rendair([newer], [older])).toBe("teal");
    // A tie goes to the earlier host in the app's host order.
    const first = { ...older, icon: { color: "sky@100" } };
    const second = { ...older, icon: { color: "pink@100" } };
    expect(rendair([first], [second])).toBe("sky");
    expect(rendair([first], [second], [{ ...older, icon: { color: "purple@300" }, time: { created: 1, updated: 300, active: 300 } }])).toBe("violet");
    // No colour stored on any host: Default, absent from the map.
    expect(resolveProjectPresentations([[testProject("a", "/a/rendair", "Rendair")]]).size).toBe(0);
  });

  test("a violet pick at t=100 beats a blank same-named row at t=200 (and a new host created later)", () => {
    const picked = { ...testProject("a", "/a/rendair", "Rendair", 50), icon: { color: "violet@100" } };
    const blank = testProject("b", "/b/rendair", "Rendair", 200);
    expect(rendair([picked], [blank])).toBe("violet");
    expect(rendair([blank], [picked])).toBe("violet");
    const newHost = testProject("c", "/c/rendair", "Rendair", 500);
    expect(rendair([blank], [newHost], [picked])).toBe("violet");
    // Blank rows never compete: with no explicit presentation on any host the map stays empty (Default).
    expect(resolveProjectPresentations([[blank], [newHost]]).size).toBe(0);
  });

  test("teal on A at t=300 beats B's stale red@100 whose row was edited later (time.updated 400)", () => {
    const teal = { ...testProject("a", "/a/rendair", "Rendair", 300), icon: { color: "teal@300" } };
    const staleRedEdited = { ...testProject("b", "/b/rendair", "Rendair", 400), icon: { color: "red@100" } };
    expect(rendair([teal], [staleRedEdited])).toBe("teal");
    expect(rendair([staleRedEdited], [teal])).toBe("teal");
  });

  test("a Default tombstone beats an older pick, and an older tombstone loses to a newer pick", () => {
    const older = { ...testProject("a", "/a/rendair", "Rendair", 200), icon: { color: "violet@200" } };
    const tombstone = { ...testProject("b", "/b/rendair", "Rendair", 250), icon: { color: "default@300" } };
    expect(rendair([older], [tombstone])).toBeUndefined();
    expect(rendair([tombstone], [older])).toBeUndefined();
    const cleared = resolveProjectPresentations([[older], [tombstone]]).get("rendair")!;
    expect(cleared.color).toBeUndefined();
    expect(cleared.image).toBeNull();
    expect(projectIconDataUriFor(older, cleared)).toBeNull();
    expect(projectIconDataUri({ icon: { color: "default@300", url: "https://example.com/icon.png" } })).toBe("https://example.com/icon.png");
    const newer = { ...testProject("c", "/c/rendair", "Rendair", 100), icon: { color: "sky@400" } };
    expect(rendair([tombstone], [newer])).toBe("sky");
  });

  test("an unstamped colour or image does not compete", () => {
    const legacy = { ...testProject("a", "/a/rendair", "Rendair", 400), icon: { color: "red" } };
    const legacyImage = { ...testProject("b", "/b/rendair", "Rendair", 400), icon: { override: "data:image/png;base64,AAAA" } };
    const stamped = { ...testProject("c", "/c/rendair", "Rendair", 50), icon: { color: "teal@200" } };
    expect(rendair([legacy], [stamped])).toBe("teal");
    expect(rendair([stamped], [legacy])).toBe("teal");
    expect(resolveProjectPresentations([[legacy], [legacyImage]]).size).toBe(0);
  });

  test("a stamp more than a day ahead of its row's update time is ignored", () => {
    const future = { ...testProject("a", "/a/rendair", "Rendair", 100), icon: { color: `violet@${100 + 365 * 86_400_000}` } };
    const normal = { ...testProject("b", "/b/rendair", "Rendair", 200), icon: { color: "teal@200" } };
    expect(rendair([future], [normal])).toBe("teal");
    expect(rendair([normal], [future])).toBe("teal");
  });

  test("the whole presentation (colour and image) resolves together by stamp", () => {
    const image = "data:image/png;base64,AAAA";
    const drawn = { ...testProject("a", "/a/rendair", "Rendair", 100), icon: { color: "image@200", override: image } };
    const olderColor = { ...testProject("b", "/b/rendair", "Rendair", 300), icon: { color: "violet@100" } };
    const forOlder = resolveProjectPresentations([[olderColor], [drawn]]).get("rendair")!;
    expect(forOlder.image).toBe(image);
    expect(forOlder.color).toBeUndefined();
    expect(projectIconDataUriFor(olderColor, forOlder)).toBe(image);

    const recoloured = { ...testProject("c", "/c/rendair", "Rendair", 100), icon: { color: "teal@300" } };
    const forRecoloured = resolveProjectPresentations([[drawn], [recoloured]]).get("rendair")!;
    expect(forRecoloured.color).toBe("teal");
    expect(forRecoloured.image).toBeNull();
    expect(projectIconDataUriFor(drawn, forRecoloured)).toBeNull();

    const cleared = { ...testProject("d", "/d/rendair", "Rendair", 100), icon: { color: "default@400" } };
    const forCleared = resolveProjectPresentations([[drawn], [cleared]]).get("rendair")!;
    expect(forCleared.color).toBeUndefined();
    expect(forCleared.image).toBeNull();
    expect(projectIconDataUriFor(drawn, forCleared)).toBeNull();
  });

  test("resolveHostProjectPresentations reads each host's projects and leaves its control folder out", () => {
    const presentations = resolveHostProjectPresentations([
      {
        controlFolder: () => "/state/control",
        projects: () => [
          { ...testProject("control", "/state/control", "Rendair", 999), icon: { color: "red@999" } },
          { ...testProject("a", "/a/aurora", "Aurora", 100), icon: { color: "violet@100" } },
        ],
      },
      {
        controlFolder: () => null,
        projects: () => [{ ...testProject("b", "/b/aurora", "Aurora", 50), icon: { color: "sky@50" } }],
      },
    ]);
    expect(presentations.get("aurora")?.color).toBe("violet");
    expect(presentations.has("rendair")).toBe(false);
  });
});
