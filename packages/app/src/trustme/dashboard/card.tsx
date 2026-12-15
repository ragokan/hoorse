// The Dashboard's section frame and the back link the inner views show.
import { View, type JSX } from "nsh";
import { Button, UiText } from "../../ui";
import { showDashboardView } from "./view";

export interface DashAction {
  label: string;
  testID: string;
  onPress: () => void;
}

export function DashCard(props: { title: string; testID: string; action?: DashAction; children?: JSX.Element }) {
  return (
    <View class="gap-3 rounded-xl border border-border bg-surface1 py-3" testID={props.testID}>
      <View class="flex-row items-center justify-between gap-3 px-4">
        <UiText size="lg" weight="medium" role="header" numberOfLines={1}>
          {props.title}
        </UiText>
        <If when={props.action}>
          {(action) => (
            <Button size="sm" variant="outline" testID={action().testID} onPress={() => action().onPress()}>
              {action().label}
            </Button>
          )}
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** The inner views' way back to the home page. */
export function BackToDashboard() {
  return (
    <Button size="sm" variant="ghost" leftIcon="chevron-left" testID="trustme-dashboard-back" onPress={() => showDashboardView("home")}>
      Dashboard
    </Button>
  );
}

/** One line of muted text: an empty state or a hint. */
export function Quiet(props: { testID?: string; children?: JSX.Element }) {
  return (
    <UiText size="sm" color="foreground-muted" testID={props.testID}>
      {props.children}
    </UiText>
  );
}
