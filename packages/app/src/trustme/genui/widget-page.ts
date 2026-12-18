// The page a widget runs in: the widget's own HTML, with the app's colours as the page's tokens,
// 16 px text on the app's background, the sealed policy and the page's bridge to the app.
import {
  WIDGET_FRAME_META_CSP,
  WIDGET_PROMPT_MAX_LENGTH,
} from "@hoorse/protocol/trustme/genui";
import { parseHexColor } from "../../ui/color";

export interface WidgetColors {
  readonly background: string;
  readonly surface1: string;
  readonly muted: string;
  readonly foreground: string;
  readonly mutedForeground: string;
  readonly foregroundExtraMuted: string;
  readonly border: string;
  readonly fieldEdge: string;
  readonly primary: string;
  readonly accentForeground: string;
  readonly destructive: string;
  readonly success: string;
  readonly statusWarning: string;
  readonly statusRunning: string;
  readonly chart1: string;
  readonly chart2: string;
  readonly chart3: string;
  readonly chart4: string;
  readonly chart5: string;
}

export interface WidgetTheme {
  readonly light: boolean;
  readonly variables: Readonly<Record<string, string>>;
}

const MONO_STACK = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';
const SYSTEM_SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

export function sansStack(family: string): string {
  const name = family.trim().replace(/"/g, "");
  if (name === "") return SYSTEM_SANS;
  return (/\s/.test(name) ? `"${name}"` : name) + ", " + SYSTEM_SANS;
}

/** Whether the app's page colour is light, so the widget's page draws in the light scheme (parseHexColor's channels are 0 to 1). */
export function isLight(hex: string): boolean {
  const rgb = parseHexColor(hex);
  if (!rgb) return false;
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.55;
}

export function widgetTheme(colors: WidgetColors, light: boolean, family: string): WidgetTheme {
  return {
    light,
    variables: {
      "--color-background": colors.background,
      "--color-surface": colors.surface1,
      "--color-surface-muted": colors.muted,
      "--color-text": colors.foreground,
      "--color-text-muted": colors.mutedForeground,
      "--color-text-subtle": colors.foregroundExtraMuted,
      "--color-border": colors.border,
      "--color-border-strong": colors.fieldEdge,
      "--color-accent": colors.primary,
      "--color-accent-text": colors.accentForeground,
      "--color-danger": colors.destructive,
      "--color-success": colors.success,
      "--color-warning": colors.statusWarning,
      "--color-info": colors.statusRunning,
      "--chart-1": colors.chart1,
      "--chart-2": colors.chart2,
      "--chart-3": colors.chart3,
      "--chart-4": colors.chart4,
      "--chart-5": colors.chart5,
      "--font-sans": sansStack(family),
      "--font-mono": MONO_STACK,
      "--radius-sm": "6px",
      "--radius-md": "8px",
      "--radius-lg": "12px",
    },
  };
}

const BASE_CSS = [
  // The page is its own opaque canvas (an Android web view paints its own dark backdrop under a transparent one); the
  // body is a block formatting context so the first and last child's margins count in the height it reports.
  "html,body{margin:0;padding:0;background:var(--color-background)}",
  "body{display:flow-root}",
  "body{font-family:var(--font-sans);font-size:16px;line-height:1.5;color:var(--color-text);-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}",
  "h1{font-size:22px}h2{font-size:18px}h3{font-size:16px}h4{font-size:14px}",
  "code,kbd,pre,samp{font-family:var(--font-mono);font-size:.9em}",
  "table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}",
  "button{cursor:pointer;padding:6px 14px;border-radius:var(--radius-md);border:1px solid var(--color-border-strong);background:var(--color-surface);color:var(--color-text)}",
  "button:hover{background:var(--color-surface-muted)}",
  "input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea{padding:6px 10px;border-radius:var(--radius-sm);border:1px solid var(--color-border-strong);background:var(--color-surface);color:var(--color-text)}",
].join("");

const BRIDGE = [
  "function post(message){var text=JSON.stringify(message);if(window.nsh&&window.nsh.postMessage)window.nsh.postMessage(text);else if(window.parent&&window.parent!==window)window.parent.postMessage(message,\"*\");}",
  "function openLink(url){post({type:\"openLink\",url:String(url||\"\")});}",
  "window.sendPrompt=function(text){var value=String(text||\"\").slice(0," + WIDGET_PROMPT_MAX_LENGTH + ");post({type:\"sendPrompt\",text:value});};",
  "window.openLink=openLink;",
  "window.open=function(url){if(url!==undefined&&url!==null)openLink(url);return null;};",
  "document.addEventListener(\"click\",function(event){var target=event.target;var anchor=target&&target.closest?target.closest(\"a[href]\"):null;if(!anchor||event.defaultPrevented)return;var href=anchor.getAttribute(\"href\")||\"\";if(href.charAt(0)===\"#\")return;event.preventDefault();var url;try{url=new URL(href)}catch(e){return}if(url.protocol===\"http:\"||url.protocol===\"https:\")openLink(url.href);},true);",
].join("");

const REPORTER = [
  "(function(){var last=-1;function report(){var height=Math.ceil(document.body.getBoundingClientRect().height);if(height!==last){last=height;post({type:\"resize\",height:height});}}",
  "addEventListener(\"load\",report);if(window.ResizeObserver)new ResizeObserver(report).observe(document.body);report();})();",
].join("");

/** The complete HTML document handed to the sealed frame for a widget's raw HTML. */
export function buildSealedWidgetHtml(rawHtml: string, theme: WidgetTheme): string {
  const vars = Object.entries(theme.variables).map(([name, value]) => `${name}:${value}`).join(";");
  const style = `:root{color-scheme:${theme.light ? "light" : "dark"};${vars}}${BASE_CSS}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${WIDGET_FRAME_META_CSP}"><style>${style}</style><script>${BRIDGE}</script></head><body>${rawHtml}<script>${REPORTER}</script></body></html>`;
}
