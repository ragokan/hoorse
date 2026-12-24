// The repository switcher: shown in the Changes toolbar when the session folder holds more than one
// repository. A compact trigger (folder icon, repo label, branch, changed count, chevron) opens the
// UI Select: NSH's native combobox List, a popup on wide screens and a sheet on phones. Rows come
// from the repo list sorted with changes first; choosing one selects it as the tab's repository.
import { View } from "nsh";
import { Icon, Select, sizingClass, UiText, cx } from "../../ui";
import type { GitRepo } from "@hoorse/protocol/git";
import { sortReposForSwitcher, repoDisplayLabel } from "./logic/repos";
import { inSheet, SHEET_ROW_SLOP } from "./shared";

export interface RepoSwitcherProps {
  repos: readonly GitRepo[];
  selectedRoot: () => string | null;
  onSelect: (root: string) => void;
  /** A refresh was requested (the toolbar's refresh button). */
  onRefresh: () => void;
}

export function RepoSwitcher(props: RepoSwitcherProps) {
  const sorted = () => sortReposForSwitcher(props.repos);
  const selected = () => sorted().find((repo) => repo.root === props.selectedRoot()) ?? sorted()[0];
  const label = () => repoDisplayLabel(selected() ?? { rel: "", name: "Repositories" });
  const branch = () => selected()?.branch ?? (selected()?.detached ? "detached" : "");
  const changed = () => selected()?.changed ?? 0;
  const options = () =>
    sorted().map((repo) => {
      const branchText = repo.branch ?? (repo.detached ? "detached" : "");
      const parts = [branchText, repo.changed ? `${repo.changed} changed` : "", repo.submodule ? "submodule" : ""].filter(Boolean);
      return {
        value: repo.root,
        label: repoDisplayLabel(repo),
        ...(parts.length ? { description: parts.join(" · ") } : {}),
        icon: "folder-git-2" as const,
        testID: `git-repo-option-${repo.rel}`,
      };
    });
  return (
    <View class="min-w-0 shrink">
      <Select
        options={options()}
        value={selected()?.root ?? null}
        onChange={(root) => props.onSelect(root)}
        accessibilityLabel="Repository"
        title="Repositories"
        placeholder="Repositories"
        optionTestID={(value) => "git-repo-option-" + (sorted().find((repo) => repo.root === value)?.rel ?? value)}
        popupMinWidth={240}
        testID="git-repo-switcher"
        trigger={
          <View
            role="button"
            accessibilityLabel={`Repository: ${label()}, branch ${branch()}, ${changed()} changed`}
            accessibilityHint="Switch repository"
            class={cx(
              inSheet() ? "min-h-8" : sizingClass("min-h", { touch: 44, pointer: 32 }),
              "max-w-full flex-row items-center gap-1.5 rounded-(--radius-small) px-2",
              "hover:bg-surface2 active:bg-surface2 focus-visible:outline-2 focus-visible:outline-accent-bright",
            )}
            hitSlop={inSheet() ? SHEET_ROW_SLOP : undefined}
            testID="git-repo-switcher-trigger"
          >
            <Icon name="folder-git-2" size={14} color="foreground-muted" />
            <UiText size="sm" weight="medium" numberOfLines={1} class="max-w-[160px]">{label()}</UiText>
            <If when={branch() !== ""}>
              <UiText size="xs" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink">{`· ${branch()}`}</UiText>
            </If>
            <If when={changed() > 0}>
              <UiText size="xs" color="status-warning">{`${changed()} changed`}</UiText>
            </If>
            <Icon name="chevron-down" size={12} color="foreground-muted" />
          </View>
        }
      />
    </View>
  );
}
