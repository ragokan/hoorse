// A person on the Board (PLAN-v2 §1.9): their image in a square with radius 6, else their initial, or the bot glyph. Every
// Board surface draws people through this, on NSH's Avatar: the initial is the fallback, drawn from the first paint, and the
// image (from the host, through `boardAvatars`) lands over it, so a person never shows a blank tile, and one whose image is
// missing or won't decode keeps the initial.
import { Avatar } from "nsh/base";
import { effect, View, type JSX } from "nsh";
import { useCore } from "../../core";
import { cx, Icon, UiText } from "../../ui";
import { WorkText } from "../work/text";
import { boardAvatars } from "./avatar-store";
import { initial } from "./item/format";
import { boardLine } from "./line";

/** Whether `login` is the viewer's: Board cards leave out your own mark, since Mine already says which are yours. */
export function isViewer(login: string, viewer: string | null): boolean {
  return viewer !== null && login.toLowerCase() === viewer.toLowerCase();
}

/** Whether `login` names a bot or an app (`name[bot]`, `name-bot`). */
export function isBot(login: string): boolean {
  return login.endsWith("[bot]") || login.endsWith("-bot");
}

export function BoardAvatar(props: {
  login: string;
  /** Side in pt; default 18. */
  size?: number;
  /** A bot or an app: the glyph, and no image is asked for. */
  bot?: boolean;
  /** The viewer: an accent ring. */
  me?: boolean;
  /** The item page's quieter square: surface3 and secondary text. */
  muted?: boolean;
  /** A card's smaller letter and glyph. */
  small?: boolean;
  testID?: string;
}): JSX.Element {
  const core = useCore();
  const size = () => props.size ?? 18;
  const color = () => (props.muted ? ("foreground-secondary" as const) : ("foreground" as const));
  const wanted = () => (props.bot ? null : props.login);
  effect(() => {
    const login = wanted();
    if (login) boardAvatars.ask(core, login);
  });
  const fallback = (
    <If
      when={props.bot}
      else={
        <If
          when={props.small || props.muted}
          else={
            // A full-size letter is at the Work card's size, as the Board's lines are (U1).
            <WorkText size={boardLine("secondary")} weight="medium" color={color()} numberOfLines={1}>
              {initial(props.login)}
            </WorkText>
          }
        >
          <UiText size={props.small ? "2xs" : "xs"} weight="medium" color={color()} numberOfLines={1}>
            {initial(props.login)}
          </UiText>
        </If>
      }
    >
      <Icon name="bot" size={props.small ? 11 : 12} color={color()} />
    </If>
  );
  return (
    <Avatar
      src={wanted() ? boardAvatars.image(props.login) : null}
      accessibilityLabel={props.login}
      class={cx("shrink-0 overflow-hidden rounded-(--radius-small)", props.muted ? "bg-surface3" : "bg-surface4")}
      style={{ width: size(), height: size() }}
      imageClass="object-cover"
      fallbackClass="items-center justify-center"
      fallback={fallback}
      onStatusChange={({ status }) => {
        if (status === "error") boardAvatars.broken(props.login);
      }}
      testID={props.testID}
    >
      {/* Over the image, which would cover a border of the tile's own at the corners. */}
      <If when={props.me}>
        <View class="absolute inset-0 rounded-(--radius-small) border border-accent" style={{ pointerEvents: "none" }} />
      </If>
    </Avatar>
  );
}
