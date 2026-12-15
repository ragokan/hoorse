// Project colour rules: the Default colour keys on the project name alone; a stored project.icon.color is a
// host palette name (OpenCode's own avatar keys map onto it), optionally stamped `<name>@<ms>`; picks resolve by
// their stamps (legacy unstamped rows by time.updated), ties by host order.
import { describe, expect, test } from "nsh/test";
import { testProject } from "../fixtures/test-helpers";
import {
  projectColorName,
  projectIconDataUri,
  projectIconDataUriFor,
  projectIdentityKey,
  resolveHostProjectColors,
  resolveProjectColors,
  resolveProjectPresentations,
} from "./projects";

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

  test("hosts' colours resolve per project name: most recently updated wins, ties by host order", () => {
    const older = { ...testProject("a", "/a/rendair", "Rendair", 100), icon: { color: "red" } };
    const newer = { ...testProject("b", "/b/rendair", "rendair", 200), icon: { color: "teal" } };
    expect(resolveProjectColors([[older], [newer]]).get("rendair")).toBe("teal");
    expect(resolveProjectColors([[newer], [older]]).get("rendair")).toBe("teal");
    // A tie goes to the earlier host in the app's host order.
    const first = { ...older, icon: { color: "sky" } };
    const second = { ...older, icon: { color: "pink" } };
    expect(resolveProjectColors([[first], [second]]).get("rendair")).toBe("sky");
    expect(resolveProjectColors([[first], [second], [{ ...older, icon: { color: "purple" }, time: { created: 1, updated: 300, active: 300 } }]]).get("rendair")).toBe("violet");
    // No colour stored on any host: Default, absent from the map.
    expect(resolveProjectColors([[testProject("a", "/a/rendair", "Rendair")]]).size).toBe(0);
  });

  test("a violet pick at t=100 beats a blank same-named row at t=200 (and a new host created later)", () => {
    const picked = { ...testProject("a", "/a/rendair", "Rendair", 50), icon: { color: "violet@100" } };
    const blank = testProject("b", "/b/rendair", "Rendair", 200);
    expect(resolveProjectColors([[picked], [blank]]).get("rendair")).toBe("violet");
    expect(resolveProjectColors([[blank], [picked]]).get("rendair")).toBe("violet");
    const newHost = testProject("c", "/c/rendair", "Rendair", 500);
    expect(resolveProjectColors([[blank], [newHost], [picked]]).get("rendair")).toBe("violet");
    // Blank rows never compete: with no explicit presentation on any host the map stays empty (Default).
    expect(resolveProjectPresentations([[blank], [newHost]]).size).toBe(0);
  });

  test("teal on A at t=300 beats B's stale red@100 whose row was edited later (time.updated 400)", () => {
    const teal = { ...testProject("a", "/a/rendair", "Rendair", 300), icon: { color: "teal@300" } };
    const staleRedEdited = { ...testProject("b", "/b/rendair", "Rendair", 400), icon: { color: "red@100" } };
    expect(resolveProjectColors([[teal], [staleRedEdited]]).get("rendair")).toBe("teal");
    expect(resolveProjectColors([[staleRedEdited], [teal]]).get("rendair")).toBe("teal");
  });

  test("a Default tombstone beats an older pick, and an older tombstone loses to a newer pick", () => {
    const older = { ...testProject("a", "/a/rendair", "Rendair", 200), icon: { color: "violet@200" } };
    const tombstone = { ...testProject("b", "/b/rendair", "Rendair", 250), icon: { color: "default@300" } };
    expect(resolveProjectColors([[older], [tombstone]]).has("rendair")).toBe(false);
    expect(resolveProjectColors([[tombstone], [older]]).has("rendair")).toBe(false);
    const cleared = resolveProjectPresentations([[older], [tombstone]]).get("rendair")!;
    expect(cleared.color).toBeUndefined();
    expect(cleared.image).toBeNull();
    expect(projectIconDataUriFor(older, cleared)).toBeNull();
    expect(projectIconDataUri({ icon: { color: "default@300", url: "https://example.com/icon.png" } })).toBe("https://example.com/icon.png");
    const newer = { ...testProject("c", "/c/rendair", "Rendair", 100), icon: { color: "sky@400" } };
    expect(resolveProjectColors([[tombstone], [newer]]).get("rendair")).toBe("sky");
  });

  test("an unstamped legacy colour falls back to time.updated and loses to a stamped row with a later stamp", () => {
    const legacy = { ...testProject("a", "/a/rendair", "Rendair", 100), icon: { color: "red" } };
    const stamped = { ...testProject("b", "/b/rendair", "Rendair", 50), icon: { color: "teal@200" } };
    expect(resolveProjectColors([[legacy], [stamped]]).get("rendair")).toBe("teal");
    expect(resolveProjectColors([[stamped], [legacy]]).get("rendair")).toBe("teal");
    // The fallback is time.updated: a legacy row updated after the stamp still wins.
    const legacyLater = { ...testProject("c", "/c/rendair", "Rendair", 400), icon: { color: "red" } };
    expect(resolveProjectColors([[legacyLater], [stamped]]).get("rendair")).toBe("red");
  });

  test("a stamp more than a day ahead of its row's update time is treated as unstamped", () => {
    const future = { ...testProject("a", "/a/rendair", "Rendair", 100), icon: { color: `violet@${100 + 365 * 86_400_000}` } };
    const normal = { ...testProject("b", "/b/rendair", "Rendair", 200), icon: { color: "teal@200" } };
    expect(resolveProjectColors([[future], [normal]]).get("rendair")).toBe("teal");
    expect(resolveProjectColors([[normal], [future]]).get("rendair")).toBe("teal");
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

  test("resolveHostProjectColors reads each host's projects and leaves its control folder out", () => {
    const colors = resolveHostProjectColors([
      {
        controlFolder: () => "/state/control",
        projects: () => [
          { ...testProject("control", "/state/control", "Rendair", 999), icon: { color: "red" } },
          { ...testProject("a", "/a/aurora", "Aurora", 100), icon: { color: "violet" } },
        ],
      },
      {
        controlFolder: () => null,
        projects: () => [{ ...testProject("b", "/b/aurora", "Aurora", 50), icon: { color: "sky" } }],
      },
    ]);
    expect(colors.get("aurora")).toBe("violet");
    expect(colors.has("rendair")).toBe(false);
  });
});
