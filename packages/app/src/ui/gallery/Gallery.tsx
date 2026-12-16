// The UI gallery: every src/ui control, variant and state, one section at a time.
// Run it: `nsh run src/ui/gallery/entry.tsx`; tests: Gallery.test.tsx.
import { type JSX, Scroll, signal, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Alert } from "../controls/alert";
import { Button, type ButtonSize, type ButtonVariant } from "../controls/button";
import { IconButton } from "../controls/icon-button";
import { Kbd } from "../controls/kbd";
import { cx } from "../controls/shared";
import { Spinner, SyncedLoader } from "../controls/spinner";
import {
  STATUS_BUCKET_ORDER,
  STATUS_PRESENTATION,
  StatusBadge,
  type StatusBadgeVariant,
  StatusDot,
  StatusGlyph,
  StatusIndicator,
  StatusRing,
} from "../controls/status";
import { Switch } from "../controls/toggles";
import { TooltipContent } from "../controls/tooltip";
import { Icon, LUCIDE_ICON_NAMES, CUSTOM_ICON_NAMES } from "../icons/Icon";
import { type TextSize, UiText } from "../text";
import { ToastHost } from "../controls/toast";
import { Select } from "../controls/select";
import { appearanceSettings, updateAppearance } from "../appearance/store";
import { SHADOW_CLASS, SHADOW_ELEVATION, THEME_OPTIONS, type ThemePreference } from "../tokens";
import { DEFAULT_MONO_FONT_STACK, DEFAULT_UI_FONT_STACK } from "../appearance/fonts";
import { Caption, Row, Section } from "./parts";
import { FieldsPage, SelectsPage } from "./pages-forms";
import { MenusPage, OverlaysPage } from "./pages-overlays";
import { IdentityPage, SettingsPage, TabsPage } from "./pages-surfaces";
import { CodeMediaPage, PressablesPage } from "./pages-new";
import { SidebarKitPage } from "./pages-sidebar";
import { TimelineKitPage } from "./pages-timeline";
import { ComposerKitPage } from "./pages-composer";
import { SettingsFieldsPage } from "./pages-settings-fields";
import { PickerKitPage } from "./pages-pickers";
import { HostsKitPage } from "./pages-hosts";
import { LightboxKitPage } from "./pages-lightbox";
import { MobilePage } from "./pages-mobile";

const VARIANTS: ButtonVariant[] = ["default", "secondary", "outline", "ghost", "destructive"];
const SIZES: ButtonSize[] = ["xs", "sm", "md"];

function ButtonsPage() {
  return (
    <View class="gap-6">
      <Section title="Button: variants × sizes">
        <Each of={SIZES}>
          {(size) => (
            <Row>
              <View class="w-8">
                <Caption>{size()}</Caption>
              </View>
              <Each of={VARIANTS}>
                {(variant) => (
                  <Button variant={variant()} size={size()} leftIcon="plus" testID={`btn-${variant()}-${size()}`}>
                    {variant()}
                  </Button>
                )}
              </Each>
            </Row>
          )}
        </Each>
      </Section>
      <Section title="Button: states">
        <Row>
          <Button variant="default" disabled>
            Disabled
          </Button>
          <Button variant="secondary" loading>
            Loading
          </Button>
          <Button variant="outline" trailing={<Kbd keys={["mod", "Enter"]} />}>
            With shortcut
          </Button>
          <Button variant="ghost" leftIcon="settings">
            Ghost icon
          </Button>
        </Row>
      </Section>
      <Section title="IconButton">
        <Row>
          <IconButton icon="sidebar" accessibilityLabel="Toggle sidebar" tooltip="Toggle sidebar" shortcut={["mod", "b"]} testID="iconbtn-sidebar" />
          <IconButton icon="search" accessibilityLabel="Search" />
          <IconButton icon="dots" accessibilityLabel="More" active />
          <IconButton icon="trash" accessibilityLabel="Delete" disabled />
          <IconButton icon="x" size="small" strokeWidth={2.2} accessibilityLabel="Close" />
          <IconButton icon="plus" size="small" round strokeWidth={2.4} accessibilityLabel="Add" />
        </Row>
      </Section>
      <Section title="Tooltip and Kbd">
        <Row>
          <View
            class="rounded-(--radius-small) border border-border px-2 py-1"
            testID="tooltip-trigger"
            tooltip={<TooltipContent label="Open command center" keys={["mod", "k"]} />}
          >
            <UiText size="sm">Hover me</UiText>
          </View>
          <Kbd keys={["mod", "shift", "p"]} />
          <Kbd chord={[["mod", "k"], ["mod", "s"]]} />
          <Kbd keys={["Esc"]} />
          <Kbd keys={["Enter"]} />
        </Row>
      </Section>
    </View>
  );
}

