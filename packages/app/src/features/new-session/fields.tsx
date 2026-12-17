// screens/new-workspace/form/{index,field-trigger,options}.tsx: desktop badges and compact fields.
import { computed, effect, type JSX, signal, untracked, View } from "nsh";
import { errorMessage, type CatalogProject, type HostStore } from "../../core";
import { folderName, projectIconDataUriFor, projectIdentityKey, projectName, projectPresentationFor, resolveHostProjectPresentations, type ProjectPresentation } from "../../core";
import { isCompact, isNative, registerAction, shortcutOf, usePaneFocus } from "../../app";
// Add project opens the add-project feature's flow, as the sidebar's Add project does.
import { openAddProject } from "../add-project";
import { openAddHost } from "../hosts/add-host";
import { ADD_HOST_OPTION, addHostPickerOption, retryOfflineHosts } from "../hosts/host-picker";
import { HostStatusDot } from "../hosts/HostStatusDot";
import {
  ComboboxPopover,
  cx,
  Icon,
  Kbd,
  ListRow,
  ProjectIcon,
  Pressable,
  toast,
  TooltipContent,
  UiText,
} from "../../ui";
import type { NewSessionForm } from "./state";

function FieldTrigger(props: { label: string; icon: JSX.Element; value: string; tooltip: string; shortcut?: string[]; disabled?: boolean; testID?: string; accessibilityLabel?: string }) {
  const value = () => (
    <>
      <View class="h-4 w-4 shrink-0 items-center justify-center">{props.icon}</View>
      <UiText size="base" color={isCompact() ? "foreground" : "foreground-secondary"} numberOfLines={1} class="min-w-0 shrink">
        {props.value}
      </UiText>
    </>
  );
  return (
    <View
      class={cx(
        "flex-row items-center overflow-hidden hover:bg-surface2",
        "max-md:h-14 max-md:w-full max-md:gap-2 max-md:rounded-(--radius-control) max-md:bg-surface1 max-md:px-3 max-md:active:bg-surface2",
        "md:h-7 md:max-w-[240px] md:gap-1 md:rounded-(--radius-control) md:border md:border-border md:bg-surface1 md:px-2 md:active:bg-surface0",
        props.disabled && "opacity-60",
      )}
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityValue={{ text: props.value }}
      accessibilityState={{ disabled: props.disabled }}
      tooltip={!isCompact() && !isNative ? <TooltipContent label={props.tooltip} keys={props.shortcut} placement="top" offset={8} /> : undefined}
    >
      <If when={isCompact()} else={value()}>
        <View class="min-w-0 flex-1 gap-0.5">
          <UiText size="sm" color="foreground-muted" numberOfLines={1}>{props.label}</UiText>
          <View class="flex-row items-center gap-1.5">{value()}</View>
        </View>
      </If>
      <View class="shrink-0" style={{ transform: [{ translateY: 1 }] }}>
        <Icon name="chevron-down" size={14} color="foreground-muted" />
      </View>
    </View>
  );
}

/**
 * A project row's `trailingAction`: hides the project from Hoorse's lists (`projects.hide`; its files and
 * sessions stay). The toast's Undo restores it; Settings › Projects lists the hidden ones. `onHidden` closes a
 * phone's sheet: its scrim takes a press on the toast's Undo, which sits over it.
 */
