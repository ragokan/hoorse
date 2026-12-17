// Merged from several former test files; each keeps its tests under its own describe.
// Run: nsh test src/features/composer/logic/logic.test.ts
import { describe, expect, test } from "nsh/test";
import { pendingSelectionSettled, shownSelection, modelProviderBrand } from "./agent-controls";
import { ICON_ASSETS } from "../../../ui/icons/registry";

describe("agent-controls.test", () => {
  const session = { agent: "build", model: { providerID: "p", id: "alpha", variant: "high" } };

  describe("shownSelection", () => {
    test("shows the session's selection when nothing is in flight", () => {
      expect(shownSelection(session, undefined)).toEqual(session);
    });

    test("keeps a pick whose switch is still in flight over an external switch", () => {
      const external = { agent: "reviewer", model: { providerID: "q", id: "beta" } };
      const pending = { model: { providerID: "p", id: "gamma" } };
      expect(shownSelection(external, pending)).toEqual({ ...external, model: pending.model });
    });

    test("keeps only the picked part in flight and follows the session for the rest", () => {
      const external = { agent: "reviewer", model: { providerID: "q", id: "beta" } };
      expect(shownSelection(external, { agent: "planner" })).toEqual({ ...external, agent: "planner" });
    });
  });

  describe("pendingSelectionSettled", () => {
    test("is settled with nothing in flight", () => {
      expect(pendingSelectionSettled(session, undefined)).toBe(true);
    });

    test("is settled once the session shows the pick", () => {
      expect(pendingSelectionSettled(session, { model: { providerID: "p", id: "alpha", variant: "high" } })).toBe(true);
      expect(pendingSelectionSettled(session, { agent: "build" })).toBe(true);
    });

    test("holds while an external switch has moved the session away from the pick", () => {
      expect(pendingSelectionSettled(session, { model: { providerID: "p", id: "gamma" } })).toBe(false);
      expect(pendingSelectionSettled(session, { agent: "planner" })).toBe(false);
      expect(pendingSelectionSettled(session, { agent: "build", model: { providerID: "p", id: "gamma" } })).toBe(false);
      expect(pendingSelectionSettled(session, { model: { providerID: "p", id: "alpha" } })).toBe(false);
    });
  });
});

describe("model-provider-brand.test", () => {
  test("maps the provider IDs to their marks", () => {
    for (const [providerID, brand] of [
      ["claude-agent", "claude"],
      ["anthropic", "claude"],
      ["openai", "openai"],
      ["google", "gemini"],
      ["opencode", "opencode"],
      ["opencode-go", "opencode"],
      ["opendesign", "opendesign"],
      ["aigateway", "gateway"],
      ["gomodel", "gateway"],
      ["bifrost", "gateway"],
    ] as const) {
      expect(`${providerID}: ${modelProviderBrand(providerID)}`).toBe(`${providerID}: ${brand}`);
    }
  });

  test("keeps the OpenCode mark for every other provider, matching the provider ID, not the model or a lookalike", () => {
    for (const providerID of ["openrouter", "github-copilot", "example-provider", "", undefined, "openrouter/claude-opus-5-5", "Claude-Agent", "openai-compatible", "openrouter/gemini-4-neon", "azure/gpt-6.2-sol", "Azure", "azure_openai", "azure", "architect", "architect/deepseek-v4.1-flash-1214", "azure-image", "azure-mai", "azure-westus3", "azure-openai", "azure-cognitive-services", "OpenDesign", "open-design", "Architect", "architect-inference", "Architect Inference", "inference.ai.exchange", "Bifrost", "bifrost-gateway", "maximhq/bifrost", "gomodel-proxy", "GoModel", "ai-gateway", "aigateway-proxy", "AIGateway", "aigateway/deepseek-v4.1-flash"]) {
      expect(`${providerID}: ${modelProviderBrand(providerID)}`).toBe(`${providerID}: opencode`);
    }
  });

  test("every brand is an icon", () => {
    for (const brand of ["claude", "gateway", "gemini", "openai", "opencode", "opendesign"] as const) expect(brand in ICON_ASSETS).toBe(true);
  });

  test("OpenDesign's mark is its own asset, not the OpenCode fallback", () => {
    expect(ICON_ASSETS.opendesign).not.toBe(ICON_ASSETS.opencode);
  });

  test("the aigateway, gomodel and bifrost providers resolve to the gateway mark, not the OpenCode fallback", () => {
    expect(ICON_ASSETS[modelProviderBrand("aigateway")]).toBe(ICON_ASSETS.gateway);
    expect(ICON_ASSETS[modelProviderBrand("gomodel")]).toBe(ICON_ASSETS.gateway);
    expect(ICON_ASSETS[modelProviderBrand("bifrost")]).toBe(ICON_ASSETS.gateway);
    expect(ICON_ASSETS.gateway).not.toBe(ICON_ASSETS.opencode);
  });

  test("a provider named AI Gateway resolves to the gateway mark whatever its ID, and the name never overrides a known ID", () => {
    expect(modelProviderBrand("some-proxy", "AI Gateway")).toBe("gateway");
    expect(modelProviderBrand(undefined, "AI Gateway")).toBe("gateway");
    expect(modelProviderBrand("openai", "AI Gateway")).toBe("openai");
    for (const name of ["ai gateway", "AI Gateway 2", "Gateway", "Bifrost LLM Gateway", "", undefined]) expect(modelProviderBrand("some-proxy", name)).toBe("opencode");
  });
});
