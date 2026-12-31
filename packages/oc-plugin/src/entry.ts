// What OpenCode loads. It evaluates a plugin again for every folder it opens, together with each file the entry reaches
// by a relative path, but not what it reaches by package name. So this one line is evaluated per folder, and the plugin
// itself once per process: opening a folder is cheaper, and an edit to the plugin's source needs an OpenCode restart.
export { default } from "hoorse-oc-plugin/src/index.ts";
