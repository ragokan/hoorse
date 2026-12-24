// The 36 spec catalog components, drawn natively with the app's UI layer. GenUI elements are
// data: every element comes from the spec's elements map, its props from the model. State that is
// the viewer's own lives in the spec state store; shared checklists go through onTick.
import { Clipboard, effect, Image, keymap, openUrl, Scroll, signal, View, type JSX, type KeyboardType, type StyleProp, type ViewStyle } from "nsh";
import { Slider } from "nsh/base";
import {
  checklistKey,
  type GenuiElement,
  type GenuiSpec,
  type GenuiTickInput,
} from "@hoorse/protocol/trustme/genui";
import { Markdown } from "../../features/timeline/markdown/markdown";
import {
  Alert,
  Button,
  Icon,
  Pressable,
  RadioIndicator,
  Select,
  Switch,
  TextField,
  UiText,
  cx,
  toast,
  type ColorToken,
  type SelectOption,
  type TextSize,
  type TextWeight,
} from "../../ui";
import { renderChart } from "./chart";
import { DiagramCard } from "./diagram";
import { specIcon } from "./icons";
import { gaugeModel, GaugeDial, progressModel, ProgressBar, statModel, StatTile } from "./meters";
import {
  actionText,
  checklistPath,
  createSpecStateStore,
  collectFormValues,
  fieldPath,
  fieldText,
  isHttpUrl,
  numberOr,
  records,
  stringList,
  textOf,
  type SpecStateStore,
} from "./state";
import { actionWinner, claimAction, releaseAction, partTicks } from "./ticks";

/** A Box's corner radius: pixels up to 12, the app's container radius; "full", once a pill or circle, is the app's 8. */
export function boxRadius(value: unknown): number | undefined {
  if (value === "full") return 8;
  return typeof value === "number" && Number.isFinite(value) ? Math.min(12, Math.max(0, value)) : undefined;
}

/** An Input's keyboard: a number may have a decimal separator and a minus sign, which `number-pad` lacks. */
export function inputKeyboard(inputType: string): KeyboardType | undefined {
  return inputType === "number" ? "numbers-and-punctuation" : undefined;
}

export const GENUI_COMPONENT_NAMES = [
  "Header",
  "Text",
  "Caption",
  "Divider",
  "Diagram",
  "Fact",
  "Button",
  "Select",
  "Input",
  "DatePicker",
  "Checkbox",
  "Slider",
  "RadioGroup",
  "CheckboxGroup",
  "Form",
  "Card",
  "Col",
  "Row",
  "Spacer",
  "Badge",
  "Box",
  "Tabs",
  "ListView",
  "ListViewItem",
  "Steps",
  "Timeline",
  "Table",
  "Markdown",
  "Chart",
  "Citation",
  "Alert",
  "Carousel",
  "Icon",
  "Progress",
  "Gauge",
  "Stat",
] as const;

interface RenderCtx {
  readonly spec: GenuiSpec;
  readonly title: string;
  readonly sessionId: string;
  readonly partId: string;
  readonly state: SpecStateStore;
  readonly insideForm: boolean;
  readonly formId: string | undefined;
  readonly framed: boolean;
  readonly depth: number;
  readonly getTick: (key: string) => boolean | undefined;
  readonly toggleChecklist: (elementId: string, path: string, checked: boolean, item?: string) => void;
  readonly sendMessage: (elementId: string, label: string, text: string) => void;
  readonly submitEvent: (elementId: string, label: string, event: string) => void;
  readonly locked: () => boolean;
}

const FIELD_TYPES = new Set(["Input", "DatePicker", "Select", "Slider", "Checkbox", "CheckboxGroup", "RadioGroup"]);

const HEADER_SIZE: Record<string, TextSize> = { sm: "base", md: "lg", lg: "xl", xl: "xl", "2xl": "2xl", "3xl": "3xl" };
const TEXT_SIZE: Record<string, TextSize> = { sm: "sm", md: "base", lg: "lg", xl: "xl", "2xl": "2xl", "3xl": "3xl" };
const WEIGHT: Record<string, TextWeight> = { normal: "normal", medium: "medium", semibold: "semibold", bold: "bold" };
const TEXT_COLOR: Record<string, string> = {
  emphasis: "foreground",
  secondary: "foreground-secondary",
  "alpha-70": "foreground-secondary",
  white: "foreground",
  "white-70": "foreground-secondary",
  "white-50": "foreground-muted",
};
const ALERT_VARIANT: Record<string, "info" | "success" | "warning" | "error"> = {
  info: "info",
  success: "success",
  warning: "warning",
  danger: "error",
  error: "error",
  destructive: "error",
};
function str(value: unknown, fallback = ""): string {
  return textOf(value, fallback);
}
function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function actionKind(action: Record<string, unknown>): string {
  return str(action.action ?? action.type);
}
function actionList(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(actionList);
  if (typeof value === "object" && value !== null) return [value as Record<string, unknown>];
  return [];
}
function elementOn(element: GenuiElement): Record<string, unknown> {
  const props = element.props ?? {};
  const extra = (element as unknown as { on?: unknown }).on;
  return { ...recordOf(extra), ...recordOf(props.on) };
}
function actionsFor(ctx: RenderCtx, id: string, event: string): Record<string, unknown>[] {
  const element = ctx.spec.elements[id];
  if (!element) return [];
  const actions = actionList(elementOn(element)[event]);
  if (event === "press" && element.props?.action !== undefined) actions.push(...actionList(element.props.action));
  return actions;
}
function runActions(ctx: RenderCtx, id: string, label: string, actions: readonly Record<string, unknown>[]) {
  for (const action of actions) {
    const kind = actionKind(action);
    if (kind === "sendMessage") {
      ctx.sendMessage(id, label, actionText(action, label));
    } else if (kind === "setState" && typeof action.path === "string" && action.path) {
      ctx.state.set(action.path, action.value);
    }
  }
}
function fireEvent(ctx: RenderCtx, id: string, label: string, event: string) {
  runActions(ctx, id, label, actionsFor(ctx, id, event));
}

