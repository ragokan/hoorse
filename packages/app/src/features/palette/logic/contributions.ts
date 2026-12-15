// Icons are ui Icon names, or a function that draws one.
import type { JSX } from "nsh";
import type { IconName, IconStrokeWidth } from "../../../ui";

export interface CommandCenterIconSpec {
  name: IconName;
  strokeWidth?: IconStrokeWidth;
}

/** A row's leading icon: an Icon (drawn 16 pt, `foreground-muted`), or a custom drawing. */
export type CommandCenterIcon = CommandCenterIconSpec | ((props: { size: number }) => JSX.Element);

/** One combo's keys as ui `Kbd` takes them (`["mod", "shift", "k"]`); a chord is several. */
export type ShortcutKey = string;

interface CommandCenterContributionBase {
  id: string;
  group: string;
  groupRank: number;
  rank: number;
  keywords: readonly string[];
  /** Omitted contributions have normal priority. */
  priority?: "normal" | "primary";
  visibility: "always" | "query";
  /** Listed and searchable, but selecting it does nothing. Give the reason as the subtitle. */
  disabled?: boolean;
  run(): void | Promise<void>;
}

export type CommandCenterContribution =
  | (CommandCenterContributionBase & {
      presentation: {
        kind: "action";
        title: string;
        subtitle?: string;
        sectionTitle?: string;
        icon?: CommandCenterIcon;
        shortcutKeys?: ShortcutKey[][];
      };
    })
  | (CommandCenterContributionBase & {
      presentation: {
        kind: "choice";
        path: readonly [string, ...string[]];
        icon?: CommandCenterIcon;
        selected: boolean;
        testId?: string;
      };
    });

export interface CommandCenterContributionSnapshot {
  contributions: readonly CommandCenterContribution[];
  /** A registered source is still resolving what it will list, so results have not settled. */
  loading: boolean;
}

export interface CommandCenterRegistrationOwner {
  sourceId: string;
  token: symbol;
}

export interface CommandCenterRegistration {
  owner: CommandCenterRegistrationOwner;
  contributions: readonly CommandCenterContribution[];
  loading?: boolean;
}
