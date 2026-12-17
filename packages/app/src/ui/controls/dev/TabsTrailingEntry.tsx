// Two Tabs rows: one with a Files tab alone (the shape before `TabItem.trailing`), one with Work
// after it carrying a trailing count. For src/ui/controls/dev/tabs-trailing.test.tsx.
import { mount, View } from "nsh";
import { UiText } from "../../text";
import { Tabs, type TabItem } from "../tabs";

const files: TabItem = { id: "files", label: "Files", icon: "files", testID: "tab-files" };
const work: TabItem = {
  id: "work",
  label: "Work",
  icon: "work",
  trailing: (
    <UiText size="xs" weight="bold" color="status-pill-neutral" testID="tab-work-trailing">
      2
    </UiText>
  ),
  testID: "tab-work",
};

function Entry() {
  return (
    <View class="w-96 gap-4 p-4">
      <View testID="row-before">
        <Tabs tabs={[files]} selected="files" onSelect={() => {}} testID="tabs-before" />
      </View>
      <View testID="row-after">
        <Tabs tabs={[files, work]} selected="files" onSelect={() => {}} testID="tabs-after" />
      </View>
    </View>
  );
}

mount(() => <Entry />);
