// Gallery pages for the follow-up round: Pressable, the Welcome / BackHeader button variants and the
// zoomable image.
import { signal, View } from "nsh";
import { Button } from "../controls/button";
import { IconButton } from "../controls/icon-button";
import { Pressable } from "../controls/pressable";
import { TOOLTIP_DELAY } from "../controls/tooltip";
import { ZoomableImage } from "../controls/zoomable-image";
import { Icon } from "../icons/Icon";
import { FileIcon } from "../icons/FileIcon";
import { UiText } from "../text";
import { SAMPLE_ART_COLORS as c } from "../tokens";
import { Caption, Row, Section } from "./parts";

const TREE = [
  { id: "src", name: "src", depth: 0, folder: true },
  { id: "app", name: "App.tsx", depth: 1, folder: false },
  { id: "readme", name: "README.md", depth: 1, folder: false },
] as const;

export function PressablesPage() {
  const selected = signal("app");
  const last = signal("none");
  const expanded = signal(false);
  return (
    <View class="gap-6">
      <Section title="Pressable: tree rows (highlight sidebar, selected, group-hover)">
        <View class="w-[320px] rounded-(--radius-legacy-8) border border-border bg-surface-sidebar py-1">
          <Each of={TREE as unknown as { id: string; name: string; depth: number; folder: boolean }[]}>
            {(row) => (
              <Pressable
                highlight="sidebar"
                focusRing="inside"
                selected={selected() === row().id}
                accessibilityLabel={row().name}
                testID={`pressable-${row().id}`}
                class="group flex-row items-center gap-2 py-1.5 pr-2"
                style={{ paddingLeft: 12 + row().depth * 16 }}
                onPress={() => {
                  selected.set(row().id);
                  last.set(row().id);
                }}
              >
                {row().folder ? <Icon name="folder" size={16} color="foreground-muted" /> : <FileIcon fileName={row().name} size={16} />}
                <UiText size="base" class="opacity-[0.76] group-hover:opacity-100">
                  {row().name}
                </UiText>
              </Pressable>
            )}
          </Each>
        </View>
        <Row>
          <Pressable highlight="surface2" class="flex-row items-center gap-2 rounded-(--radius-control) border border-border px-3 py-2" testID="pressable-card" onPress={() => last.set("card")}>
            <Icon name="circle-check" size={16} color="foreground" />
            <UiText>Allow once</UiText>
          </Pressable>
          <Pressable highlight="interaction" class="rounded-(--radius-small) px-2 py-1" expanded={expanded()} testID="pressable-sort" onPress={() => expanded.set(!expanded())}>
            <UiText size="sm" color="foreground-muted">{`Sort: name ${expanded() ? "▴" : "▾"}`}</UiText>
          </Pressable>
          <Caption testID="pressable-last">{`last: ${last()} · sort open: ${expanded() ? "yes" : "no"}`}</Caption>
        </Row>
      </Section>
      <Section title="Button: tile-primary (Welcome) and bare (BackHeader)">
        <View class="w-[420px] gap-3">
          <Button variant="tile-primary" leftIcon="link-2" testID="btn-tile-primary" onPress={() => last.set("direct")}>
            Direct connection
          </Button>
        </View>
        <Row>
          <Button variant="bare" leftIcon="arrow-left" accessibilityLabel="Back" testID="btn-bare-back" onPress={() => last.set("back")} />
          <UiText size="lg" weight="medium">
            Screen title
          </UiText>
        </Row>
      </Section>
      <Section title="IconButton: expanded (aria-expanded), tooltip delay 300; a popup trigger held open">
        <Row>
          <IconButton icon="dots" accessibilityLabel="Options" expanded hasPopup testID="iconbtn-popup-open" />
          <IconButton
            icon="sidebar"
            accessibilityLabel="Toggle sidebar"
            expanded={expanded()}
            tooltip="Toggle sidebar"
            tooltipDelay={TOOLTIP_DELAY.toolbar}
            testID="iconbtn-expanded"
            onPress={() => expanded.set(!expanded())}
          />
          <Caption>{`expanded: ${expanded() ? "true" : "false"}`}</Caption>
        </Row>
      </Section>
    </View>
  );
}

const svg = (body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">${body}</svg>`)}`;
const SAMPLE_IMAGE = svg(
  `<rect width="640" height="400" fill="${c.number}"/><circle cx="200" cy="200" r="120" fill="${c.function}"/>` +
    `<rect x="340" y="80" width="220" height="240" rx="24" fill="${c.class}"/><path d="M0 400 L320 260 L640 400 Z" fill="${c.tag}"/>`,
);

export function CodeMediaPage() {
  return (
    <View class="gap-6">
      <Section title="ZoomableImage (hover for the toolbar)">
        <Row class="items-start">
          <View class="h-[220px] w-[320px] overflow-hidden rounded-(--radius-legacy-8) border border-border bg-surface0">
            <ZoomableImage uri={SAMPLE_IMAGE} accessibilityLabel="Sample image" testID="zoom-image" />
          </View>
        </Row>
      </Section>
    </View>
  );
}
