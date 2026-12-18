// Link… (PLAN-v2 §1.4): a search field over the items to link. With an empty query it lists My work's items from the last
// reading; otherwise it asks `work.search` (the composer's `#` search) for the session's folder. A pick links the item in
// the session's Work card (`board.link`). A popover at its trigger on wide, a sheet on the phone.
import { cleanup, computed, effect, signal, untracked, View, type JSX } from "nsh";
import type { LinkKind, LinkStateName } from "@hoorse/protocol/work";
import { errorMessage, useCore } from "../../../core";
import { Popover, Pressable, SearchInput, Spinner, UiText, controlSizing, cx, Icon } from "../../../ui";
import { kindGlyph } from "../mine/row";
import { mineReading } from "../store";
import { linkItem } from "./actions";
import type { SessionInput } from "./model";

const SEARCH_DEBOUNCE_MS = 250;
const MAX_ROWS = 20;

interface Candidate {
  ref: string;
  number: number;
  repo: string;
  kind: LinkKind;
  state: LinkStateName;
  title: string;
}

function LinkRow(props: { item: Candidate; onPick: (item: Candidate) => void }): JSX.Element {
  const glyph = () => kindGlyph(props.item);
  return (
    <Pressable
      role="button"
      accessibilityLabel={`Link #${props.item.number} ${props.item.title}`}
      testID={`sessions-link-option-${props.item.ref}`}
      focusRing="inside"
      class={cx(
        "mx-1 flex-row items-center gap-2 rounded-(--radius-small) px-2 hover:bg-surface2 active:bg-surface2",
        controlSizing() === "touch" ? "min-h-[44px]" : "min-h-[32px]",
      )}
      onPress={() => props.onPick(props.item)}
    >
      <Icon name={glyph().name} size={14} color={glyph().color} />
      <UiText size="sm" color="foreground-muted" style={{ fontVariant: ["tabular-nums"] }}>{`#${props.item.number}`}</UiText>
      <UiText size="sm" color="foreground" numberOfLines={1} class="min-w-0 flex-1">
        {props.item.title}
      </UiText>
      <UiText size="xs" color="foreground-muted" numberOfLines={1} class="max-w-[120px] shrink-0">
        {props.item.repo.slice(props.item.repo.indexOf("/") + 1)}
      </UiText>
    </Pressable>
  );
}

export function LinkMenu(props: {
  session: SessionInput;
  /** The host that reads the Board: My work's items come from its last reading. */
  readerHostId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: JSX.Element;
}): JSX.Element {
  const core = useCore();
  const query = signal("");
  const found = signal<{ query: string; items: Candidate[] } | null>(null);
  const failure = signal<string | null>(null);
  const searching = signal(false);
  const linked = () => new Set(props.session.links.map((link) => link.ref.toLowerCase()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | null = null;

  // A new opening starts from the empty query.
  effect(() => {
    if (props.open) untracked(() => query.set(""));
  });
  effect(() => {
    const text = query().trim();
    clearTimeout(timer);
    controller?.abort();
    if (!text) {
      untracked(() => {
        found.set(null);
        failure.set(null);
        searching.set(false);
      });
      return;
    }
    untracked(() => searching.set(true));
    timer = setTimeout(() => {
      const host = core.host(props.session.hostId);
      if (!host) return;
      const own = new AbortController();
      controller = own;
      host.api
        .workSearch(props.session.sessionId, text, own.signal)
        .then((answer) => {
          if (own.signal.aborted) return;
          found.set({
            query: text,
            items: answer.items.map((item) => ({ ref: `${item.repo}#${item.number}`, number: item.number, repo: item.repo, kind: item.kind, state: item.state, title: item.title })),
          });
          failure.set(answer.gh === "ok" ? null : `gh can't search on ${host.name()}`);
        })
        .catch((error: unknown) => {
          if (!own.signal.aborted) failure.set(errorMessage(error));
        })
        .finally(() => {
          if (!own.signal.aborted) searching.set(false);
        });
    }, SEARCH_DEBOUNCE_MS);
  });
  cleanup(() => {
    clearTimeout(timer);
    controller?.abort();
  });

  const candidates = computed((): Candidate[] => {
    const text = query().trim();
    const list: Candidate[] = text
      ? (found()?.items ?? [])
      : (mineReading(props.readerHostId)?.value?.entries ?? []).map(({ item }) => ({
          ref: item.ref,
          number: item.number,
          repo: item.repo,
          kind: item.kind,
          state: item.state,
          title: item.title,
        }));
    const seen = new Set(linked());
    const out: Candidate[] = [];
    for (const item of list) {
      const key = item.ref.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= MAX_ROWS) break;
    }
    return out;
  });

  const pick = async (item: Candidate) => {
    props.onOpenChange(false);
    await linkItem(core, props.session, { ref: item.ref, kind: item.kind, title: item.title });
  };

  return (
    <Popover
      trigger={props.trigger}
      open={props.open}
      onOpenChange={props.onOpenChange}
      compactMode="sheet"
      sheetTitle="Link an issue or pull request"
      class="w-[380px]"
      testID="sessions-link-menu"
    >
      <View class="flex-col" testID="sessions-link-content">
        <SearchInput
          value={query()}
          onChange={(event) => query.set(event.value)}
          placeholder="Search issues and pull requests"
          autoFocus
          onEscape={() => props.onOpenChange(false)}
          testID="sessions-link-search"
        />
        <View class="max-h-[320px] flex-col py-1">
          <If when={!query().trim()}>
            <UiText size="xs" color="foreground-muted" class="px-3 pt-1 pb-1">
              From My work
            </UiText>
          </If>
          <Each of={candidates()} key={(item) => item.ref}>
            {(item) => <LinkRow item={item()} onPick={(value) => void pick(value)} />}
          </Each>
          <If when={searching()}>
            <View class="items-center py-3">
              <Spinner size={14} color="foreground-muted" />
            </View>
          </If>
          <If when={!searching() && candidates().length === 0}>
            <UiText size="sm" color="foreground-muted" class="px-3 py-3" testID="sessions-link-empty">
              {failure() ?? (query().trim() ? "Nothing matches" : "Type to search this folder's repositories")}
            </UiText>
          </If>
        </View>
      </View>
    </Popover>
  );
}