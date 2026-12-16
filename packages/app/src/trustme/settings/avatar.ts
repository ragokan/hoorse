// Picks a person's picture (Profile): a PNG, JPEG or WebP, resized by the picker to 256 px, as a data URI of at most
// 96 KB (the daemon's avatar limit, INTERFACES.md §2).
import { Picker } from "nsh";
import { projectIconSignatureMatches } from "../../features/project-colour/image";

export const AVATAR_MAX_BYTES = 96 * 1024;
const AVATAR_PICK = { multiple: false, maxDimension: 256, quality: 0.8, format: "compatible" } as const;

/** The picked picture as a data URI, or null when the person cancels. Throws with what to change. */
export async function pickAvatar(): Promise<string | null> {
  const [picked] = await Picker.pickImages(AVATAR_PICK);
  if (!picked) return null;
  const file = picked.file;
  if (!file.size) throw new Error("That picture is empty.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > AVATAR_MAX_BYTES) throw new Error("Choose a picture up to 96 KB.");
  if (!projectIconSignatureMatches(file.type, bytes)) throw new Error("Use a PNG, JPEG or WebP picture.");
  return `data:${file.type};base64,${Buffer.from(bytes).toString("base64")}`;
}