function HideProjectAction(props: { host: HostStore; project: CatalogProject; onHidden: () => void }) {
  const name = () => projectName(props.project);
  const hide = async () => {
    const { host, project } = props;
    try {
      await host.hideProject(project.id);
      props.onHidden();
      toast.show(`Hid ${projectName(project)}`, {
        action: {
          label: "Undo",
          onPress: () => void host.unhideProject({ projectID: project.id, directory: project.canonical }).catch((error: unknown) => toast.error(errorMessage(error))),
        },
      });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };
  return (
    <Pressable
      role="button"
      accessibilityLabel={`Hide ${name()}`}
      onPress={() => void hide()}
      class="flex-1 justify-center pl-2 pr-3"
      testID={`new-workspace-project-picker-hide-${props.project.id}`}
    >
      <Icon name="eye-off" size="sm" color="foreground-muted" />
    </Pressable>
  );
}

function SmallProjectIcon(props: { project: { canonical: string; name?: string; icon?: { color?: string; url?: string; override?: string } }; presentation?: ProjectPresentation }) {
  const name = () => projectName(props.project);
  return (
    <ProjectIcon
      initial={folderName(name().trim()).charAt(0).toUpperCase() || "?"}
      identityKey={projectIdentityKey(name())}
      color={props.presentation?.color}
      size={16}
      iconDataUri={projectIconDataUriFor(props.project, props.presentation)}
    />
  );
}

export function NewSessionFields(props: {
  hosts: readonly HostStore[];
  hostId: string;
  host: HostStore | undefined;
  form: NewSessionForm;
  disabled?: boolean;
  onSelectHost: (hostId: string, folder?: string) => void;
}) {
  const f = props.form;
  // One resolved presentation map per catalog change, shared by every project option and the trigger.
  const presentations = computed(() => resolveHostProjectPresentations(props.hosts));
  const serverId = () => props.host?.link.serverInfo()?.serverId ?? props.hostId;
  const disabled = () => f.pending() || !!props.disabled;
  const hostLabel = () => props.host?.name() ?? "Host";
  const selectedProject = () => f.project();
  const hostOpen = signal(false);
  const projectOpen = signal(false);
  const pane = usePaneFocus();
  const newSessionShortcut = () => shortcutOf("session.new")[0]?.split("+");
  effect(() => {
    if (!pane.interactive()) return;
    // Keep Cmd/Ctrl+N in the launcher so it cannot replace the draft while Create is pending.
    return untracked(() => registerAction({
      id: "session.new",
      keyWhen: "always",
      run: () => {
        if (!disabled()) projectOpen.set(true);
      },
    }));
  });
  const addProject = () => {
    projectOpen.set(false);
    openAddProject({
      preferredHostId: props.hostId,
      onSelect: (hostId, folder) => {
        if (hostId !== props.hostId) props.onSelectHost(hostId, folder);
        else f.pickFolder(folder);
      },
    });
  };
  return (
    <View class="mb-4 min-h-7 gap-2 md:flex-row md:items-center" testID="new-workspace-ref-picker-row">
      <View class="min-w-0 md:shrink">
        <ComboboxPopover
          options={[
            ...props.hosts.map((host) => ({ value: host.id, label: host.name(), leading: <HostStatusDot host={host} />, disabled: disabled() })),
            { ...addHostPickerOption("new-workspace-host-picker-add-host"), disabled: disabled() },
          ]}
          value={props.hostId}
          open={hostOpen()}
          onOpenChange={(open) => {
            const next = open && !disabled();
            if (next && !hostOpen()) retryOfflineHosts(props.hosts);
            hostOpen.set(next);
          }}
          onSelect={(value) => {
            hostOpen.set(false);
            if (value === ADD_HOST_OPTION) openAddHost();
            else props.onSelectHost(value);
          }}
          title="Host"
          searchable={false}
          touchRows={isCompact()}
          minWidth={200}
          margin={16}
          offset={5}
          testID="host-picker"
          optionTestID={(value) => `new-workspace-host-picker-option-${value}`}
          trigger={<FieldTrigger label="Host" icon={<HostStatusDot host={props.host} />} value={hostLabel()} tooltip="Choose the host" disabled={disabled()} testID="host-picker-trigger" />}
        />
      </View>
      <View class="min-w-0 md:shrink">
        <ComboboxPopover
          options={f.projects().map((project) => ({
            value: project.canonical,
            label: projectName(project),
            description: project.canonical,
            leading: <SmallProjectIcon project={project} presentation={projectPresentationFor(project, presentations())} />,
            disabled: disabled(),
            // The chosen project keeps its row whole: hiding it would leave the form without one.
            trailingAction:
              props.host && project.canonical !== selectedProject()?.canonical ? <HideProjectAction host={props.host} project={project} onHidden={() => isCompact() && projectOpen.set(false)} /> : undefined,
          }))}
          value={selectedProject()?.canonical ?? null}
          open={projectOpen()}
          onOpenChange={(open) => projectOpen.set(open && !disabled())}
          onSelect={f.pickFolder}
          title="Project"
          touchRows
          minWidth={360}
          margin={16}
          offset={5}
          searchable
          searchPlaceholder="Search projects"
          searchTestID="new-workspace-project-picker-search"
          emptyText="No projects available."
          testID="new-workspace-project-picker"
          optionTestID={(value) => `new-workspace-project-picker-option-${serverId()}:${f.projects().find((project) => project.canonical === value)?.id ?? value}`}
          footer={
            <Pressable
              class={cx("group flex-row items-center px-3 py-2", isNative ? "mx-1 mb-1 min-h-11" : "min-h-9")}
              highlight="surface1"
              focusRing="inside"
              disabled={disabled()}
              accessibilityLabel="Add project"
              testID="new-workspace-project-picker-add-project"
              onPress={addProject}
            >
              <ListRow
                label="Add project"
                leading={<Icon name="folder-plus" size={14} color="foreground-muted" />}
                trailing={<Kbd keys={shortcutOf("agent.new")[0]?.split("+")} />}
              />
            </Pressable>
          }
          trigger={
            <FieldTrigger
              label="Project"
              icon={
                <If when={selectedProject()} else={<Icon name="folder" size={16} color="foreground-muted" />}>
                  {(project) => (
                    <SmallProjectIcon project={project()} presentation={projectPresentationFor(project(), presentations())} />
                  )}
                </If>
              }
              value={selectedProject() ? projectName(selectedProject()!) : f.folder() ? folderName(f.folder()) : "Choose project"}
              tooltip="Choose the project"
              shortcut={newSessionShortcut()}
              accessibilityLabel="Workspace project"
              disabled={disabled()}
              testID="new-workspace-project-picker-trigger"
            />
          }
        />
      </View>
    </View>
  );
}