const TEXT_SIZES: TextSize[] = ["sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "content", "code"];

function TypographyPage() {
  return (
    <View class="gap-6">
      <Section title="Text sizes (text-size-* tokens)">
        <Each of={TEXT_SIZES}>
          {(size) => (
            <Row>
              <View class="w-16">
                <Caption>{size()}</Caption>
              </View>
              <UiText size={size()} mono={size() === "code"}>
                The quick brown fox jumps over the lazy dog
              </UiText>
            </Row>
          )}
        </Each>
      </Section>
      <Section title="Colors">
        <Row>
          <UiText color="foreground">foreground</UiText>
          <UiText color="foreground-muted">foreground-muted</UiText>
          <UiText color="accent">accent</UiText>
          <UiText color="destructive">destructive</UiText>
        </Row>
        <Row>
          <UiText weight="normal">normal</UiText>
          <UiText weight="medium">medium</UiText>
          <UiText weight="semibold">semibold</UiText>
          <UiText weight="bold">bold</UiText>
        </Row>
      </Section>
      <Section title="This platform's default stacks (font-stacks.web / .ios / Android) and shadows (elevation on Android)">
        <Row>
          <UiText testID="gallery-ui-sample">{`UI: ${DEFAULT_UI_FONT_STACK.split(",")[0]}`}</UiText>
          <UiText mono testID="gallery-mono-sample">{`Code: ${DEFAULT_MONO_FONT_STACK.split(",")[0]}`}</UiText>
        </Row>
        <Row>
          <Each of={["sm", "md", "lg"] as const}>
            {(level) => (
              <View
                class={cx("size-16 items-center justify-center rounded-(--radius-control) bg-surface2", SHADOW_CLASS[level()])}
                android={{ elevation: SHADOW_ELEVATION[level()] }}
                testID={`gallery-shadow-${level()}`}
              >
                <Caption>{level()}</Caption>
              </View>
            )}
          </Each>
        </Row>
      </Section>
      <Section title="Surfaces (theme presets, mixed from each palette)">
        <Row>
          <View class="w-[240px]">
            <Select
              options={THEME_OPTIONS.map((option) => ({ value: option.name, label: option.label, testID: `gallery-theme-${option.name}` }))}
              value={appearanceSettings().theme}
              onChange={(value) => updateAppearance({ theme: value as ThemePreference })}
              accessibilityLabel="Theme"
              testID="gallery-theme"
            />
          </View>
        </Row>
        <Row>
          <Each of={["surface0", "surface1", "surface2", "surface3", "surface4", "surface-sidebar", "surface-well", "accent", "border", "border-accent"] as const}>
            {(name) => (
              <View class="items-center gap-1">
                <View class={`size-12 rounded-(--radius-control) border border-border bg-${name()}`} />
                <Caption>{name()}</Caption>
              </View>
            )}
          </Each>
        </Row>
      </Section>
    </View>
  );
}

function IconsPage() {
  return (
    <View class="gap-6">
      <Section title={`Lucide 1.83.0 (${LUCIDE_ICON_NAMES.length}), stroke 1.7, 16 pt`}>
        <View class="flex-row flex-wrap gap-1">
          <Each of={LUCIDE_ICON_NAMES}>
            {(name) => (
              <View class="size-7 items-center justify-center rounded-(--radius-small)" tooltip={<TooltipContent label={name()} />}>
                <Icon name={name()} size="md" color="foreground" />
              </View>
            )}
          </Each>
        </View>
      </Section>
      <Section title="Sizes, colors, stroke exceptions, custom marks">
        <Row>
          <Icon name="folder" size="xs" />
          <Icon name="folder" size="sm" />
          <Icon name="folder" size="md" />
          <Icon name="folder" size="lg" />
          <Icon name="folder" size="lg" strokeWidth={2.2} />
          <Icon name="plus" size="lg" strokeWidth={2.4} />
          <Icon name="chevron-right" size={13} strokeWidth={2} />
          <Icon name="circle-check" color="status-success" />
          <Icon name="circle-x" color="destructive" />
          <Icon name="triangle-alert" color="palette-amber-500" />
          <Each of={CUSTOM_ICON_NAMES}>{(name) => <Icon name={name()} size="lg" />}</Each>
        </Row>
      </Section>
    </View>
  );
}

const BADGES: StatusBadgeVariant[] = ["success", "warning", "error", "muted", "idle", "running", "waiting"];

function StatusPage() {
  return (
    <View class="gap-6">
      <Section title="StatusBadge (xs, sm)">
        <Row>
          <Each of={BADGES}>{(v) => <StatusBadge label={v()} variant={v()} />}</Each>
        </Row>
        <Row>
          <Each of={BADGES}>{(v) => <StatusBadge label={v()} variant={v()} />}</Each>
        </Row>
      </Section>
      <Section title="Buckets: glyph, indicator, label">
        <Each of={STATUS_BUCKET_ORDER}>
          {(b) => (
            <Row>
              <StatusGlyph bucket={b()} />
              <View class="w-4 items-center">
                <StatusIndicator bucket={b()} />
              </View>
              <StatusBadge label={STATUS_PRESENTATION[b()].label} variant={STATUS_PRESENTATION[b()].badge} />
            </Row>
          )}
        </Each>
      </Section>
      <Section title="Dots, ring, spinners">
        <Row>
          <StatusDot color="status-dot-success" />
          <StatusDot color="status-dot-danger" />
          <StatusDot color="status-dot-warning" />
          <StatusDot color="status-dot-running" size={8} />
          <StatusRing backdrop="surface1" />
          <Spinner />
          <Spinner size="large" color="accent" />
          <SyncedLoader />
          <SyncedLoader size={16} color="foreground-muted" />
        </Row>
      </Section>
    </View>
  );
}

function FeedbackPage() {
  return (
    <View class="gap-4">
      <Alert title="Default alert" description="A neutral message with a description." />
      <Alert variant="info" title="Info" description="The daemon restarted." />
      <Alert variant="success" title="Connected" description="The host is reachable." size="sm" />
      <Alert variant="warning" title="Usage limited" description="Requests resume in 2 hours.">
        <Button size="sm" variant="outline">
          Details
        </Button>
      </Alert>
      <Alert variant="error" title="Failed to connect" description="Connection refused." />
      <Alert variant="info" description="Only a description, no title." />
    </View>
  );
}

function TogglesPage() {
  const on = signal(true);
  const off = signal(false);
  return (
    <View class="gap-6">
      <Section title="Switch">
        <Row>
          <Switch checked={on()} onChange={on.set} accessibilityLabel="Switch on" testID="switch-on" />
          <Switch checked={off()} onChange={off.set} accessibilityLabel="Switch off" testID="switch-off" />
          <Switch checked disabled accessibilityLabel="Disabled on" />
          <Switch checked={false} disabled accessibilityLabel="Disabled off" />
        </Row>
      </Section>
    </View>
  );
}

export interface GallerySection {
  id: string;
  title: string;
  render: () => JSX.Element;
}

export const GALLERY_SECTIONS: GallerySection[] = [
  { id: "typography", title: "Typography", render: () => <TypographyPage /> },
  { id: "icons", title: "Icons", render: () => <IconsPage /> },
  { id: "buttons", title: "Buttons", render: () => <ButtonsPage /> },
  { id: "status", title: "Status", render: () => <StatusPage /> },
  { id: "feedback", title: "Alerts", render: () => <FeedbackPage /> },
  { id: "toggles", title: "Toggles", render: () => <TogglesPage /> },
  { id: "fields", title: "Fields", render: () => <FieldsPage /> },
  { id: "selects", title: "Selects", render: () => <SelectsPage /> },
  { id: "menus", title: "Menus", render: () => <MenusPage /> },
  { id: "overlays", title: "Overlays", render: () => <OverlaysPage /> },
  { id: "tabs", title: "Tabs", render: () => <TabsPage /> },
  { id: "settings", title: "Settings", render: () => <SettingsPage /> },
  { id: "identity", title: "Identity and layout", render: () => <IdentityPage /> },
  { id: "pressables", title: "Pressables", render: () => <PressablesPage /> },
  { id: "code-media", title: "Zoomable media", render: () => <CodeMediaPage /> },
  { id: "sidebar-kit", title: "Inline edit and pages", render: () => <SidebarKitPage /> },
  { id: "timeline-kit", title: "Highlight, diffs and radios", render: () => <TimelineKitPage /> },
  { id: "composer-kit", title: "Composer pieces", render: () => <ComposerKitPage /> },
  { id: "settings-fields", title: "Settings fields", render: () => <SettingsFieldsPage /> },
  { id: "picker-kit", title: "Pickers and tooltips", render: () => <PickerKitPage /> },
  { id: "hosts-kit", title: "Hosts, dialogs and text", render: () => <HostsKitPage /> },
  { id: "lightbox-kit", title: "Lightbox, text ranges and focus", render: () => <LightboxKitPage /> },
  { id: "mobile", title: "Mobile", render: () => <MobilePage /> },
];

/** Every control in a sidebar-and-page layout; `initial` picks the first page. */
export function Gallery(props: { initial?: string }) {
  const current = signal(props.initial ?? GALLERY_SECTIONS[0].id);
  return (
    <View class="flex-1 flex-row bg-surface0">
      <View class="w-[220px] gap-0.5 border-r border-border bg-surface-sidebar px-2 pt-12">
        <Each of={GALLERY_SECTIONS}>
          {(s) => (
            <BaseButton
              testID={`nav-${s().id}`}
              accessibilityLabel={s().title}
              selected={current() === s().id}
              class="h-7 justify-center rounded-(--radius-small) px-2 hover:bg-surface-sidebar-hover selected:bg-surface-sidebar-selected"
              onPress={() => current.set(s().id)}
            >
              <UiText size="base">{s().title}</UiText>
            </BaseButton>
          )}
        </Each>
      </View>
      <Scroll class="flex-1" contentClass="p-8 gap-6">
        <Each of={GALLERY_SECTIONS}>
          {(s) => (
            <If when={current() === s().id}>
              <View testID={`page-${s().id}`} class="gap-6">
                <UiText size="2xl" weight="semibold">
                  {s().title}
                </UiText>
                {s().render()}
              </View>
            </If>
          )}
        </Each>
      </Scroll>
      <ToastHost topOffset={40} />
    </View>
  );
}