// "Nothing matches" (PLAN-v2 §1.5): what the Project view says when its search and filters leave nothing, with the way out.
import { View, type JSX } from "nsh";
import { isCompact } from "../../../app";
import { Button, UiText } from "../../../ui";
import { clearFilters } from "./search";

export function BoardNothingMatches(): JSX.Element {
  return (
    <View class="items-center gap-3 px-6 pt-10" testID="board-nothing-matches">
      <UiText size="base" color="foreground-muted">
        Nothing matches
      </UiText>
      <Button variant="outline" size={isCompact() ? "md" : "sm"} testID="board-clear-filters" onPress={clearFilters}>
        Clear filters
      </Button>
    </View>
  );
}