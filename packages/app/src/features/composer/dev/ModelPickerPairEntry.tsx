// Two model pickers mounted at once over catalogs with different longest provider names:
// each popover keeps its own rail width (modelPickerSize), so a short-named picker beside a
// long-named one stays 192 + 368 and the long-named one stays its own rail + 368.
import { computed, mount, signal, View } from "nsh";
import type { CatalogModel, Provider } from "../../../core";
import { fixtureModel, fixtureProvider } from "../../../core/fixtures";
import { buildPickerInput, MODEL_PICKER_RAIL_WIDTH, ModelPickerBody, modelPickerSize } from "../ui/model-picker";

interface PairCatalog {
  providers: Provider[];
  models: CatalogModel[];
}

const model = (providerID: string, id: string, name: string): CatalogModel => fixtureModel({ id, providerID, name });

const SHORT: PairCatalog = {
  providers: [
    fixtureProvider({ id: "anthropic", name: "Anthropic" }),
    fixtureProvider({ id: "openai", name: "OpenAI" }),
  ],
  models: [
    model("anthropic", "claude-opus-5-5", "Claude Opus 5.5"),
    model("anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5"),
    model("openai", "gpt-next", "GPT Next"),
  ],
};

const WIDE: PairCatalog = {
  providers: [
    fixtureProvider({ id: "example-gateway", name: "Example LLM Gateway" }),
    fixtureProvider({ id: "opencode-api", name: "OpenCode API" }),
  ],
  models: [
    model("example-gateway", "deepseek-v4.1-flash", "DeepSeek V4.1 Flash"),
    model("opencode-api", "big-pickle", "Big Pickle"),
  ],
};

function Picker(props: { testID: string; catalog: PairCatalog }) {
  const rail = signal(MODEL_PICKER_RAIL_WIDTH);
  const input = computed(() =>
    buildPickerInput({
      agents: [],
      models: props.catalog.models,
      providers: props.catalog.providers,
      selected: null,
      defaultModel: null,
    }),
  );
  const size = () => modelPickerSize(input(), undefined, rail());
  return (
    <View testID={props.testID}>
      <View style={{ width: size().width, height: size().height }}>
        <ModelPickerBody
          input={input()}
          loading={false}
          error={null}
          onSelectModel={() => {}}
          onSelectAgent={() => {}}
          onRailWidth={(width) => {
            if (width !== rail()) rail.set(width);
          }}
        />
      </View>
    </View>
  );
}

function Demo() {
  return (
    <View class="flex-1 flex-row gap-4 bg-surface0 p-6">
      <Picker testID="picker-short" catalog={SHORT} />
      <Picker testID="picker-wide" catalog={WIDE} />
    </View>
  );
}

mount(() => <Demo />);
