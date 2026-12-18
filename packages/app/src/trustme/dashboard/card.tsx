// The Dashboard's section frame, the notes a card shows, and the back link the inner views show.
import { View, type JSX } from "nsh";
import { Button, UiText } from "../../ui";
import { showDashboardView } from "./view";

export interface DashAction {
  label: string;
  testID: string;
  onPress: () => void;
}

/** A compact button's press area on touch: 30 or 32 pt tall, grown to the 44 pt target the phone rule asks for. */
export const PRESS_SLOP = { top: 7, bottom: 7 } as const;

/** `fill` grows the card to the height of its row (the two columns on the home page). */
export function DashCard(props: {
  title: string;
  testID: string;
  fill?: boolean;
  action?: DashAction;
  children?: JSX.Element;
}) {
  return (
    <View
      class={
        props.fill
          ? "flex-1 gap-3 rounded-(--radius-container) border border-border bg-surface1 py-3"
          : "gap-3 rounded-(--radius-container) border border-border bg-surface1 py-3"
      }
      testID={props.testID}
    >
      <View class="flex-row items-center justify-between gap-3 px-4">
        <UiText size="lg" weight="medium" role="header" numberOfLines={1}>
          {props.title}
        </UiText>
        <If when={props.action}>
          {(action) => (
            <Button
              hitSlop={PRESS_SLOP}
              size="sm"
              variant="outline"
              testID={action().testID}
              onPress={() => action().onPress()}
            >
              {action().label}
            </Button>
          )}
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** One line of muted text on its own: an empty state or a hint. */
export function Quiet(props: { testID?: string; children?: JSX.Element }) {
  return (
    <UiText size="sm" color="foreground-muted" testID={props.testID}>
      {props.children}
    </UiText>
  );
}

/** A note inside a card: inset like the card's header. */
export function CardNote(props: { testID?: string; children?: JSX.Element }) {
  return (
    <View class="px-4">
      <Quiet testID={props.testID}>{props.children}</Quiet>
    </View>
  );
}

/** The inner views' way back to the home page, at the left edge. */
export function BackToDashboard() {
  return (
    <View class="flex-row self-start">
      <Button
        hitSlop={PRESS_SLOP}
        size="sm"
        variant="ghost"
        leftIcon="chevron-left"
        testID="trustme-dashboard-back"
        onPress={() => showDashboardView("home")}
      >
        Dashboard
      </Button>
    </View>
  );
}
