// The bounds a code block is readied under for TextView's native code-block frame (prepareCodeBlocks in
// code-block.tsx): the source native engine's limits (react-native-enriched-markdown's
// cpp/highlight/CodeBlockHighlighter.cpp kMaxBytes / kMaxLines), past which a block stays plain.
// The engine's fence table and token palette left with the JS code block that drew them: chat code
// blocks are TextView's syntect frame now, and diffs and tool details keep src/ui's highlighter.

/** Past this many UTF-8 bytes a block keeps no language and stays plain. */
export const NATIVE_HIGHLIGHT_MAX_BYTES = 50 * 1024;
/** Past this many lines a block keeps no language and stays plain. */
export const NATIVE_HIGHLIGHT_MAX_LINES = 2000;
