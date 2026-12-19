// Host › Projects: the host's visible projects. Each row has a pencil that edits the project's name and icon in a
// popup, and Hide. The list is core's `projectOptions` over the host's projects, control folder and hidden
// ids (throwaway folders never show); Hide is `host.hideProject`, and the Hidden projects section under the list
// is the way back (`host.unhideProject`); edits go through `hostProjects(host)`.
import { computed, List, Picker, signal, View, type Accessor } from "nsh";
import { isCompact, isDesktop } from "../../app";
import { APP_NAME } from "../../core/native/app-channel";
import {
  errorMessage,
  importProjectIconFromUrl,
  listedProjects,
  MAX_ICON_BYTES,
  projectHidden,
  projectIdentityKey,
  projectOptions,
  projectPresentationFor,
  resolveHostProjectPresentations,
  shortenPath,
  useCore,
  validateProjectIcon,
  type CatalogProject,
  type HostStore,
  type ProjectPresentation,
} from "../../core";
import { projectIconDataUriFor, projectName } from "../../core/model/projects";
import {
  hostProjects,
  openProjectEditForm,
  ProjectClearError,
  ProjectEditStepError,
  settingsError,
  useStoreSignal,
  type ProjectEditFormError,
  type ProjectIconIntent,
} from "../../core/ext";
import { hostLabel } from "../hosts/model";
import { applyPickedProjectImage, applyProjectColor, ProjectColorPicker } from "../project-colour";
import {
  Alert,
  Button,
  confirmDialog,
  cx,
  FormDialog,
  FormField,
  IconButton,
  ProjectIcon,
  SettingsCard,
  SettingsSection,
  Spinner,
  TextField,
  toast,
  UiText,
} from "../../ui";
import { useHost } from "./shared";

/** The form's control size: `md` on compact layouts, `sm` otherwise. */
const fieldSize = () => (isCompact() ? "md" : "sm");

function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/** A project's icon in its one presentation: colour and image resolved across hosts by name. */
function ProjectIconView(props: {
  project: CatalogProject;
  size: number;
  dataUri?: string | null;
  presentations: Accessor<ReadonlyMap<string, ProjectPresentation>>;
}) {
  const presentation = () => projectPresentationFor(props.project, props.presentations());
  return (
    <ProjectIcon
      initial={initialOf(projectName(props.project))}
      identityKey={projectIdentityKey(projectName(props.project))}
      color={presentation()?.color}
      size={props.size}
      iconDataUri={props.dataUri === undefined ? projectIconDataUriFor(props.project, presentation()) : props.dataUri}
    />
  );
}

export function ProjectsPage(props: { hostId?: string }) {
  const host = useHost(props.hostId);
  return <If when={host()}>{(h) => <ProjectsList host={h()} />}</If>;
}

// ---- list ------------------------------------------------------------------------------------

/**
 * Returns `data` (no control folder) and `visibleProjects` (no hidden ones either), empty
 * until the control folder is known: nothing can be told apart from it before.
 */
function catalogProjects(host: HostStore, withHidden: boolean): CatalogProject[] {
  const control = host.controlFolder();
  if (control === null) return [];
  return projectOptions(host.projects() as readonly CatalogProject[], control, withHidden ? [] : host.hiddenProjectIDs()) as CatalogProject[];
}

/** The projects the user hid: what Show brings back. Throwaway folders are hidden by the host, never listed here. */
function hiddenProjectRows(host: HostStore): CatalogProject[] {
  const control = host.controlFolder();
  if (control === null) return [];
  const hidden = host.hiddenProjectIDs();
  return listedProjects(host.projects() as readonly CatalogProject[], control).filter(
    (project) => !project.temporary && projectHidden(project, hidden),
  ) as CatalogProject[];
}

