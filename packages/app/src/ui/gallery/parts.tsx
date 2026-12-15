import { type JSX, View } from "nsh";
import { cx } from "../controls/shared";
import { UiText } from "../text";

export function Section(props: { title: string; children?: JSX.Element }) {
  return (
    <View class="gap-3">
      <UiText size="sm" color="foreground-muted" weight="medium">
        {props.title}
      </UiText>
      {props.children}
    </View>
  );
}

export function Row(props: { children?: JSX.Element; class?: string }) {
  return <View class={cx("flex-row flex-wrap items-center gap-3", props.class)}>{props.children}</View>;
}

export function Caption(props: { children?: JSX.Element; testID?: string }) {
  return (
    <UiText size="sm" color="foreground-muted" testID={props.testID}>
      {props.children}
    </UiText>
  );
}