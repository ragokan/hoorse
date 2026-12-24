// A show_widget / edit_widget card: the widget's page in a sealed WebView (no network hosts, an
// origin of its own, incognito), 150 pt tall until its page reports its height, up to 720. The frame
// says hello first; the widget's HTML goes to it once. Links ask before opening; sendPrompt fills
// the composer only, bounded by the widget prompt gate.
// In a browser the frame loads by URL from the daemon (/genui/frame on the page's own origin, with its own sealed
// policy): a page given as HTML would inherit the shell's script-src, and NSH's bridge to it does not outlive the
// frame's document.write. Its messages come to the player's page tagged with the card's own tag.
import { cleanup, openUrl, platform, signal, token, View, WebView, type WebViewRef, type JSX } from "nsh";
import {
  GENUI_FRAME_PATH,
  WIDGET_FRAME_HELLO,
  WIDGET_FRAME_HTML,
  widgetFrameTagged,
  widgetFramePage,
} from "@hoorse/protocol/trustme/genui";
import { draftForAttachment } from "../../features/composer/draft";
import type { GenuiSlotStatus } from "./contract";
import { appearanceSettings, confirmDialog, Icon, toast, UiText, uiFont } from "../../ui";
import {
  createWidgetPromptGate,
  createWidgetSizes,
  dispatchWidgetMessage,
  widgetHeight,
  widgetLinkRequest,
} from "./widget-messages";
import { buildSealedWidgetHtml, isLight, widgetTheme, type WidgetColors } from "./widget-page";

/** Reported heights, by call, for the session on screen (LRU 200). */
export const widgetSizes = createWidgetSizes();

interface PlayerPage {
  location: { href: string };
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}

/** In a browser, the player's page: the app's realm is a frame of it. */
const player = platform.os === "web" ? (globalThis as { parent?: PlayerPage }).parent : undefined;
let frameUrl: string = GENUI_FRAME_PATH;

/** Dev frames only: where a browser's widget frames load from when no daemon serves /genui/frame. */
export function setWidgetFrameUrl(url: string): void {
  frameUrl = url;
}

/** In a browser, the frame's address with the card's tag, and the origin and host its web view is granted. */
function frameSource(tag: string): { src: string; origin: string; host: string } | undefined {
  if (!player || !URL.canParse(frameUrl, player.location.href)) return undefined;
  const url = new URL(frameUrl, player.location.href);
  url.hash = tag;
  return { src: url.href, origin: url.origin, host: url.hostname };
}

/** The messages of the frame tagged `tag`, posted to the player's page. */
function listenToFrame(page: PlayerPage, tag: string, listener: (data: string) => void): void {
  const take = (event: { data: unknown }) => {
    const data = widgetFrameTagged(event.data, tag);
    if (data !== undefined) listener(data);
  };
  page.addEventListener("message", take);
  cleanup(() => page.removeEventListener("message", take));
}

export function appWidgetColors(): WidgetColors {
  return {
    background: token("surface0"),
    surface1: token("surface1"),
    muted: token("surface2"),
    foreground: token("foreground"),
    mutedForeground: token("foreground-muted"),
    foregroundExtraMuted: token("foreground-muted"),
    border: token("border"),
    fieldEdge: token("border-accent"),
    primary: token("accent"),
    accentForeground: token("accent-foreground"),
    destructive: token("destructive"),
    success: token("status-success"),
    statusWarning: token("status-warning"),
    statusRunning: token("status-running"),
    chart1: token("status-running"),
    chart2: token("status-success"),
    chart3: token("status-warning"),
    chart4: token("status-merged"),
    chart5: token("status-idle"),
  };
}

/** The complete sealed page for a widget's raw HTML with the app's current theme. */
export function appWidgetHtml(rawHtml: string): string {
  appearanceSettings();
  const colors = appWidgetColors();
  return buildSealedWidgetHtml(rawHtml, widgetTheme(colors, isLight(colors.background), uiFont().family));
}

export async function askOpenWidgetLink(url: string): Promise<void> {
  if (await confirmDialog(widgetLinkRequest(url))) void openUrl(url).catch(() => toast.error("Could not open the link."));
}

export interface WidgetCardProps {
  /** The widget's title (accessible name; empty allowed). */
  title: string;
  /** The latest widget's raw HTML; empty while the call is being written, and when an edit did not apply. */
  html: string;
  status: GenuiSlotStatus;
  sessionId: string;
  hostId: string;
  partId: string;
  kind: "show" | "edit";
}

export function WidgetCard(props: WidgetCardProps): JSX.Element {
  let live = true;
  cleanup(() => {
    live = false;
  });
  const admit = createWidgetPromptGate({
    session: () => props.sessionId,
    live: () => live,
  });
  const reported = signal(widgetSizes.get(props.sessionId, props.partId));
  const height = () => widgetHeight(reported());
  const title = () => props.title.trim();
  const widgetHost = {
    prompt: (text: string) => {
      const draft = draftForAttachment(props.hostId, props.sessionId);
      const current = draft.text();
      if (!admit(text, current)) return;
      draft.setText(current.trim() === "" ? text : current + " " + text);
    },
    resize: (value: number) => {
      const shown = widgetHeight(value);
      reported.set(shown);
      widgetSizes.set(props.sessionId, props.partId, shown);
    },
    openLink: (url: string) => void askOpenWidgetLink(url),
  };

  let web: WebViewRef | null = null;
  let sent = false;
  const sendWidget = () => {
    if (sent || !web) return;
    sent = true;
    web.postMessage(JSON.stringify({ type: WIDGET_FRAME_HTML, html: appWidgetHtml(props.html) }));
  };
  const onMessage = (event: { data: string }) => {
    let value: unknown = event.data;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return;
      }
    }
    if (value && typeof value === "object" && (value as { type?: unknown }).type === WIDGET_FRAME_HELLO) {
      sendWidget();
      return;
    }
    dispatchWidgetMessage(typeof event.data === "string" ? event.data : JSON.stringify(value), widgetHost);
  };

  const tag = player ? crypto.randomUUID().replaceAll("-", "") : "";
  if (player) listenToFrame(player, tag, (data) => onMessage({ data }));
  const source = frameSource(tag);

  const note = () => {
    const name = title() || "The widget";
    if (props.status === "running" || props.status === "executing") return `${name} is still being drawn.`;
    return `${name} could not be ${props.kind === "edit" ? "updated" : "shown"}.`;
  };
  return (
    <View class="my-2 w-full" testID={`genui-widget-${props.partId}`}>
      {/* The frame takes its HTML once, so it opens only when there is some. */}
      <If
        when={props.html.trim() !== ""}
        else={
          <View class="flex-row items-center gap-2 rounded-(--radius-container) border border-border bg-surface1 px-3 py-2">
            <Icon name="sparkles" size={14} color="foreground-muted" />
            <UiText size="sm" color="foreground-muted" testID={`genui-widget-note-${props.partId}`}>
              {note()}
            </UiText>
          </View>
        }
      >
        <WebView
          src={source?.src}
          html={player ? undefined : widgetFramePage()}
          allowOrigin={source?.origin}
          incognito
          allowNavigation={source ? [source.host] : []}
          scrollable={false}
          accessibilityLabel={title() || "Widget"}
          testID={`genui-widget-page-${props.partId}`}
          class="w-full"
          style={{ height: height() }}
          ref={(node: WebViewRef) => {
            web = node;
          }}
          onMessage={onMessage}
        />
      </If>
    </View>
  );
}
