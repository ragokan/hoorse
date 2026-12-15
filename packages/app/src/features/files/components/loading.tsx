// The file tab's loading state. It covers the whole panel, so a panel can render beneath it.
import { View } from "nsh";
import { Spinner, UiText } from "../../../ui";

export function FilePanelLoading() {
  return (
    <View class="absolute bottom-0 left-0 right-0 top-0 items-center justify-center gap-3 bg-surface0 p-4" testID="file-preview-loading">
      <Spinner size="small" color="foreground-muted" />
      <UiText color="foreground-muted" class="mt-2">
        {"Loading file..."}
      </UiText>
    </View>
  );
}