// What the list shows instead of rows: the loading skeleton, the empty states and the per-host callouts.
import { createMotion, Easing, type AnimatedValue, View, type ViewStyle } from "nsh";
import { Button, Icon, MOTION, type TextWeight, UiText, cx } from "../../../ui";

// ---- skeleton --------------------------------------------------------------------------------

/**
 * The bones' opacity: 0.4 → 0.8 → 0.4, `MOTION.skeletonPulseHalf` each way, as a loop of two
 * `Animated.timing`s (default easing, inOut(ease)) over `[0.4, 0.8]`. One motion
 * drives every bone, so they share a clock. It ignores Reduce Motion, as the built-in pulse it replaces did (keyframe animations play as written).
 */
function skeletonPulse(): AnimatedValue {
  const pulse = createMotion({
    enter: {
      keyframes: { opacity: [0.4, 0.8, 0.4] },
      duration: MOTION.skeletonPulseHalf * 2,
      easing: Easing.inOut(Easing.ease),
      iterations: "infinite",
      ignoreReduceMotion: true,
    },
  });
  return pulse.opacity;
}

function Bone(props: { class?: string; style?: ViewStyle }) {
  return <View class={cx("bg-surface2", props.class)} style={props.style} />;
}

function SkeletonSection(props: { opacity: number; rows: number; pulse: AnimatedValue }) {
  return (
    <View class="mx-2 mb-2" style={{ opacity: props.opacity }}>
      <View style={{ opacity: props.pulse }}>
        <View class="flex-row items-center gap-2 py-2 px-3 my-2">
          <Bone class="rounded-(--radius-legacy-2)" style={{ width: 14, height: 14 }} />
          <Bone class="rounded-(--radius-legacy-4)" style={{ width: 16, height: 16 }} />
          <Bone class="rounded-(--radius-legacy-2)" style={{ width: "45%", height: 12 }} />
        </View>
        <View class="gap-1">
          <Each of={Array.from({ length: props.rows }, (_, index) => index)}>
            {() => (
              <View class="flex-row items-center gap-2 py-2 px-3 ml-1">
                <Bone class="rounded-(--radius-round)" style={{ width: 8, height: 8 }} />
                <Bone class="flex-1 rounded-(--radius-legacy-2)" style={{ height: 12 }} />
                <Bone class="rounded-(--radius-small)" style={{ width: 40, height: 20 }} />
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}

/** Three fading project sections while every host is still connecting or loading. */
export function SidebarListSkeleton() {
  const pulse = skeletonPulse();
  return (
    <View class="pt-2 pb-4" testID="sidebar-agent-list-skeleton" accessibilityLabel="Loading sessions">
      <SkeletonSection opacity={1} rows={3} pulse={pulse} />
      <SkeletonSection opacity={0.7} rows={2} pulse={pulse} />
      <SkeletonSection opacity={0.4} rows={2} pulse={pulse} />
    </View>
  );
}

// ---- empty states ----------------------------------------------------------------------------

function EmptyStateCard(props: {
  title: string;
  description: string;
  action: string;
  icon?: "plus";
  testID: string;
  onAction: () => void;
}) {
  return (
    <View class="mt-3 p-4 border border-border rounded-(--radius-legacy-8)" testID={props.testID}>
      <View class="gap-1">
        <UiText size="sm">{props.title}</UiText>
        <UiText size="sm" color="foreground-muted">
          {props.description}
        </UiText>
      </View>
      <View class="flex-row flex-wrap gap-2 mt-4">
        <Button variant="secondary" size="xs" leftIcon={props.icon} onPress={() => props.onAction()} testID={`${props.testID}-action`}>
          {props.action}
        </Button>
      </View>
    </View>
  );
}

export function SidebarProjectEmptyState(props: { onAddProject: () => void }) {
  return (
    <EmptyStateCard
      title="No projects yet"
      description="Add a project to get started"
      action="Add project"
      icon="plus"
      testID="sidebar-project-empty-state"
      onAction={props.onAddProject}
    />
  );
}

// ---- callout ---------------------------------------------------------------------------------

export interface CalloutAction {
  label: string;
  onPress: () => void;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  testID?: string;
}

/**
 * A card under the list: a host's problem, or a callout a feature showed through
 * the shell's registry. Title and X, muted lines, at most two actions.
 */
export function SidebarCallout(props: {
  title: string;
  /** The title's weight, when it names a host or folder: `book` (450), like the sidebar rows' names. */
  titleWeight?: TextWeight;
  description?: string | readonly string[];
  actions?: readonly CalloutAction[];
  onDismiss?: () => void;
  testID?: string;
}) {
  const lines = () => (props.description === undefined ? [] : typeof props.description === "string" ? [props.description] : [...props.description]);
  const actions = () => (props.actions ?? []).slice(0, 2);
  return (
    <View
      class={cx("w-full py-3 px-4 border-t gap-2 border-border")}
      testID={props.testID}
      role="alert"
    >
      <View class="flex-row items-start gap-2">
        <UiText size="base" weight={props.titleWeight} class="flex-1" numberOfLines={2}>
          {props.title}
        </UiText>
        <If when={props.onDismiss}>
          {(dismiss) => (
            <View
              role="button"
              focusable
              accessibilityLabel="Dismiss"
              testID={props.testID ? `${props.testID}-dismiss` : undefined}
              hitSlop={8}
              class="group size-3.5 items-center justify-center"
              onPress={() => dismiss()()}
            >
              <Icon name="x" size={14} color="foreground-muted" hoverColor="foreground" />
            </View>
          )}
        </If>
      </View>
      <Each of={lines()} key={(line) => line}>
        {(line) => (
          <UiText size="sm" color="foreground-muted">
            {line()}
          </UiText>
        )}
      </Each>
      <If when={actions().length > 0}>
        <View class="flex-row gap-2 mt-2">
          <Each of={actions()} key={(action) => action.label}>
            {(action) => (
              <View
                role="button"
                focusable
                accessibilityLabel={action().label}
                disabled={action().disabled}
                testID={action().testID ?? `sidebar-callout-action-${action().label.toLowerCase().replace(/\s+/g, "-")}`}
                class={cx(
                  "flex-1 items-center justify-center py-2 px-3 rounded-(--radius-small) border active:opacity-80",
                  action().variant === "primary" ? "bg-foreground border-foreground" : "border-border",
                  action().disabled && "opacity-50",
                )}
                onPress={() => action().onPress()}
              >
                <UiText size="sm" weight="medium" color={action().variant === "primary" ? "surface0" : "foreground"} numberOfLines={1}>
                  {action().label}
                </UiText>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}