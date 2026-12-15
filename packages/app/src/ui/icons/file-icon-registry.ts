// The Material file icons (assets/icons/files/*.svg, material-icon-theme SVGs with every colour toned by
// OKLab desaturation at 0.65) and the file names and extensions that pick them.
import type { ImageAsset } from "nsh";

import f_bun from "../../../assets/icons/files/bun.svg";
import f_nodejs from "../../../assets/icons/files/nodejs.svg";
import f_deno from "../../../assets/icons/files/deno.svg";
import f_docker from "../../../assets/icons/files/docker.svg";
import f__default from "../../../assets/icons/files/_default.svg";
import f_astro from "../../../assets/icons/files/astro.svg";
import f_c from "../../../assets/icons/files/c.svg";
import f_clojure from "../../../assets/icons/files/clojure.svg";
import f_console from "../../../assets/icons/files/console.svg";
import f_cpp from "../../../assets/icons/files/cpp.svg";
import f_csharp from "../../../assets/icons/files/csharp.svg";
import f_css from "../../../assets/icons/files/css.svg";
import f_dart from "../../../assets/icons/files/dart.svg";
import f_database from "../../../assets/icons/files/database.svg";
import f_document from "../../../assets/icons/files/document.svg";
import f_elixir from "../../../assets/icons/files/elixir.svg";
import f_erlang from "../../../assets/icons/files/erlang.svg";
import f_go from "../../../assets/icons/files/go.svg";
import f_gradle from "../../../assets/icons/files/gradle.svg";
import f_graphql from "../../../assets/icons/files/graphql.svg";
import f_groovy from "../../../assets/icons/files/groovy.svg";
import f_h from "../../../assets/icons/files/h.svg";
import f_haskell from "../../../assets/icons/files/haskell.svg";
import f_hcl from "../../../assets/icons/files/hcl.svg";
import f_hpp from "../../../assets/icons/files/hpp.svg";
import f_html from "../../../assets/icons/files/html.svg";
import f_image from "../../../assets/icons/files/image.svg";
import f_java from "../../../assets/icons/files/java.svg";
import f_javascript from "../../../assets/icons/files/javascript.svg";
import f_json from "../../../assets/icons/files/json.svg";
import f_kotlin from "../../../assets/icons/files/kotlin.svg";
import f_less from "../../../assets/icons/files/less.svg";
import f_lock from "../../../assets/icons/files/lock.svg";
import f_lua from "../../../assets/icons/files/lua.svg";
import f_markdown from "../../../assets/icons/files/markdown.svg";
import f_nix from "../../../assets/icons/files/nix.svg";
import f_ocaml from "../../../assets/icons/files/ocaml.svg";
import f_php from "../../../assets/icons/files/php.svg";
import f_python from "../../../assets/icons/files/python.svg";
import f_r from "../../../assets/icons/files/r.svg";
import f_react from "../../../assets/icons/files/react.svg";
import f_react_ts from "../../../assets/icons/files/react_ts.svg";
import f_ruby from "../../../assets/icons/files/ruby.svg";
import f_rust from "../../../assets/icons/files/rust.svg";
import f_sass from "../../../assets/icons/files/sass.svg";
import f_scala from "../../../assets/icons/files/scala.svg";
import f_settings from "../../../assets/icons/files/settings.svg";
import f_svelte from "../../../assets/icons/files/svelte.svg";
import f_svg from "../../../assets/icons/files/svg.svg";
import f_swift from "../../../assets/icons/files/swift.svg";
import f_terraform from "../../../assets/icons/files/terraform.svg";
import f_toml from "../../../assets/icons/files/toml.svg";
import f_typescript from "../../../assets/icons/files/typescript.svg";
import f_vue from "../../../assets/icons/files/vue.svg";
import f_webassembly from "../../../assets/icons/files/webassembly.svg";
import f_xml from "../../../assets/icons/files/xml.svg";
import f_yaml from "../../../assets/icons/files/yaml.svg";
import f_zig from "../../../assets/icons/files/zig.svg";

