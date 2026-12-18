// The spec's Diagram component. A Mermaid flowchart or graph is drawn: each step a view with its own text, the links one
// tinted SVG behind them. Any other kind of Mermaid diagram, and a flowchart flowchart.ts can't read, shows its source, and a
// drawn one keeps the source one press away.
import { Clipboard, computed, Image, Scroll, signal, View, type JSX } from "nsh";
import { Button, Icon, Pressable, toast, touchFloorSlop, UiText } from "../../ui";
import { diamondSvg, edgesSvg, layoutFlowchart, parseFlowchart, type PlacedNode } from "./flowchart";

function StepNode(props: { placed: PlacedNode }): JSX.Element {
  const { x, y, width, height, node, text } = props.placed;
  const frame = { left: x, top: y, width, height };
  const label = (
    <UiText size="sm" class="text-center">
      {text}
    </UiText>
  );
  if (node.shape === "diamond")
    return (
      <View class="absolute items-center justify-center px-5" style={frame} testID={"genui-flow-node-" + node.id}>
        <Image src={diamondSvg(width, height)} class="absolute tint-foreground-muted" style={{ left: 0, top: 0, width, height }} />
        {label}
      </View>
    );
  return (
    <View
      class={"absolute items-center justify-center border border-border bg-surface1 px-2 " + (node.shape === "round" ? "rounded-(--radius-container)" : "rounded-(--radius-control)")}
      style={frame}
      testID={"genui-flow-node-" + node.id}
    >
      {label}
    </View>
  );
}

export function DiagramCard(props: { id: string; title: string; code: string }): JSX.Element {
  const showSource = signal(false);
  const layout = computed(() => {
    const chart = parseFlowchart(props.code);
    return chart ? layoutFlowchart(chart) : undefined;
  });
  const drawn = () => layout() !== undefined && !showSource();
  return (
    <View class="gap-2 rounded-(--radius-container) border border-border bg-surface-well p-3" testID="genui-diagram">
      <View class="flex-row items-center justify-between gap-2">
        <UiText size="sm" weight="medium" color="foreground-muted" class="min-w-0 flex-1">
          {props.title !== "" ? props.title : drawn() ? "Diagram" : "Diagram (Mermaid)"}
        </UiText>
        <If when={layout() !== undefined}>
          <Button
            size="sm"
            variant="ghost"
            hitSlop={touchFloorSlop(32)}
            testID={"genui-diagram-toggle-" + props.id}
            onPress={() => showSource.set(!showSource())}
          >
            {showSource() ? "Diagram" : "Source"}
          </Button>
        </If>
        <Pressable
          class="min-h-11 min-w-11 items-center justify-center rounded-(--radius-control) hover:bg-surface2"
          accessibilityLabel="Copy diagram source"
          onPress={() => {
            void Clipboard.writeText(props.code).then(() => toast.copied("Diagram"));
          }}
        >
          <Icon name="copy" size={16} color="foreground-muted" />
        </Pressable>
      </View>
      <If
        when={drawn() ? layout() : undefined}
        else={
          <UiText size="code" mono selectable>
            {props.code}
          </UiText>
        }
      >
        {(flow) => (
          <Scroll horizontal class="w-full" testID="genui-flow-scroll">
            <View
              style={{ width: flow().width, height: flow().height }}
              accessibilityLabel={"Flowchart with " + flow().nodes.length + " steps"}
              testID="genui-flow"
            >
              <Image src={edgesSvg(flow())} class="absolute tint-foreground-muted" style={{ left: 0, top: 0, width: flow().width, height: flow().height }} />
              <Each of={flow().nodes} key={(placed) => placed.node.id}>
                {(placed) => <StepNode placed={placed()} />}
              </Each>
              <Each of={flow().edges.filter((edge) => edge.label !== undefined)} key={(edge) => edge.edge.from + ">" + edge.edge.to + ":" + edge.label!.text}>
                {(edge) => (
                  <View
                    class="absolute items-center justify-center bg-surface-well"
                    style={{ left: edge().label!.x, top: edge().label!.y, width: edge().label!.width, height: edge().label!.height }}
                    testID={"genui-flow-label-" + edge().edge.from + "-" + edge().edge.to}
                  >
                    <UiText size="sm" color="foreground-muted">
                      {edge().label!.text}
                    </UiText>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        )}
      </If>
    </View>
  );
}
