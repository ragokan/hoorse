// An open FormDialog (Cancel and Send, the 44 pt `md` buttons) beside two `sm` buttons; the dialog's +50 action sets the
// Font weight step to +50 (button-weight.test.tsx).
import { mount, signal, View } from "nsh";
import { bindWeightOffset } from "../../design/weights";
import { Button } from "../button";
import { FormDialog } from "../dialog";

const offset = signal(0);
bindWeightOffset(() => offset());

function Demo() {
  return (
    <View class="flex-1 gap-2 bg-surface0 p-4">
      <View class="flex-row gap-2">
        <Button size="sm" testID="small-secondary">
          Refresh
        </Button>
        <Button size="sm" variant="default" testID="small-primary">
          Save
        </Button>
      </View>
      <FormDialog
        open
        title="Pick the admin route slug"
        onClose={() => {}}
        actions={
          <Button size="sm" variant="ghost" testID="offset-plus50" onPress={() => offset.set(50)}>
            +50
          </Button>
        }
        cancel={{ testID: "dialog-cancel" }}
        submit={{ label: "Send", testID: "dialog-send", onPress: () => {} }}
      />
    </View>
  );
}

mount(() => <Demo />);