/** material-icon-theme icons, toned to chroma 0.65 (file-icon-svg.ts). */
export const FILE_ICON_ASSETS: Record<string, ImageAsset> = {
  "bun": f_bun,
  "nodejs": f_nodejs,
  "deno": f_deno,
  "docker": f_docker,
  "_default": f__default,
  "astro": f_astro,
  "c": f_c,
  "clojure": f_clojure,
  "console": f_console,
  "cpp": f_cpp,
  "csharp": f_csharp,
  "css": f_css,
  "dart": f_dart,
  "database": f_database,
  "document": f_document,
  "elixir": f_elixir,
  "erlang": f_erlang,
  "go": f_go,
  "gradle": f_gradle,
  "graphql": f_graphql,
  "groovy": f_groovy,
  "h": f_h,
  "haskell": f_haskell,
  "hcl": f_hcl,
  "hpp": f_hpp,
  "html": f_html,
  "image": f_image,
  "java": f_java,
  "javascript": f_javascript,
  "json": f_json,
  "kotlin": f_kotlin,
  "less": f_less,
  "lock": f_lock,
  "lua": f_lua,
  "markdown": f_markdown,
  "nix": f_nix,
  "ocaml": f_ocaml,
  "php": f_php,
  "python": f_python,
  "r": f_r,
  "react": f_react,
  "react_ts": f_react_ts,
  "ruby": f_ruby,
  "rust": f_rust,
  "sass": f_sass,
  "scala": f_scala,
  "settings": f_settings,
  "svelte": f_svelte,
  "svg": f_svg,
  "swift": f_swift,
  "terraform": f_terraform,
  "toml": f_toml,
  "typescript": f_typescript,
  "vue": f_vue,
  "webassembly": f_webassembly,
  "xml": f_xml,
  "yaml": f_yaml,
  "zig": f_zig,
};

/** Lower-case extension → icon name (`EXTENSION_TO_ICON`). */
export const EXTENSION_TO_FILE_ICON: Record<string, string> = {
  "astro": "astro",
  "bash": "console",
  "c": "c",
  "cfg": "settings",
  "clj": "clojure",
  "conf": "settings",
  "cpp": "cpp",
  "cs": "csharp",
  "css": "css",
  "dart": "dart",
  "erl": "erlang",
  "ex": "elixir",
  "exs": "elixir",
  "gif": "image",
  "bun": "bun",
  "node": "nodejs",
  "deno": "deno",
  "dockerfile": "docker",
  "go": "go",
  "gql": "graphql",
  "gradle": "gradle",
  "graphql": "graphql",
  "groovy": "groovy",
  "h": "h",
  "hcl": "hcl",
  "hpp": "hpp",
  "hs": "haskell",
  "html": "html",
  "ico": "image",
  "ini": "settings",
  "java": "java",
  "jpeg": "image",
  "jpg": "image",
  "js": "javascript",
  "json": "json",
  "jsx": "react",
  "kt": "kotlin",
  "less": "less",
  "lock": "lock",
  "lua": "lua",
  "markdown": "markdown",
  "md": "markdown",
  "ml": "ocaml",
  "nix": "nix",
  "php": "php",
  "png": "image",
  "py": "python",
  "r": "r",
  "rb": "ruby",
  "rs": "rust",
  "scala": "scala",
  "scss": "sass",
  "sh": "console",
  "sql": "database",
  "svelte": "svelte",
  "svg": "svg",
  "swift": "swift",
  "tf": "terraform",
  "toml": "toml",
  "ts": "typescript",
  "tsx": "react_ts",
  "txt": "document",
  "vue": "vue",
  "wasm": "webassembly",
  "webp": "image",
  "xml": "xml",
  "yaml": "yaml",
  "yml": "yaml",
  "zig": "zig",
};
