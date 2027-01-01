// Settings › Profile: the caller's name and picture, saved on the daemon (`trustme.people.update`). The people list is
// re-read after each save, so the sidebar and the author lines show the new name and picture.
import { cleanup, signal, View } from "nsh";
import { type HostStore, useCore } from "../../core";
import { Alert, Button, SettingsCard, SettingsRow, SettingsSection, TextField, toast, UiText } from "../../ui";
import { PersonAvatar } from "../people/avatar";
import { trustmeHost } from "../people/host";
import { personById, trustmePeople } from "../people/store";
import { pickAvatar } from "./avatar";
import { trustmeSettings } from "./store";
import type { ProfileUpdate } from "@hoorse/protocol/trustme/views";

type Pending = "name" | "picture" | null;

function ProfileForm(props: { host: HostStore }) {
  const people = trustmePeople(props.host);
  const store = trustmeSettings(props.host);
  cleanup(people.retain());
  const me = () => personById(people.data(), people.data()?.me);
  // The name being typed; null while the saved name shows.
  const draft = signal<string | null>(null);
  const pending = signal<Pending>(null);
  const error = signal<string | null>(null);
  const name = () => draft() ?? me()?.name ?? "";
  const canSaveName = () => {
    const next = (draft() ?? "").trim();
    return draft() !== null && next !== "" && next !== (me()?.name ?? "") && pending() === null;
  };

  async function save(kind: "name" | "picture", update: ProfileUpdate, done: string): Promise<boolean> {
    pending.set(kind);
    error.set(null);
    try {
      await store.saveProfile(update);
      toast.show(done);
      return true;
    } catch (err) {
      error.set(err instanceof Error ? err.message : "Could not save your profile.");
      return false;
    } finally {
      pending.set(null);
    }
  }

  async function saveName() {
    if (await save("name", { name: (draft() ?? "").trim() }, "Name saved")) draft.set(null);
  }

  async function changePicture() {
    error.set(null);
    let avatar: string | null;
    try {
      avatar = await pickAvatar();
    } catch (err) {
      error.set(err instanceof Error ? err.message : "Could not read that picture.");
      return;
    }
    if (avatar) await save("picture", { avatar }, "Picture updated");
  }

  return (
    <View class="gap-6" testID="profile-page">
      <SettingsSection title="Profile" testID="profile-section">
        <SettingsCard>
          <SettingsRow label="Picture" hint="Shows beside your messages and in the helpers' chats." testID="profile-picture-row">
            <View class="flex-row flex-wrap items-center justify-end gap-2">
              <PersonAvatar name={name()} avatar={me()?.avatar} size={40} />
              <Button
                variant="outline"
                size="sm"
                loading={pending() === "picture"}
                disabled={pending() !== null}
                testID="profile-picture-change"
                onPress={() => void changePicture()}
              >
                {me()?.avatar ? "Change picture" : "Add picture"}
              </Button>
              <If when={me()?.avatar}>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending() !== null}
                  testID="profile-picture-remove"
                  onPress={() => void save("picture", { avatar: null }, "Picture removed")}
                >
                  Remove
                </Button>
              </If>
            </View>
          </SettingsRow>
          <SettingsRow label="Name" hint="The household sees it on your messages." stackOnCompact testID="profile-name-row">
            <View class="flex-row items-center gap-2">
              <View class="min-w-0 flex-1">
                <TextField value={name()} onChange={(value) => draft.set(value)} placeholder="Your name" testID="profile-name" />
              </View>
              <Button variant="default" size="sm" loading={pending() === "name"} disabled={!canSaveName()} testID="profile-name-save" onPress={() => void saveName()}>
                Save
              </Button>
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <If when={error()}>
        <Alert variant="error" size="sm" description={error() ?? ""} testID="profile-error" />
      </If>
    </View>
  );
}

export function ProfilePage() {
  const core = useCore();
  const host = () => trustmeHost(core);
  return (
    <If when={host()} else={<UiText color="foreground-muted" testID="profile-no-host">Trustme is not connected yet.</UiText>}>
      {(connected) => <ProfileForm host={connected()} />}
    </If>
  );
}