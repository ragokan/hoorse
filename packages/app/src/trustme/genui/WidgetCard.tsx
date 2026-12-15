// A show_widget / edit_widget card: the widget's page in a sealed WebView (no network hosts, an
// origin of its own, incognito), 150 pt tall until its page reports its height, up to 720. The frame
// says hello first; the widget's HTML goes to it once. Links ask before opening; sendPrompt fills
// the composer only, bounded by the widget prompt gate.
import { cleanup, openUrl, signal, token, View, WebView, type WebViewRef, type JSX } from "nsh";
import {
  WIDGET_FRAME_HELLO,
  WIDGET_FRAME_HTML,
  widgetFramePage,
} from "@hoorse/protocol/trustme/genui";
import { draftForAttachment } from "../../features/composer/draft";
import { appearanceSettings, confirmDialog, Icon, toast, UiText, uiFont } from "../../ui";
import { parseHexColor } from "../../ui/color";
import {
  createWidgetPromptGate,
  createWidgetSizes,
  dispatchWidgetMessage,
  widgetHeight,
  widgetLinkRequest,
} from "./widget-messages";
import { buildSealedWidgetHtml, widgetTheme, type WidgetColors } from "./widget-page";

/** Reported heights, by call, for the session on screen (LRU 200). */
export const widgetSizes = createWidgetSizes();

function isLight(hex: string): boolean {
  const rgb = parseHexColor(hex);
  if (!rgb) return false;
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 > 0.55;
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
  /** The latest widget's raw HTML; empty when an edit did not apply. */
  html: string;
  sessionId: string;
  hostId: string;
  partId: string;
  /** "edit" with no code shows the failed update note. */
  kind?: "show" | "edit";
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

  const noCode = () => props.kind === "edit" && props.html.trim() === "";
  return (
    <View class="my-2 w-full" testID={`genui-widget-${props.partId}`}>
      <If
        when={!noCode()}
        else={
          <View class="flex-row items-center gap-2 rounded-xl border border-border bg-surface1 px-3 py-2">
            <Icon name="sparkles" size={14} color="foreground-muted" />
            <UiText size="sm" color="foreground-muted" testID={`genui-widget-note-${props.partId}`}>
              {`${title() || "The widget"} could not be updated.`}
            </UiText>
          </View>
        }
      >
        <WebView
          html={widgetFramePage()}
          incognito
          allowNavigation={[]}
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
