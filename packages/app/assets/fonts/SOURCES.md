# Bundled fonts

The Mac app (and the desktop web app) ships Geist, Geist Mono and Inter as variable fonts (weight axis `wght`) in WOFF2;
the iOS and Android packages ship none (they draw the system font). At launch only the saved bundled choices are
registered, before the root mounts (`src/ui/appearance/bundled-fonts.ts`, `store.prepareBundledFonts`); System registers
none and other choices register on demand from Settings. The licence files ship beside them, kept in the build by
`?url` imports in `src/ui/appearance/font-files.ts`, which the mobile packages swap for `font-files-none.ts`. Each file is copied unmodified from the official release archive named below.

| File | Family registered in NSH | Source in archive | Version | Licence |
|---|---|---|---|---|
| `Geist-Variable.woff2` | Geist | `geist-font/Geist/webfonts/Geist[wght].woff2` | v1.10.0 | SIL OFL 1.1 (`OFL-Geist.txt`) |
| `GeistMono-Variable.woff2` | Geist Mono | `geist-font/GeistMono/webfonts/GeistMono[wght].woff2` | v1.10.0 | SIL OFL 1.1 (`OFL-Geist.txt`) |
| `Inter-Variable.woff2` | Inter Variable | `web/InterVariable.woff2` | v4.1 | SIL OFL 1.1 (`OFL-Inter.txt`) |
| `OFL-Geist.txt` | — | `geist-font/OFL.txt` | v1.10.0 | SIL OFL 1.1 |
| `OFL-Inter.txt` | — | `LICENSE.txt` | v4.1 | SIL OFL 1.1 |

Inter 4.1's variable font registers under the family `Inter Variable` (its name table); Settings › Appearance lists it
as "Inter" and resolves it to that family.

## Sources and hashes

### Geist and Geist Mono v1.10.0

- Release: https://github.com/vercel/geist-font/releases/tag/v1.10.0
- Archive: `geist-font-v1.10.0.zip` — https://github.com/vercel/geist-font/releases/download/v1.10.0/geist-font-v1.10.0.zip
- Archive SHA-256: `d1d0044f445342e257e83689207d38c0ebb027906b37f353d31ffb773af13232`
- Licence: SIL Open Font License 1.1 (https://openfontlicense.org)

| File | Bytes | SHA-256 |
|---|---|---|
| `Geist-Variable.woff2` | 69,764 | `67bf41ef6cef0fc7d3e1e5abe1e04e1e1d4ba0792ae2da13658b72c1b6b7c2ef` |
| `GeistMono-Variable.woff2` | 71,196 | `a3046bc79f8898944237f1a313717eb814d269de934e00f8ab9501d473f84c6e` |
| `OFL-Geist.txt` | 4,384 | `021caa749f89fecd7c2e40a50499de29e84d2bc19251659b47d499c2fbfffc17` |

### Inter v4.1

- Release: https://github.com/rsms/inter/releases/tag/v4.1
- Archive: `Inter-4.1.zip` — https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip
- Archive SHA-256: `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`
- Licence: SIL Open Font License 1.1 (http://scripts.sil.org/OFL)

| File | Bytes | SHA-256 |
|---|---|---|
| `Inter-Variable.woff2` | 352,240 | `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3` |
| `OFL-Inter.txt` | 4,380 | `262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a` |
