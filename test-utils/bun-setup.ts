import { setDefaultTimeout } from "bun:test";

process.env.NODE_ENV = "test";
// Tests run git in temp folders. A GIT_DIR inherited from `git bisect run` in a linked worktree,
// or from a git hook, would send their init, config and commits into the real repository.
for (const name of [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
]) {
  delete process.env[name];
}
setDefaultTimeout(5_000);
