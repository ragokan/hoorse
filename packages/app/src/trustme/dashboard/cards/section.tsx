// The Dashboard's Cards: the small live tiles the agents keep (a number, a chart or a note), drawn agent by agent. Edit
// turns on the controls to move, resize or remove each one. A card shows whose it is and when it was last set.
import { cleanup, signal, View, type JSX } from "nsh";
import { errorMessage, type HostStore } from "../../../core";
import { Button, Pressable, touchFloorSlop, UiText } from "../../../ui";
import { Markdown } from "../../../features/timeline/markdown/markdown";
import { agentKey, sameDirectory, type AgentView } from "../../agents/types";
import { renderChart } from "../../genui/chart";
import { statModel, StatTile } from "../../genui/meters";
import { relativeTime } from "../../shell/format";
import { PRESS_SLOP } from "../card";
import { openAgentSession } from "../../agents/open";
import { cardKey, neighbour, nextSize, orderCards, type CardSize, type CardView } from "./model";
import { trustmeCards, type TrustmeCardsStore } from "./store";

/** How wide each size asks to be (the row wraps and grows them): a phone shows one a row, a wide window two or four. */
const BASIS: Record<CardSize, number> = { small: 200, wide: 420, large: 860 };

export function CardsSection(props: { host: HostStore; agents: () => AgentView[] }) {
  const store = trustmeCards(props.host);
  cleanup(store.retain());
  // Cards change by an agent's own writes, which no event announces: read the list again each time the page opens.
  void store.refresh();
  const editing = signal(false);
  const failure = signal<string | null>(null);
  const cards = () => orderCards(store.data() ?? [], props.agents());
  const run = (action: Promise<void>) => {
    failure.set(null);
    action.catch((error: unknown) => failure.set(errorMessage(error)));
  };
  return (
    <If when={cards().length > 0}>
      <View class="gap-3" testID="trustme-cards">
        <View class="flex-row items-center justify-between gap-3">
          <UiText size="lg" weight="medium" role="header">
            Cards
          </UiText>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="outline"
            testID="trustme-cards-edit"
            onPress={() => editing.set(!editing())}
          >
            {editing() ? "Done" : "Edit"}
          </Button>
        </View>
        <View class="flex-row flex-wrap items-stretch gap-4" testID="trustme-cards-grid">
          <Each of={cards()} key={(card) => cardKey(card) + "|" + card.updatedAt + "|" + card.size}>
            {(card) => (
              <CardTile
                host={props.host}
                store={store}
                card={card()}
                agent={props.agents().find((agent) => sameDirectory(agent.directory, card().directory))}
                editing={editing}
                run={run}
              />
            )}
          </Each>
        </View>
        <If when={failure()}>
          {(message) => (
            <UiText size="sm" color="destructive-text" testID="trustme-cards-error">
              {message()}
            </UiText>
          )}
        </If>
      </View>
    </If>
  );
}

function CardTile(props: {
  host: HostStore;
  store: TrustmeCardsStore;
  card: CardView;
  agent: AgentView | undefined;
  editing: () => boolean;
  run: (action: Promise<void>) => void;
}) {
  const card = props.card;
  const id = () => (props.agent ? agentKey(props.agent) : "agent") + "-" + card.id;
  const edge = (direction: "earlier" | "later") => neighbour(props.store.data() ?? [], card, direction) === undefined;
  return (
    <View
      class="min-w-0 gap-2 rounded-(--radius-container) border border-border bg-surface1 p-3"
      style={{ flexGrow: 1, flexShrink: 1, flexBasis: BASIS[card.size] }}
      testID={"trustme-card-" + id()}
    >
      <View class="flex-1">
        <CardBody card={card} />
      </View>
      <If when={props.agent}>
        {(agent) => (
          <Pressable
            class="min-h-7 flex-row items-center self-start"
            hitSlop={touchFloorSlop(28)}
            accessibilityLabel={agent().name + " · " + age(card.updatedAt)}
            testID={"trustme-card-agent-" + id()}
            onPress={() => props.run(openAgentSession(props.host, agent()).then(() => undefined))}
          >
            <UiText size="sm" color="foreground-muted" numberOfLines={1}>
              {agent().name + " · " + age(card.updatedAt)}
            </UiText>
          </Pressable>
        )}
      </If>
      <If when={props.editing()}>
        <View class="flex-row flex-wrap items-center gap-2" testID={"trustme-card-controls-" + id()}>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="outline"
            disabled={edge("earlier")}
            leftIcon="chevron-left"
            testID={"trustme-card-earlier-" + id()}
            onPress={() => props.run(props.store.move(card, "earlier"))}
          >
            Earlier
          </Button>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="outline"
            disabled={edge("later")}
            testID={"trustme-card-later-" + id()}
            onPress={() => props.run(props.store.move(card, "later"))}
          >
            Later
          </Button>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="outline"
            testID={"trustme-card-size-" + id()}
            onPress={() => props.run(props.store.resize(card, nextSize(card.size)))}
          >
            {"Size: " + card.size}
          </Button>
          <Button
            hitSlop={PRESS_SLOP}
            size="sm"
            variant="destructive"
            testID={"trustme-card-remove-" + id()}
            onPress={() => props.run(props.store.remove(card))}
          >
            Remove
          </Button>
        </View>
      </If>
    </View>
  );
}

const age = (updatedAt: number): string => {
  const text = relativeTime(updatedAt, Date.now());
  return text === "" ? "" : text === "now" ? "just now" : text + " ago";
};

/** What the card shows: a Stat, the Chart or a note, drawn by the same code as the spec's components. */
function CardBody(props: { card: CardView }): JSX.Element {
  const { card } = props;
  if (card.kind === "number") return <StatTile model={statModel(card.props)} framed testID={"trustme-card-number-" + card.id} />;
  const heading = (
    <UiText size="base" weight="medium" numberOfLines={2}>
      {card.title}
    </UiText>
  );
  if (card.kind === "chart")
    return (
      <View class="gap-2" testID={"trustme-card-chart-" + card.id}>
        {heading}
        {renderChart(card.props, { bare: true })}
      </View>
    );
  return (
    <View class="gap-2" testID={"trustme-card-note-" + card.id}>
      {heading}
      <Markdown text={typeof card.props.value === "string" ? card.props.value : ""} />
    </View>
  );
}