function ProjectsList(props: { host: HostStore }) {
  const core = useCore();
  // One resolved map per catalog change, shared by every row and the edit sheet's preview.
  const presentations = computed(() => resolveHostProjectPresentations(core.hosts()));
  const visible = () => catalogProjects(props.host, false);
  const hidden = () => hiddenProjectRows(props.host);
  // The list waits for the control folder (nothing can be told apart from it before).
  const loading = () => props.host.connected() && props.host.controlFolder() === null;
  // The failed projects read (core's `projectsError`), or the lost connection.
  const error = (): unknown => {
    const failed = props.host.projectsError();
    if (failed) return failed;
    const failure = props.host.connected() ? null : props.host.error();
    return failure ? new Error(failure) : null;
  };
  return (
    <If
      when={!(loading() && !error() && visible().length === 0 && hidden().length === 0)}
      else={
        <View class="flex-1 items-center justify-center p-6" testID="projects-list">
          <Spinner size="large" color="foreground-muted" />
        </View>
      }
    >
      <If
        when={visible().length > 0 || hidden().length > 0 || error()}
        else={
          <View class="flex-1 items-center justify-center p-6" testID="projects-list">
            <UiText size="base" color="foreground-muted">
              No projects yet
            </UiText>
          </View>
        }
      >
        <View class="gap-3" testID="projects-list">
          <If when={error()}>
            <Alert
              variant="error"
              title={`Couldn't load projects from host ${hostLabel(props.host)}`}
              description={settingsError(error())}
              testID="projects-host-errors"
            >
              <Button variant="outline" onPress={() => void props.host.retryProjects().catch(() => {})}>
                Retry
              </Button>
            </Alert>
          </If>
          <If when={visible().length > 0}>
            <SettingsCard>
              <List viewport="parent" each={visible() as CatalogProject[]} keyExtractor={(project) => (project.id === "global" ? project.id : JSON.stringify([project.canonical]))} estimatedItemSize={72}>
                {(project, index) => <ProjectRow host={props.host} project={project()} first={index() === 0} presentations={presentations} />}
              </List>
            </SettingsCard>
          </If>
          <If when={hidden().length > 0}>
            <SettingsSection title="Hidden projects" flush testID="projects-hidden">
              <SettingsCard>
                <Each of={hidden()} key={(project) => project.id}>
                  {(project, index) => <HiddenProjectRow host={props.host} project={project()} first={index() === 0} presentations={presentations} />}
                </Each>
              </SettingsCard>
            </SettingsSection>
          </If>
        </View>
      </If>
    </If>
  );
}

/** A hidden project: its name and folder, and Show, which restores it in every client of this host. */
function HiddenProjectRow(props: {
  host: HostStore;
  project: CatalogProject;
  first: boolean;
  presentations: Accessor<ReadonlyMap<string, ProjectPresentation>>;
}) {
  const showing = signal(false);
  const show = async () => {
    if (showing()) return;
    showing.set(true);
    try {
      await props.host.unhideProject({ projectID: props.project.id, directory: props.project.canonical });
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      showing.set(false);
    }
  };
  return (
    <View class={cx("flex-row items-center justify-between gap-3 p-4", !props.first && "border-t border-border")} testID={`project-hidden-row-${props.host.id}:${props.project.id}`}>
      <View class="min-h-10 min-w-0 flex-1 flex-row items-center gap-3">
        <View class="size-4 items-center justify-center">
          <ProjectIconView project={props.project} size={16} presentations={props.presentations} />
        </View>
        <View class="min-w-0 flex-1 gap-1">
          <UiText size="base" numberOfLines={1}>
            {projectName(props.project)}
          </UiText>
          <UiText size="sm" color="foreground-muted" numberOfLines={1} ellipsizeMode="head">
            {shortenPath(props.project.canonical)}
          </UiText>
        </View>
      </View>
      <Button variant="outline" size="sm" disabled={showing()} accessibilityLabel={`Show ${projectName(props.project)}`} testID={`project-show-${props.project.id}`} onPress={() => void show()}>
        Show
      </Button>
    </View>
  );
}

/** A List reuses its cells, so a row's own state (removing, editing) is made anew for each project. */
function ProjectRow(props: {
  host: HostStore;
  project: CatalogProject;
  first: boolean;
  presentations: Accessor<ReadonlyMap<string, ProjectPresentation>>;
}) {
  return (
    <Each of={[props.project.id]}>
      {() => <ProjectRowContent host={props.host} project={props.project} first={props.first} presentations={props.presentations} />}
    </Each>
  );
}

