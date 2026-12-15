import { type JSX, View } from "nsh";
import { BottomSheet, BottomSheetScroll, SHEET_BACKDROP_OPACITY, UiText } from "../../../ui";

/** The compact menu header and bottom inset (components/ui/menu/menu-surface.tsx). */
export function ComposerMenuSheet(props: {
  open: boolean;
  title: string;
  onClose: () => void;
  testID?: string;
  scrollTestID?: string;
  children?: JSX.Element;
}) {
  return (
    <BottomSheet open={props.open} onClose={props.onClose} backdropOpacity={SHEET_BACKDROP_OPACITY} accessibilityLabel={props.title} testID={props.testID}>
      <View class="shrink-0 flex-row items-center gap-2 px-3 pb-3 pt-1">
        <UiText weight="medium" numberOfLines={1}>{props.title}</UiText>
      </View>
      <BottomSheetScroll extraBottom={4} testID={props.scrollTestID}>
        {props.children}
      </BottomSheetScroll>
    </BottomSheet>
  );
}
