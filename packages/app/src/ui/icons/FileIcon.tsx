import { Image, type StyleProp, type ViewStyle } from "nsh";
import { EXTENSION_TO_FILE_ICON, FILE_ICON_ASSETS } from "./file-icon-registry";

function extensionOf(name: string): string | null {
  const idx = name.lastIndexOf(".");
  if (idx === -1 || idx === name.length - 1) return null;
  return name.slice(idx + 1).toLowerCase();
}

/** The icon name for a file (`getRawFileIconSvg`): by extension, else `_default`. */
export function fileIconName(fileName: string): string {
  const ext = extensionOf(fileName);
  const name = ext ? EXTENSION_TO_FILE_ICON[ext] : undefined;
  return name && FILE_ICON_ASSETS[name] ? name : "_default";
}

/** A file's Material icon in its own (toned) colors (`MaterialFileIcon`). */
export function FileIcon(props: { fileName: string; size?: number; style?: StyleProp<ViewStyle>; testID?: string }) {
  const size = () => props.size ?? 16;
  return (
    <Image
      src={FILE_ICON_ASSETS[fileIconName(props.fileName)]}
      style={[{ width: size(), height: size() }, props.style]}
      accessibilityElementsHidden
      testID={props.testID}
    />
  );
}