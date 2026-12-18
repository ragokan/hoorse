// The muted line that says which GitHub owners the host limits the Board to (its settings file, set on the host: there is
// no editor here, because one mistyped owner returns nothing). The Sources sheet and My work's empty state show it.
import { UiText } from "../../ui";

/** "Only northwind's repositories · set on this host", "Only northwind and harbor repositories · …"; null while none are set. */
export function ownersLine(owners: readonly string[] | undefined): string | null {
  if (!owners || owners.length === 0) return null;
  const names =
    owners.length === 1
      ? `${owners[0]}'s`
      : `${owners.slice(0, -1).join(", ")} and ${owners[owners.length - 1]}`;
  return `Only ${names} repositories · set on this host`;
}

export function OwnersLine(props: { owners: readonly string[] | undefined; testID: string; class?: string }) {
  return (
    <If when={ownersLine(props.owners)}>
      {(text) => (
        <UiText size="sm" color="foreground-muted" class={props.class} testID={props.testID}>
          {text()}
        </UiText>
      )}
    </If>
  );
}
