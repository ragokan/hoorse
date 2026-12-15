import path from "node:path";

/** Whether `candidate` is `root` or inside it. A child may be named "..drafts"; only ".." or "../" leaves. */
export function withinRoot(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}