/** A Box's background string is a plain colour or gradient; resource-loading values never pass. */
function safeBackground(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const css = value.trim();
  if (!css || css.length > 200) return undefined;
  if (/url\(|expression|javascript:|@import|</i.test(css)) return undefined;
  if (!/^(?:#|rgba?\(|hsla?\(|linear-gradient\(|radial-gradient\(|[a-z-]+$)/i.test(css)) return undefined;
  return css;
}
function backgroundStyle(value: unknown): { backgroundColor: string } | { background: string } | undefined {
  const css = safeBackground(value);
  if (!css) return undefined;
  if (css.includes("gradient(")) return { background: css };
  return { backgroundColor: css };
}

function renderChildren(ctx: RenderCtx, ids: readonly string[] | undefined, overrides?: Partial<RenderCtx>): JSX.Element {
  const list = ids ?? [];
  if (list.length === 0) return <></>;
  const next = overrides ? { ...ctx, ...overrides } : ctx;
  return (
    <Each of={list} key={(childId) => childId}>
      {(childId) => renderElement(next, childId())}
    </Each>
  );
}

function FieldRow(props: { label: string; value: string; testID?: string; delta?: string; trend?: string; upIsGood?: boolean }): JSX.Element {
  const deltaColor = () => {
    const trend = props.trend;
    if (!trend || trend === "flat") return "foreground-muted";
    const good = props.upIsGood === false ? trend === "down" : trend === "up";
    return good ? "status-success" : "status-danger";
  };
  return (
    <View class="flex-row items-baseline gap-2 py-0.5" testID={props.testID}>
      <View class="shrink-0" style={{ width: 72 }}>
        <UiText size="sm" color="foreground-muted" numberOfLines={1}>
          {props.label}
        </UiText>
      </View>
      <View class="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-1.5">
        <UiText size="base" weight="medium">
          {props.value}
        </UiText>
        <If when={Boolean(props.delta)}>
          <UiText size="sm" color={deltaColor() as ColorToken}>
            {props.delta ?? ""}
          </UiText>
        </If>
      </View>
    </View>
  );
}

function decidedChild(ctx: RenderCtx, id: string): JSX.Element {
  const element = ctx.spec.elements[id];
  if (!element || element.type === "Button") return <></>;
  if (!FIELD_TYPES.has(element.type)) return renderElement(ctx, id);
  return (
    <FieldRow
      label={str(element.props?.label, fieldPath(id, element))}
      value={fieldText(ctx.state, id, element)}
      testID={`genui-field-${id}`}
    />
  );
}

function optionValues(raw: unknown): { value: string; label: string }[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry, index) => {
    if (typeof entry === "string") return [{ value: entry, label: entry }];
    if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>;
      const value = str(record.value, str(record.label, String(index)));
      return value ? [{ value, label: str(record.label, value) }] : [];
    }
    return [];
  });
}

function headerSize(size: unknown): TextSize {
  return HEADER_SIZE[str(size, "lg")] ?? "xl";
}
function textSizeOf(size: unknown): TextSize {
  return TEXT_SIZE[str(size, "md")] ?? "base";
}

