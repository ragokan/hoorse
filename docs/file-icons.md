# File icons

Use [FileIcon](../packages/app/src/ui/icons/FileIcon.tsx) for file icons across the app. Use the vendored Material Icon Theme SVGs in `assets/icons/files/` rather than adding a runtime dependency on the upstream theme. Keep the registry (`file-icon-registry.ts`) out of the startup bundle; don’t import it directly into UI surfaces.

Reuse these icons for Machine’s standalone runtimes. App bundle icons are host assets and must bypass the file-icon palette adjustment.

## Source and color

Keep the vendored SVGs faithful to the upstream shapes. Keep extension mappings and the generic fallback in `file-icon-registry.ts`, not in this doc.

File icons share rows with status and diff metadata, so every colour in a vendored SVG is toned by scaling OKLab chroma uniformly (to 0.65) without changing lightness. HSL saturation does not give comparable results for yellow and blue. Do not add per-icon color exceptions.

## Adding an icon

Inspect the upstream theme’s manifest and SVG in a scratch directory. Tone its colours the same way (chroma 0.65, lightness unchanged), add it to `assets/icons/files/`, add its import and extension mapping to `file-icon-registry.ts`, and compare the result alongside existing icons. Check raw SVG fidelity separately from displayed color. Run the relevant [app tests](testing.md#runners), then typecheck and lint.