function ProjectRowContent(props: {
  host: HostStore;
  project: CatalogProject;
  first: boolean;
  presentations: Accessor<ReadonlyMap<string, ProjectPresentation>>;
}) {
  const hiding = signal(false);
  const editing = signal(false);
  const name = () => projectName(props.project);
  const hide = async () => {
    if (hiding()) return;
    hiding.set(true);
    try {
      const confirmed = await confirmDialog({
        title: `Hide ${name()}?`,
        message: `Hide this project from ${APP_NAME}'s project lists? Its files, sessions and worktrees stay on the host, and Hidden projects below brings it back.`,
        confirmLabel: "Hide",
        cancelLabel: "Cancel",
      });
      if (!confirmed) return;
      await props.host.hideProject(props.project.id);
      void props.host.refreshHiddenProjects().catch(() => {});
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      hiding.set(false);
    }
  };
  return (
    <View class={cx("flex-row items-center justify-between gap-3 p-4", !props.first && "border-t border-border")} testID={`project-row-${props.host.id}:${props.project.id}`}>
      <View class="min-h-10 min-w-0 flex-1 flex-row items-center gap-3">
        <View class="size-4 items-center justify-center" testID={`project-icon-${props.host.id}:${props.project.id}`}>
          <ProjectIconView project={props.project} size={16} presentations={props.presentations} />
        </View>
        <View class="min-w-0 flex-1 gap-1">
          <UiText size="base" numberOfLines={1}>
            {name()}
          </UiText>
          <UiText size="sm" color="foreground-muted" numberOfLines={1} ellipsizeMode="head" testID="project-directory">
            {shortenPath(props.project.canonical)}
          </UiText>
        </View>
      </View>
      <IconButton
        icon="pencil"
        size="small"
        compact={isCompact()}
        color="foreground-muted"
        hoverColor="foreground"
        accessibilityLabel={`Edit ${name()}`}
        tooltip={isDesktop ? "Edit project" : undefined}
        testID={`project-edit-${props.project.id}`}
        onPress={() => editing.set(true)}
      />
      <IconButton
        icon="eye-off"
        size="small"
        compact={isCompact()}
        color="foreground-muted"
        hoverColor="foreground"
        accessibilityLabel="Hide project"
        tooltip={isDesktop ? "Hide project" : undefined}
        testID={`project-hide-${props.project.id}`}
        disabled={hiding()}
        onPress={() => void hide()}
      />
      <If when={editing()}>
        <ProjectEditSheet host={props.host} project={props.project} presentations={props.presentations} onClose={() => editing.set(false)} />
      </If>
    </View>
  );
}

// ---- edit sheet ------------------------------------------------------------------------------

/** acquireIconSource: a URL is imported on this device; a picked image is checked (size, type, square). */
async function acquireIcon(intent: Exclude<ProjectIconIntent, { type: "automatic" }>): Promise<{ override: string }> {
  if (intent.type === "url") return importProjectIconFromUrl(intent.url);
  const icon = validateProjectIcon(Uint8Array.from(Buffer.from(intent.data, "base64")));
  return { override: `data:${icon.mimeType};base64,${icon.data}` };
}

function toFormError(error: unknown): ProjectEditFormError {
  if (error instanceof ProjectClearError) return { scope: error.fields.includes("name") ? "name" : "icon", message: error.message };
  if (error instanceof ProjectEditStepError) return { scope: error.scope, message: error.message };
  return { scope: "name", message: errorMessage(error) };
}

