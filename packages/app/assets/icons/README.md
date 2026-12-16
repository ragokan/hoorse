# Icon assets

- `lucide/` and the `lucide-*` folders: Lucide glyphs generated from the `lucide` package by
  `src/ui/icons/generate-icons.mjs` (run in `packages/app`), which also writes
  `src/ui/icons/registry.ts`. The icon list and stroke exceptions are in the generator
  ([design.md](../../docs/design.md) §9).
- `custom/`: one-color marks: provider marks kept as hand-maintained SVGs, and the glyphs the generator draws itself. They are template images: the `#000000`
  fill is tinted with the theme color ([provider marks](../../../../docs/design.md#provider-marks)).
- `custom/opendesign.svg` is OpenDesign's own mark, `/favicon.svg` from
  [open-design.ai](https://open-design.ai) (read 2026-12-08). The project's files are Apache-2.0;
  "OpenDesign" and its logo belong to the project's owners.
- `custom/architect.svg` is Architect Inference's own mark, `/favicon.svg` from
  [inference.ai.exchange](https://inference.ai.exchange) (read 2026-12-15), drawn as one evenodd path:
  the tile with the prompt cut out. The brand kit at architect.co/brand states no licence and asks
  that marks be used as provided; "Architect Inference" and its logo belong to Architect Financial
  Technologies Inc.
- `custom/bifrost.svg` is Bifrost's own mark, `docs/favicon.png` from
  [github.com/maximhq/bifrost](https://github.com/maximhq/bifrost) (read 2026-12-16): the square tile with the
  five-block glyph cut out, scaled uniformly into the 32 box. The repository's files are Apache-2.0; "Bifrost" and
  its logo belong to its owners, Maxim AI.
- `files/`: the Material file icons, toned by OKLab desaturation, picked by `src/ui/icons/file-icon-registry.ts`.
  See [file icons](../../../../docs/file-icons.md) for maintenance rules.
