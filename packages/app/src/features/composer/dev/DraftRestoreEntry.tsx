// The composer after a restart with a large image, for the restart device test (draft-restart.device.test.ts): a large PNG is
// attached to the idle session's draft through the draft's own API and flushed, the live drafts are dropped
// (a restart: nothing of them is in memory), and the dev composer (Entry.tsx) mounts and reads the draft
// back from Storage and the data folder.
import { preparePromptFiles } from "../../../core/model/prompt-files";
import { draftKey, openComposerDraft, resetComposerDrafts, type Admit } from "../draft";
import { makePng } from "./large-png";

const refuse: Admit = async () => {
  throw new Error("not sent");
};

const png = makePng(640, 640);
const [file] = await preparePromptFiles(
  [{ fileName: "large.png", mimeType: "image/png", readBytes: async () => png }],
  async ({ fileName }) => ({ path: "/uploads/" + fileName }),
);
const key = draftKey("local", "ses_fx_idle");
const draft = openComposerDraft({ sessionID: "ses_fx_idle", draftKey: key, prompt: refuse });
await draft.ready;
draft.addFiles([file!]);
await draft.flush();
resetComposerDrafts();
await import("./Entry");