function formatCell(value: unknown, column: Record<string, unknown>): string {
  const format = recordOf(column.format);
  const kind = str(format.kind);
  if (typeof value === "number" && Number.isFinite(value)) {
    if (kind === "currency") {
      const code = str(format.currency, "USD");
      const decimals = numberOr(format.decimals, 2);
      try {
        return new Intl.NumberFormat("en-US", { style: "currency", currency: code, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
      } catch {
        return `${code} ${value.toFixed(decimals)}`;
      }
    }
    if (kind === "percent") return `${(value * 100).toFixed(numberOr(format.decimals, 0))}%`;
    if (kind === "number") return value.toLocaleString("en-US", { minimumFractionDigits: numberOr(format.decimals, 0), maximumFractionDigits: numberOr(format.decimals, 2) });
  }
  return textOf(value);
}

function renderElement(ctx: RenderCtx, id: string): JSX.Element {
  const element = ctx.spec.elements[id];
  if (!element) return <></>;
  const p = element.props ?? {};
  const depth = ctx.depth + 1;
  if (depth > 48) return <></>;
  const nextCtx: RenderCtx = { ...ctx, depth };
  switch (element.type) {
    case "Header":
      return (
        <View class="gap-1" testID={`genui-header-${id}`}>
          <UiText size={headerSize(p.size)} weight="semibold" role="header">
            {str(p.text ?? p.title ?? p.label)}
          </UiText>
          <If when={Boolean(p.subtitle ?? p.description)}>
            <UiText size="base" color="foreground-muted">
              {str(p.subtitle ?? p.description)}
            </UiText>
          </If>
        </View>
      );
    case "Text":
      return (
        <UiText
          size={textSizeOf(p.size)}
          weight={WEIGHT[str(p.weight)] ?? "normal"}
          color={(TEXT_COLOR[str(p.color, "emphasis")] ?? "foreground") as ColorToken}
          selectable
          testID={`genui-text-${id}`}
        >
          {str(p.value ?? p.text ?? p.content)}
        </UiText>
      );
    case "Caption":
      return (
        <UiText size="sm" color="foreground-muted" testID={`genui-caption-${id}`}>
          {str(p.value ?? p.text ?? p.content)}
        </UiText>
      );
    case "Divider":
      return (
        <View class={p.flush === true ? "my-1" : "my-1 mx-1"} testID={`genui-divider-${id}`}>
          <View class="h-px w-full bg-border" />
        </View>
      );
    case "Spacer":
      return <View style={{ height: numberOr(p.size, 8), width: numberOr(p.size, 8) }} />;
    case "Badge":
      return (
        <View class="min-h-6 justify-center self-start rounded-(--radius-control) bg-surface2 px-2 py-0.5" testID={`genui-badge-${id}`}>
          <UiText size="sm" weight="medium" color="foreground-muted">
            {str(p.value ?? p.label ?? p.text)}
          </UiText>
        </View>
      );
    case "Fact":
      return (
        <FieldRow
          label={str(p.label)}
          value={str(p.value)}
          delta={str(p.delta)}
          trend={str(p.trend)}
          upIsGood={p.upIsGood !== false}
          testID={`genui-fact-${id}`}
        />
      );
    case "Progress":
      return <ProgressBar model={progressModel(p)} testID={`genui-progress-${id}`} />;
    case "Gauge":
      return <GaugeDial model={gaugeModel(p)} testID={`genui-gauge-${id}`} />;
    case "Stat":
      return <StatTile model={statModel(p)} framed={nextCtx.framed} testID={`genui-stat-${id}`} />;
    case "Icon": {
      const icon = specIcon(str(p.name, "sparkles"));
      const size = str(p.size, "md") === "sm" ? 14 : str(p.size, "md") === "lg" ? 20 : 16;
      return "asset" in icon ? (
        <Icon name={icon.asset} size={size} color="foreground-muted" testID={`genui-icon-${id}`} />
      ) : (
        <Image src={icon.glyph} class="tint-foreground-muted" style={{ width: size, height: size }} testID={`genui-icon-${id}`} />
      );
    }
    case "Alert": {
      const tone = str(p.tone ?? p.variant, "info");
      return (
        <Alert
          variant={ALERT_VARIANT[tone] ?? "info"}
          title={str(p.title)}
          description={str(p.description ?? p.text)}
          size="sm"
          testID={`genui-alert-${id}`}
        />
      );
    }
    case "Citation": {
      const url = str(p.url ?? p.href);
      let host = str(p.source);
      if (!host && isHttpUrl(url)) {
        try {
          host = new URL(url).hostname;
        } catch {
          host = "";
        }
      }
      return (
        <Pressable
          highlight="surface2"
          class="gap-1 self-stretch rounded-(--radius-container) border border-border bg-surface1 p-3 text-left"
          testID={`genui-citation-${id}`}
          accessibilityLabel={str(p.title ?? url)}
          onPress={() => {
            if (isHttpUrl(url)) void openUrl(url).catch(() => toast.error("Could not open the link."));
          }}
        >
          <View class="flex-row items-start gap-2">
            <Icon name="external-link" size={14} color="foreground-muted" />
            <UiText size="base" weight="medium" class="min-w-0 flex-1">
              {str(p.title ?? p.url)}
            </UiText>
          </View>
          <If when={host !== ""}>
            <UiText size="sm" color="foreground-muted">
              {host}
            </UiText>
          </If>
          <If when={Boolean(p.snippet)}>
            <UiText size="sm" color="foreground-secondary">
              {str(p.snippet)}
            </UiText>
          </If>
        </Pressable>
      );
    }
    case "Markdown":
      return (
        <View testID={`genui-markdown-${id}`}>
          <Markdown text={str(p.value ?? p.content ?? p.text ?? p.markdown)} />
        </View>
      );
    case "Diagram":
      return <DiagramCard id={id} title={str(p.title, "")} code={str(p.code ?? p.content ?? p.mermaid)} />;
    case "Chart":
      return renderChart(p);
    case "Card": {
      const padding = Math.min(8, Math.max(0, numberOr(p.padding, 3))) * 4;
      const background = backgroundStyle(p.background);
      const confirm = p.confirm && typeof p.confirm === "object" ? recordOf(p.confirm) : undefined;
      const cancel = p.cancel && typeof p.cancel === "object" ? recordOf(p.cancel) : undefined;
      const cardCtx: RenderCtx = { ...nextCtx, framed: true, formId: p.asForm === true ? id : nextCtx.formId, insideForm: nextCtx.insideForm || p.asForm === true };
      return (
        <View
          class={cx(nextCtx.framed ? "gap-2" : "gap-2 rounded-(--radius-container) border border-border bg-surface1", background && "gap-2")}
          style={background ? { ...background, padding } : { padding }}
          testID={`genui-card-${id}`}
        >
          <If when={Boolean(p.title ?? p.description)}>
            <View class="gap-1">
              <If when={Boolean(p.title)}>
                <UiText size="base" weight="semibold">
                  {str(p.title)}
                </UiText>
              </If>
              <If when={Boolean(p.description)}>
                <UiText size="sm" color="foreground-muted">
                  {str(p.description)}
                </UiText>
              </If>
            </View>
          </If>
          {renderChildren(cardCtx, element.children)}
          <If when={Boolean(confirm ?? cancel)}>
            <View class="mt-1 flex-row flex-wrap justify-end gap-2">
              <If when={Boolean(cancel)}>
                <Button
                  variant="outline"
                  size="md"
                  testID={`genui-card-cancel-${id}`}
                  onPress={() => nextCtx.submitEvent(id, str(cancel?.label, "Cancel"), "cancel")}
                >
                  {str(cancel?.label, "Cancel")}
                </Button>
              </If>
              <If when={Boolean(confirm)}>
                <Button
                  variant="default"
                  size="md"
                  testID={`genui-card-confirm-${id}`}
                  onPress={() => nextCtx.submitEvent(id, str(confirm?.label, "Continue"), "confirm")}
                >
                  {str(confirm?.label, "Continue")}
                </Button>
              </If>
            </View>
          </If>
        </View>
      );
    }
    case "Box": {
      const width = typeof p.width === "number" || typeof p.width === "string" ? p.width : undefined;
      const height = typeof p.height === "number" || typeof p.height === "string" ? p.height : undefined;
      const radius = boxRadius(p.radius);
      const background = backgroundStyle(p.background);
      const gap = Math.min(8, Math.max(0, numberOr(p.gap, 3))) * 4;
      const style = {
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(radius !== undefined ? { borderRadius: radius } : {}),
        ...(background ?? {}),
      };
      return (
        <View
          class={cx(nextCtx.framed ? "gap-2" : "gap-2 rounded-(--radius-container) bg-surface0 p-3")}
          style={{ ...style, gap } as StyleProp<ViewStyle>}
          testID={`genui-box-${id}`}
        >
          {renderChildren(nextCtx, element.children)}
        </View>
      );
    }
    case "Col": {
      const gap = Math.min(8, Math.max(0, numberOr(p.gap, 3))) * 4;
      const align = str(p.align) === "center" ? "items-center" : str(p.align) === "end" ? "items-end" : "items-stretch";
      return (
        <View class={cx("flex-col", align)} style={{ gap }} testID={`genui-col-${id}`}>
          {renderChildren(nextCtx, element.children)}
        </View>
      );
    }
    case "Row": {
      const gap = Math.min(8, Math.max(0, numberOr(p.gap, 3))) * 4;
      const align = str(p.align) === "start" ? "items-start" : str(p.align) === "end" ? "items-end" : "items-center";
      const justify =
        str(p.justify) === "center"
          ? "justify-center"
          : str(p.justify) === "end"
            ? "justify-end"
            : str(p.justify) === "between"
              ? "justify-between"
              : "justify-start";
      return (
        <View class={cx("flex-row flex-wrap", align, justify)} style={{ gap }} testID={`genui-row-${id}`}>
          {renderChildren(nextCtx, element.children)}
        </View>
      );
    }
    case "Form": {
      const gap = Math.min(8, Math.max(0, numberOr(p.gap, 3))) * 4;
      const formCtx: RenderCtx = { ...nextCtx, insideForm: true, formId: id };
      const children = element.children ?? [];
      const isAction = (childId: string) => ctx.spec.elements[childId]?.type === "Button";
      return (
        <View class="gap-3" style={{ gap }} testID={`genui-form-${id}`}>
          {renderChildren(formCtx, children.filter((childId) => !isAction(childId)))}
          <If when={children.some(isAction)}>
            <View class="flex-row flex-wrap justify-end gap-2">
              {renderChildren(
                formCtx,
                children.filter(isAction),
              )}
            </View>
          </If>
        </View>
      );
    }
    case "Button": {
      const label = str(p.label ?? p.text, "Continue");
      const style = str(p.buttonStyle ?? p.variant, "primary");
      const variant =
        style === "primary" || style === "default"
          ? "default"
          : style === "secondary"
            ? "secondary"
            : style === "ghost"
              ? "ghost"
              : style === "danger" || style === "destructive"
                ? "destructive"
                : "outline";
      const pressActions = actionsFor(ctx, id, "press");
      const hasSend = pressActions.some((action) => actionKind(action) === "sendMessage");
      const disabled = () => p.disabled === true || (hasSend && ctx.locked());
      const submit = p.submit === true || (ctx.insideForm && pressActions.length === 0);
      return (
        <Button
          variant={variant}
          size="md"
          disabled={disabled()}
          class={p.block === true ? "w-full" : undefined}
          testID={`genui-btn-${id}`}
          onPress={() => {
            if (disabled()) return;
            if (submit && ctx.formId) ctx.submitEvent(ctx.formId, label, "submit");
            else fireEvent(ctx, id, label, "press");
          }}
        >
          {label}
        </Button>
      );
    }
    case "Input": {
      const path = fieldPath(id, element);
      const val = () => str(ctx.state.get(path) ?? p.defaultValue ?? p.value);
      const inputType = str(p.inputType, "text");
      const multiline = inputType === "text" && p.multiline === true;
      const submit = () => {
        const text = val();
        // What it was submitted with is shown and may be sent: a password goes by its field's name instead.
        if (!ctx.insideForm && text.trim()) fireEvent(ctx, id, inputType === "password" ? str(p.label ?? p.placeholder, "Password") : text, "submit");
      };
      const focused = signal(false);
      // Enter is a line break in a multiline input, which keeps its keys: Mod+Enter submits it while it has the focus.
      if (multiline && !ctx.insideForm)
        effect(() => {
          if (focused()) return keymap.bind("mod+enter", submit, { when: "always", overFocused: true });
        });
      return (
        <View class="gap-1" onFocusIn={() => focused.set(true)} onFocusOut={() => focused.set(false)}>
          <If when={Boolean(p.label)}>
            <UiText size="sm" weight="medium">
              {str(p.label)}
            </UiText>
          </If>
          <TextField
            value={val()}
            onChange={(value) => ctx.state.set(path, value)}
            placeholder={str(p.placeholder)}
            size="md"
            masked={inputType === "password"}
            multiline={multiline}
            onSubmit={submit}
            keyboardType={inputKeyboard(inputType)}
            accessibilityLabel={str(p.label ?? p.placeholder, "Input")}
            testID={`genui-input-${id}`}
          />
        </View>
      );
    }
    case "DatePicker": {
      const path = fieldPath(id, element);
      const inputType = str(p.inputType, "date");
      const placeholder = inputType === "time" ? "HH:mm" : inputType === "datetime" ? "YYYY-MM-DDTHH:mm" : "YYYY-MM-DD";
      const val = () => str(ctx.state.get(path) ?? p.value);
      return (
        <View class="gap-1">
          <If when={Boolean(p.label)}>
            <UiText size="sm" weight="medium">
              {str(p.label)}
            </UiText>
          </If>
          <TextField
            value={val()}
            onChange={(value) => {
              ctx.state.set(path, value);
              fireEvent(ctx, id, str(p.label, placeholder), "change");
            }}
            placeholder={placeholder}
            size="md"
            accessibilityLabel={str(p.label, "Date")}
            testID={`genui-date-${id}`}
          />
        </View>
      );
    }
    case "Select": {
      const path = fieldPath(id, element);
      const rawOptions = Array.isArray(p.options) ? p.options : [];
      const options: SelectOption[] = rawOptions.map((option) => {
        if (typeof option === "string") return { value: option, label: option };
        const rec = recordOf(option);
        const value = str(rec.value, str(rec.label));
        return { value, label: str(rec.label, value), ...(rec.description ? { description: str(rec.description) } : {}) };
      });
      const val = () => str(ctx.state.get(path) ?? p.defaultValue ?? p.value) || null;
      return (
        <View class="gap-1">
          <If when={Boolean(p.label)}>
            <UiText size="sm" weight="medium">
              {str(p.label)}
            </UiText>
          </If>
          <Select
            options={options}
            value={val()}
            onChange={(value) => {
              ctx.state.set(path, value);
              fireEvent(ctx, id, str(p.label, value), "change");
            }}
            placeholder={str(p.placeholder)}
            accessibilityLabel={str(p.label, "Select")}
            testID={`genui-select-${id}`}
          />
        </View>
      );
    }
    case "Slider": {
      const path = fieldPath(id, element);
      const min = numberOr(p.min, 0);
      const max = numberOr(p.max, 100);
      const val = () => numberOr(ctx.state.get(path) ?? p.defaultValue ?? p.value, min);
      return (
        <View class="gap-1">
          <View class="flex-row items-center justify-between">
            <UiText size="sm" color="foreground-muted">
              {str(p.label, "Value")}
            </UiText>
            <UiText size="sm" weight="medium">
              {`${val()}${str(p.unit)}`}
            </UiText>
          </View>
          <Slider
            value={val()}
            min={min}
            max={max}
            step={numberOr(p.step, 1)}
            accessibilityLabel={str(p.label, "Slider")}
            testID={`genui-slider-${id}`}
            class="h-6 w-full"
            // The padding is half a thumb, so the thumb stays inside at both ends.
            trackClass="h-6 justify-center px-2"
            indicatorClass="h-1.5 rounded-(--radius-round) bg-surface3"
            rangeClass="rounded-(--radius-round) bg-accent"
            thumbClass="size-4 rounded-(--radius-round) bg-accent focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1"
            onChange={(event: { value: number | number[] }) => {
              const value = typeof event.value === "number" ? event.value : event.value[0];
              ctx.state.set(path, value);
            }}
          />
        </View>
      );
    }
    case "Checkbox": {
      const path = checklistPath(id, element);
      const shared = !ctx.insideForm && p.variant !== "switch";
      const key = checklistKey(path, ctx.spec.state);
      const local = () => {
        const value = ctx.state.get(path);
        return typeof value === "boolean" ? value : p.defaultChecked === true || p.checked === true;
      };
      const checked = () => {
        if (shared) {
          const ticked = ctx.getTick(key);
          if (typeof ticked === "boolean") return ticked;
        }
        return local();
      };
      const toggle = (next: boolean) => {
        // Shared ticks show through the optimistic override and only the message annotation keeps
        // them: writing the local store too would hide a rolled-back refusal.
        if (shared) ctx.toggleChecklist(id, path, next);
        else ctx.state.set(path, next);
        fireEvent(ctx, id, str(p.label ?? p.text), "change");
      };
      if (p.variant === "switch") {
        return (
          <Switch
            checked={checked()}
            accessibilityLabel={str(p.label ?? p.text, "Switch")}
            testID={`genui-check-${id}`}
            onChange={(next) => toggle(next)}
          >
            <UiText size="base">{str(p.label ?? p.text)}</UiText>
          </Switch>
        );
      }
      return (
        <Pressable
          highlight="surface2"
          class="min-h-11 flex-row items-center gap-2 rounded-(--radius-control) px-2 py-1.5"
          selected={checked()}
          role="checkbox"
          accessibilityLabel={str(p.label ?? p.text)}
          accessibilityState={{ checked: checked() }}
          testID={`genui-check-${id}`}
          onPress={() => toggle(!checked())}
        >
          <RadioIndicator kind="checkbox" checked={checked()} />
          <UiText size="base" class="min-w-0 flex-1">
            {str(p.label ?? p.text)}
          </UiText>
        </Pressable>
      );
    }
    case "CheckboxGroup": {
      const path = checklistPath(id, element);
      const shared = !ctx.insideForm;
      const options = optionValues(p.options);
      const initial = () => {
        const local = ctx.state.get(path);
        if (Array.isArray(local)) return local.map(String);
        return stringList(p.defaultValue ?? p.value);
      };
      const isChecked = (value: string) => {
        if (shared) {
          const ticked = ctx.getTick(checklistKey(path, ctx.spec.state, value));
          if (typeof ticked === "boolean") return ticked;
        }
        return initial().includes(value);
      };
      const toggle = (value: string, next: boolean) => {
        if (shared) {
          ctx.toggleChecklist(id, path, next, value);
        } else {
          const current = initial();
          const updated = next ? [...new Set([...current, value])] : current.filter((entry) => entry !== value);
          ctx.state.set(path, updated);
        }
        fireEvent(ctx, id, str(p.label, value), "change");
      };
      const count = () => options.filter((option) => isChecked(option.value)).length;
      return (
        <View class="gap-1" testID={`genui-checkgroup-${id}`}>
          <If when={Boolean(p.label)}>
            <UiText size="sm" weight="medium" color="foreground-muted">
              {str(p.label)}
            </UiText>
          </If>
          <If when={p.progress === true && options.length > 0}>
            <View class="gap-1">
              <UiText size="sm" color="foreground-muted" testID={`genui-checkgroup-progress-${id}`}>
                {`${count()} of ${options.length}`}
              </UiText>
              <View class="h-1.5 w-full overflow-hidden rounded-(--radius-round) bg-surface3">
                <View
                  class="h-full rounded-(--radius-round) bg-accent"
                  style={{ width: `${options.length ? Math.round((count() / options.length) * 100) : 0}%` }}
                />
              </View>
            </View>
          </If>
          <Each of={options} key={(option) => option.value}>
            {(option) => (
              <Pressable
                highlight="surface2"
                class="min-h-11 flex-row items-center gap-2 rounded-(--radius-control) px-2 py-1.5"
                selected={isChecked(option().value)}
                role="checkbox"
                accessibilityLabel={option().label}
                accessibilityState={{ checked: isChecked(option().value) }}
                testID={`genui-checkgroup-${id}-${option().value}`}
                onPress={() => toggle(option().value, !isChecked(option().value))}
              >
                <RadioIndicator kind="checkbox" checked={isChecked(option().value)} />
                <UiText size="base" class="min-w-0 flex-1">
                  {option().label}
                </UiText>
              </Pressable>
            )}
          </Each>
        </View>
      );
    }
    case "RadioGroup": {
      const path = fieldPath(id, element);
      const options = optionValues(p.options);
      const selected = () => str(ctx.state.get(path) ?? p.defaultValue ?? p.value);
      return (
        <View class="gap-1" testID={`genui-radio-${id}`} role="radiogroup" accessibilityLabel={str(p.label, "Choose one")}>
          <If when={Boolean(p.label)}>
            <UiText size="sm" weight="medium" color="foreground-muted">
              {str(p.label)}
            </UiText>
          </If>
          <Each of={options} key={(option) => option.value}>
            {(option) => (
              <Pressable
                highlight="surface2"
                class="min-h-11 flex-row items-center gap-2 rounded-(--radius-control) px-2 py-1.5"
                selected={selected() === option().value}
                role="radio"
                accessibilityLabel={option().label}
                accessibilityState={{ checked: selected() === option().value }}
                testID={`genui-radio-${id}-${option().value}`}
                onPress={() => {
                  ctx.state.set(path, option().value);
                  fireEvent(ctx, id, option().label, "change");
                }}
              >
                <RadioIndicator checked={selected() === option().value} />
                <UiText size="base" class="min-w-0 flex-1">
                  {option().label}
                </UiText>
              </Pressable>
            )}
          </Each>
        </View>
      );
    }
    case "Tabs": {
      const rawTabs: unknown[] = Array.isArray(p.tabs) ? p.tabs : [];
      const children = element.children ?? [];
      const count = Math.max(rawTabs.length, children.length);
      const labels = Array.from({ length: count }, (_, index) => {
        const tab = rawTabs[index];
        if (typeof tab === "string" || typeof tab === "number") return String(tab);
        const record = recordOf(tab);
        return str(record.label ?? record.id, `Tab ${index + 1}`);
      });
      const active = signal(0);
      return (
        <View class="gap-2" testID={`genui-tabs-${id}`}>
          <Scroll horizontal class="w-full" scrollbar={false}>
            <View class="flex-row gap-1 border-b border-border pb-1" role="tablist" accessibilityLabel={str(p.label, "Tabs")}>
              <Each of={labels} key={(_label, index) => String(index)}>
                {(label, index) => {
                  const selected = () => active() === index();
                  return (
                    <Pressable
                      class={cx("min-h-11 justify-center rounded-(--radius-control) px-3", selected() && "bg-surface2")}
                      selected={selected()}
                      role="tab"
                      accessibilityLabel={label()}
                      accessibilityState={{ selected: selected() }}
                      testID={`genui-tab-${id}-${index()}`}
                      onPress={() => active.set(index())}
                    >
                      <UiText size="base" weight={selected() ? "semibold" : "normal"}>
                        {label()}
                      </UiText>
                    </Pressable>
                  );
                }}
              </Each>
            </View>
          </Scroll>
          <Each of={children} key={(_childId, index) => String(index)}>
            {(childId, index) => (
              <If when={active() === index()}>{renderElement(nextCtx, childId())}</If>
            )}
          </Each>
        </View>
      );
    }
    case "ListView":
      return (
        <View class="gap-1" testID={`genui-list-${id}`}>
          {renderChildren(nextCtx, element.children)}
        </View>
      );
    case "ListViewItem": {
      const label = str(p.title ?? p.label ?? p.text);
      const subtitle = str(p.subtitle ?? p.description);
      const trailing = str(p.trailing ?? p.meta);
      const actions = actionsFor(ctx, id, "press");
      const content = (
        <>
          <View class="min-w-0 flex-1 gap-0.5">
            <UiText size="base" weight="medium">
              {label}
            </UiText>
            <If when={subtitle !== ""}>
              <UiText size="sm" color="foreground-muted">
                {subtitle}
              </UiText>
            </If>
          </View>
          <If when={trailing !== ""}>
            <UiText size="sm" color="foreground-muted">
              {trailing}
            </UiText>
          </If>
          {renderChildren(nextCtx, element.children)}
        </>
      );
      if (actions.length === 0)
        return (
          <View class="min-h-11 flex-row items-center justify-between gap-2 border-b border-border px-1 py-2" testID={`genui-listitem-${id}`}>
            {content}
          </View>
        );
      return (
        <Pressable
          highlight="surface2"
          class="min-h-11 flex-row items-center justify-between gap-2 rounded-(--radius-control) border-b border-border px-2 py-2"
          testID={`genui-listitem-${id}`}
          accessibilityLabel={label}
          onPress={() => fireEvent(ctx, id, label, "press")}
        >
          {content}
        </Pressable>
      );
    }
    case "Steps": {
      const steps = records(p.steps);
      return (
        <View class="gap-2" testID={`genui-steps-${id}`}>
          <Each of={steps} key={(_step, index) => String(index)}>
            {(step, index) => (
              <View class="flex-row items-start gap-2">
                <View class="size-6 items-center justify-center rounded-(--radius-control) bg-surface2">
                  <UiText size="sm" weight="semibold" color="foreground-muted">
                    {String(index() + 1)}
                  </UiText>
                </View>
                <View class="min-w-0 flex-1 gap-0.5">
                  <UiText size="base" weight="medium">
                    {str(step().title, `Step ${index() + 1}`)}
                  </UiText>
                  <If when={Boolean(step().description ?? step().detail)}>
                    <UiText size="sm" color="foreground-muted">
                      {str(step().description ?? step().detail)}
                    </UiText>
                  </If>
                </View>
              </View>
            )}
          </Each>
        </View>
      );
    }
    case "Timeline": {
      const events = records(p.items ?? p.events);
      return (
        <View class="gap-2 border-l-2 border-border pl-3" testID={`genui-timeline-${id}`}>
          <Each of={events} key={(_event, index) => String(index)}>
            {(event) => (
              <View class="gap-0.5">
                <View class="flex-row items-center justify-between gap-2">
                  <UiText size="base" weight="medium" class="min-w-0 flex-1">
                    {str(event().title ?? event().label)}
                  </UiText>
                  <If when={Boolean(event().time ?? event().date ?? event().at)}>
                    <UiText size="sm" color="foreground-muted">
                      {str(event().time ?? event().date ?? event().at)}
                    </UiText>
                  </If>
                </View>
                <If when={Boolean(event().description ?? event().detail)}>
                  <UiText size="sm" color="foreground-muted">
                    {str(event().description ?? event().detail)}
                  </UiText>
                </If>
              </View>
            )}
          </Each>
        </View>
      );
    }
    case "Table": {
      const rawColumns = Array.isArray(p.columns) ? p.columns : [];
      const columns = rawColumns.map((column, index) => {
        if (typeof column === "string") return { key: column, label: column, column: { label: column } as Record<string, unknown> };
        const rec = recordOf(column);
        const label = str(rec.label ?? rec.key, `${index + 1}`);
        return { key: str(rec.key ?? rec.label, label), label, column: rec };
      });
      const rows = Array.isArray(p.rows) ? p.rows : [];
      const cellsOf = (row: unknown): string[] =>
        Array.isArray(row)
          ? row.map((cell, index) => formatCell(cell, columns[index]?.column ?? {}))
          : columns.map((col) => {
              const rec = recordOf(row);
              return formatCell(rec[col.key] ?? rec[col.label], col.column);
            });
      return (
        <Scroll horizontal class="w-full" testID="genui-table">
          <View>
            <If when={columns.length > 0}>
              <View class="flex-row border-b border-border-accent">
                <Each of={columns} key={(column) => column.key}>
                  {(column) => (
                    <View class="min-w-24 py-2 pr-4">
                      <UiText size="sm" weight="medium" color="foreground-muted">
                        {column().label}
                      </UiText>
                    </View>
                  )}
                </Each>
              </View>
            </If>
            <Each of={rows} key={(_row, index) => String(index)}>
              {(row, index) => (
                <View class="flex-row border-b border-border-accent" testID={`genui-table-row-${index()}`}>
                  <Each of={cellsOf(row())} key={(_cell, cellIndex) => String(cellIndex)}>
                    {(cell, cellIndex) => (
                      <View class="min-w-24 py-2 pr-4">
                        <UiText size="base" weight={cellIndex() === 0 ? "medium" : "normal"}>
                          {cell()}
                        </UiText>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      );
    }
    case "Carousel":
      return (
        <Scroll horizontal class="w-full" accessibilityLabel={str(p.label, "Carousel")} testID={`genui-carousel-${id}`}>
          <View class="flex-row gap-3">{renderChildren(nextCtx, element.children)}</View>
        </Scroll>
      );
    default:
      return <View class="gap-2">{renderChildren(nextCtx, element.children)}</View>;
  }
}

export interface RenderSpecCardProps {
  title: string;
  spec: GenuiSpec;
  sessionId: string;
  partId: string;
  messageId?: string;
  /** The message metadata signal read (ticks live under metadata.trustme.ticks). */
  metadata: () => Readonly<Record<string, unknown>> | undefined;
  onSendMessage: (text: string) => Promise<void>;
  onTick: (input: GenuiTickInput) => Promise<boolean>;
}

/** One render_spec call's card. Renders the spec it replays; ticks and decisions go through callbacks. */
export function RenderSpecCard(props: RenderSpecCardProps): JSX.Element {
  const state = createSpecStateStore(props.spec.state);
  const tickMap = () => partTicks(props.sessionId, props.partId, props.metadata());
  const getTick = (key: string) => tickMap()[key];
  const winner = () => actionWinner(props.sessionId, props.partId);
  const locked = () => winner() !== undefined;

  const sendMessage = (elementId: string, label: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (!claimAction(props.sessionId, props.partId, label)) return;
    void props.onSendMessage(trimmed).catch((error: unknown) => {
      releaseAction(props.sessionId, props.partId);
      toast.error(error instanceof Error ? error.message : "Could not send that.");
    });
  };
  const toggleChecklist = (elementId: string, path: string, checked: boolean, item?: string) => {
    const key = checklistKey(path, props.spec.state, item);
    void props.onTick({ sessionId: props.sessionId, partId: props.partId, key, checked }).then((ok) => {
      if (!ok) toast.error("Could not save that tick.");
    });
  };
  const submitEvent = (elementId: string, label: string, event: string) => {
    if (event === "submit") {
      const element = props.spec.elements[elementId];
      const values = collectFormValues(props.spec, state, element?.children ?? []);
      const actions = actionsFor(baseCtx, elementId, event);
      if (actions.length) {
        runActions(baseCtx, elementId, label, actions);
        return;
      }
      if (Object.keys(values).length > 0) state.set("/__lastSubmit", values);
      return;
    }
    fireEvent(baseCtx, elementId, label, event);
  };
  const baseCtx: RenderCtx = {
    spec: props.spec,
    title: props.title,
    sessionId: props.sessionId,
    partId: props.partId,
    state,
    insideForm: false,
    formId: undefined,
    framed: false,
    depth: 0,
    getTick,
    toggleChecklist,
    sendMessage,
    submitEvent,
    locked,
  };
  const hasRoot = () => {
    const root = props.spec.root;
    return typeof root === "string" && Object.hasOwn(props.spec.elements, root);
  };
  return (
    <View class="my-2 gap-1.5" testID={`genui-spec-${props.partId}`}>
      <If when={hasRoot()} else={<UiText size="sm" color="foreground-muted">This card has no content.</UiText>}>
        {renderElement(baseCtx, props.spec.root)}
      </If>
      <If when={locked()}>
        <UiText size="sm" color="foreground-muted" testID={`genui-winner-${props.partId}`}>
          {`Chosen: ${winner()?.label ?? ""}`}
        </UiText>
      </If>
    </View>
  );
}
