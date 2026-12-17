// A person's avatar: their photo from the daemon (a data:image URI) or an initial disc.
import { Image, View } from "nsh";
import { projectIdentityKey } from "../../core";
import { deriveIdentityColorName, projectIconTextSize, UiText } from "../../ui";

export function PersonAvatar(props: { name: string; avatar?: string; size?: number }) {
  const size = () => props.size ?? 24;
  const source = () => {
    const uri = props.avatar;
    return typeof uri === "string" && uri.startsWith("data:image/") ? uri : null;
  };
  return (
    <If
      when={source()}
      else={
        <View
          class={`items-center justify-center rounded-(--radius-control) bg-identity-fg-${deriveIdentityColorName(projectIdentityKey(props.name))}`}
          style={{ width: size(), height: size() }}
          testID="person-avatar-fallback"
        >
          <UiText color="surface-sidebar" weight="semibold" style={{ fontSize: projectIconTextSize(size()) }}>
            {props.name.trim().charAt(0).toUpperCase() || "?"}
          </UiText>
        </View>
      }
    >
      {(src) => (
        <View class="overflow-hidden rounded-(--radius-control)" style={{ width: size(), height: size() }} testID="person-avatar-image">
          <Image src={src()} style={{ width: size(), height: size(), objectFit: "cover" }} accessibilityLabel={props.name} />
        </View>
      )}
    </If>
  );
}
