// A model picker over a synthetic catalog: 300 models of one provider
// (30 under Storage "@hoorse:dev/picker-list-mode" = "small"), sized exactly as WideModelControl
// sizes it (modelPickerSize), within the window as WideModelControl's room above its chip caps it.
import { computed, mount, signal, Storage, Text, View, windowSize } from "nsh";
import type { CatalogModel, Provider } from "../../../core";
import { fixtureAgent, fixtureModel, fixtureProvider } from "../../../core/fixtures";
import { buildPickerInput, MODEL_PICKER_RAIL_WIDTH, ModelPickerBody, modelPickerSize } from "../ui/model-picker";

const model = (providerID: string, id: string, name: string): CatalogModel => fixtureModel({ id, providerID, name });

const mode = signal("large");
void Storage.getItem("@hoorse:dev/picker-list-mode").then((value) => {
  if (value) mode.set(value);
});

function catalog(count: number): { providers: Provider[]; models: CatalogModel[] } {
  return {
    providers: [fixtureProvider({ id: "big", name: "Big" })],
    models: Array.from({ length: count }, (_, i) => model("big", `m${String(i + 1).padStart(3, "0")}`, `Model ${String(i + 1).padStart(3, "0")}`)),
  };
}

function Demo() {
  const chosen = signal("");
  const input = computed(() =>
    buildPickerInput({
      ...catalog(mode() === "small" ? 30 : 300),
      // One configured Agent, so a search lists it under an "Agents" heading.
      agents: [fixtureAgent({ id: "agent-1", name: "Model Agent 001" })],
      selected: null,
      defaultModel: null,
    }),
  );
  const rail = signal(MODEL_PICKER_RAIL_WIDTH);
  // The window less this view's padding and the line under the picker.
  const size = () => modelPickerSize(input(), windowSize().height - 96, rail());
  return (
    <View class="flex-1 bg-surface0 p-6">
      <View style={{ width: size().width, height: size().height }}>
        <ModelPickerBody
          input={input()}
          loading={false}
          error={null}
          onSelectModel={(m) => chosen.set(`${m.providerID}/${m.id}`)}
          onSelectAgent={() => {}}
          onRailWidth={(width) => {
            if (width !== rail()) rail.set(width);
          }}
        />
      </View>
      <Text class="text-foreground" testID="picker-list-chosen">{`chosen ${chosen()}`}</Text>
    </View>
  );
}

mount(() => <Demo />);
