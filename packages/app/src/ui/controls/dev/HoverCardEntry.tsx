// Rows that each open a hover card, as the sidebar's session rows do (hover-card.test.tsx).
import { mount, signal, View } from "nsh";
import { UiText } from "../../text";
import { HoverCard } from "../popover";
import { Pressable } from "../pressable";

const opened = signal<string[]>([]);

function Row(props: { name: string }) {
  return (
    <HoverCard
      watchesPresses={false}
      trigger={
        <Pressable testID={props.name} onPress={() => opened.update((names) => [...names, props.name])}>
          <UiText>{props.name}</UiText>
        </Pressable>
      }
    >
      <UiText>Details</UiText>
    </HoverCard>
  );
}

mount(() => (
  <View class="flex-1 gap-2 bg-surface0 p-4">
    <Row name="first" />
    <Row name="second" />
    <Row name="third" />
    <UiText testID="opened">{opened().join(" ")}</UiText>
  </View>
));