function ProjectEditSheet(props: {
  host: HostStore;
  project: CatalogProject;
  presentations: Accessor<ReadonlyMap<string, ProjectPresentation>>;
  onClose: () => void;
}) {
  const presentation = () => projectPresentationFor(props.project, props.presentations());
  const snapshot = {
    projectName: projectName(props.project),
    projectCustomName: props.project.name || null,
    hasCustomIcon: !!props.project.icon?.override,
    currentIconDataUri: projectIconDataUriFor(props.project, presentation()),
  };
  const core = useCore();
  const form = openProjectEditForm(snapshot);
  const state = useStoreSignal(form);
  const currentColor = () => presentation()?.color;
  const pickingImage = signal(false);
  const imagePreview = signal<string | null>(null);
  const imageCleared = signal(false);
  // Immediate picks are serialized: Save first waits for the latest pick, so it cannot overwrite it.
  const pendingWrites = signal(0);
  let queued: Promise<unknown> = Promise.resolve();
  const serialize = <T,>(task: () => Promise<T>): Promise<T> => {
    pendingWrites.set(pendingWrites() + 1);
    const run = queued.then(task, task).finally(() => pendingWrites.set(Math.max(0, pendingWrites() - 1)));
    queued = run.then(() => undefined, () => undefined);
    return run;
  };
  const pickColor = async (color: Parameters<typeof applyProjectColor>[2]) => {
    if (saving()) return;
    const applied = await serialize(() => applyProjectColor(core, projectName(props.project), color));
    if (!applied) return;
    imagePreview.set(null);
    imageCleared.set(true);
    form.clearImageDraft();
  };
  const pickImage = async () => {
    if (saving() || pickingImage()) return;
    pickingImage.set(true);
    const override = await serialize(() => applyPickedProjectImage(core, projectName(props.project)));
    pickingImage.set(false);
    if (!override) return;
    imageCleared.set(false);
    imagePreview.set(override);
    form.clearImageDraft();
  };
  const saving = signal(false);
  const retry = signal<ProjectClearError | null>(null);
  const submit = async () => {
    if (saving()) return;
    saving.set(true);
    await queued;
    try {
      await hostProjects(props.host).submitEdit(props.project, state().submission, { retry: retry() ?? undefined, acquireIcon });
      retry.set(null);
      toast.show("Project updated", { variant: "success" });
      saving.set(false);
      props.onClose();
    } catch (error) {
      retry.set(error instanceof ProjectClearError ? error : null);
      form.setError(toFormError(error));
      saving.set(false);
    }
  };
  const chooseImage = async () => {
    const [file] = await Picker.pickFiles({
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
      maxSize: MAX_ICON_BYTES,
    });
    if (!file) return;
    if (file.status === "tooLarge" || !file.file) throw new Error("Icon must be 512 KB or smaller");
    // Icons are limited to 512 KB, a PNG, JPEG, GIF, WebP or ICO by its bytes, square up to 1024×1024.
    const icon = validateProjectIcon(new Uint8Array(await file.file.arrayBuffer()));
    form.setPickedImage({ fileName: file.name, mimeType: icon.mimeType, data: icon.data });
    imagePreview.set(null);
    imageCleared.set(false);
  };
  const showRetry = () => !!state().error && !!retry();
  return (
    <FormDialog
      open
      onClose={props.onClose}
      title="Edit project"
      maxWidth={440}
      // The phone opens at 90 %: the 24 swatches (4 rows of 44) and the rest of the form show without scrolling.
      snapPoints={["90%"]}
      pending={saving()}
      cancel={{ testID: "project-edit-cancel" }}
      submit={{ label: showRetry() ? "Retry" : "Save changes", onPress: () => void submit(), disabled: !state().canSubmit && !showRetry(), testID: "project-edit-save" }}
      testID="project-edit-sheet"
    >
      <FormField label="Name" error={state().error?.scope === "name" ? state().error!.message : null}>
        <TextField
          size={fieldSize()}
          testID="project-edit-name"
          accessibilityLabel="Project name"
          defaultValue={state().name}
          onChange={form.setName}
          placeholder={snapshot.projectName}
          disabled={saving()}
        />
      </FormField>
      <FormField label="Icon" hint={state().pickedFileName ?? undefined} error={state().error?.scope === "icon" ? state().error!.message : null}>
        <View class="gap-2">
          <View class="flex-row flex-wrap items-center gap-2">
            <ProjectIconView
              project={props.project}
              size={40}
              presentations={props.presentations}
              dataUri={imageCleared() ? null : (imagePreview() ?? state().previewDataUri)}
            />
            <Button
              variant="outline"
              size={fieldSize()}
              onPress={() => void chooseImage().catch((error) => form.setError({ scope: "icon", message: errorMessage(error) }))}
              disabled={saving()}
              testID="project-edit-choose-image"
            >
              Choose image
            </Button>
            <If when={state().canUseAutomatic}>
              <Button
                variant="ghost"
                size={fieldSize()}
                onPress={() => {
                  form.useAutomaticIcon();
                  imagePreview.set(null);
                  imageCleared.set(false);
                }}
                disabled={saving()}
                testID="project-edit-use-automatic"
              >
                Use automatic
              </Button>
            </If>
          </View>
          <UrlField resetKey={state().urlResetKey} disabled={saving()} onChange={form.setImageUrl} />
        </View>
      </FormField>
      <FormField label="Colour">
        <ProjectColorPicker
          value={currentColor()}
          image={imagePreview() !== null || (!imageCleared() && presentation()?.image != null)}
          onPick={(color) => void pickColor(color)}
          onPickImage={() => void pickImage()}
          pickingImage={pickingImage()}
          disabled={saving() || pendingWrites() > 0}
          testID="project-edit-colour"
        />
      </FormField>
    </FormDialog>
  );
}

/** The URL box, cleared (remounted) when the model bumps `urlResetKey`. */
function UrlField(props: { resetKey: number; disabled: boolean; onChange: (url: string) => void }) {
  return (
    <Each of={[props.resetKey]}>
      {() => (
        <TextField
          size={fieldSize()}
          testID="project-edit-image-url"
          accessibilityLabel="Image or website URL"
          defaultValue=""
          onChange={props.onChange}
          placeholder="Image or website URL"
          disabled={props.disabled}
        />
      )}
    </Each>
  );
}