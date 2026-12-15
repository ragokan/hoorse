# NSH issues

Ledger of issues Hoorse filed on [NSH](https://github.com/longbridge/nsh) or waits on, with what
Hoorse does about each. Hoorse builds on NSH nightly `ec27ee3`, pinned in
`packages/app/nsh.lock` ([app guide](../packages/app/AGENTS.md#nsh-version)). States were read from
GitHub on 2026-12-15.

## Filing

- File only a confirmed bug that has a minimal runnable repro on the current nightly. Search open
  and closed issues for a duplicate first.
- Feature requests and comments on other people's issues go through the maintainer.
- Leave device IDs, IPs, hostnames, emails and account names out of the text. Use placeholders
  such as `<iPad UDID>`.
- Add the issue here with its state and the workaround it justifies.

## Re-check when the NSH pin moves

1. Run `gh issue view <n> -R longbridge/nsh` for each row in the first two tables.
2. Run each issue's repro on the new nightly.
3. When it passes, remove the workaround named in the row and move the row to
   [Resolved](#resolved).

## Open, or fixed after the pin

| Issue                                                  | Summary                                                                                                                          | State                                                 | Hoorse workaround                                                                                                                                                                                                                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#6107](https://github.com/longbridge/nsh/issues/6107) | Android: `Scroll` never calls `onPress` for a tap on the scroller                                                                | Closed; fixed by #6129, which is newer than `ec27ee3` | The image viewer reads a still single-finger tap from the capture touch events and ignores the `onPress` that follows (`packages/app/src/ui/controls/zoomable-image.tsx`; its comment names the parts). Delete that path and keep `onPress` once the pin has #6129. |
| [#6062](https://github.com/longbridge/nsh/issues/6062) | Android strokes a 1 dp border across 3 device rows at some densities                                                             | Closed; fixed by #6070, which is newer than `ec27ee3` | None. After the pin moves, re-measure phone hairlines.                                                                                                                                                                                                              |
| [#5362](https://github.com/longbridge/nsh/issues/5362) | A warm `nsh package` relinks the fat-LTO runner (about 100 s) because `rust-describe/*/main.rs` is rewritten with the same bytes | Closed on 2026-12-10 without a comment                | `packages/app/scripts/package-macos.sh` still records the relink and offers `--local` for fast rebuilds. Re-test on the pinned nightly; if warm packages no longer relink, delete the note.                                                                         |
| [#6090](https://github.com/longbridge/nsh/issues/6090) | Run `nsh test` / `nsh run --target ios` on a physical iPhone or iPad                                                             | Open; the maintainers agree in direction              | iOS tests run on the iOS simulator and Android tests on the emulator ([mobile contract](../packages/app/docs/mobile.md#testing)). A physical iPad only gets signed packages.                                                                                        |
| [#6172](https://github.com/longbridge/nsh/issues/6172) | `TextView` code block action ("Copy code") is 24 × 24 with no hit slop                                                           | Open; the fix, #6177, is not merged                   | None.                                                                                                                                                                                                                                                               |
| [#5779](https://github.com/longbridge/nsh/issues/5779) | macOS `Input`: a `spellCheck` option separate from `autoCorrect`                                                                 | Open                                                  | Text fields default to `autoCorrect: false` (`packages/app/src/ui/controls/fields.tsx`), so macOS shows no spelling underline in them.                                                                                                                              |
| [#4751](https://github.com/longbridge/nsh/issues/4751) | `TextView`: let an app react to the pointer entering and leaving a link (not filed by Hoorse)                                    | Open                                                  | None. Link hover feedback is whatever `TextView` draws itself.                                                                                                                                                                                                      |
| [#6252](https://github.com/longbridge/nsh/issues/6252) | macOS `Input` ignores `fontSmoothing` (`antialiased`), so its text draws heavier than `Text`                                     | Open                                                  | `COMPOSER_TEXT_WEIGHT_CLASS` in `packages/app/src/ui/text.tsx` steps the native-macOS composer input to 400; remove the Mac branch and use the chat body token (`font-book`, 500) when #6252 is fixed.                                                              |

## Closed without a change Hoorse relies on

| Issue                                                                                                          | Summary                                                                            | Hoorse behavior                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#6173](https://github.com/longbridge/nsh/issues/6173)                                                         | Cargo features that differ by command (on for `nsh test`, off for `nsh package`)   | Not planned. `packages/app/native/fakes-build.rs` keeps the headless fakes (`hoorse-local-daemon`, `hoorse-secure-store`) out of packages by reading the Cargo profile from `OUT_DIR`, and `packages/app/scripts/check-package-fakes.mjs` fails a package that still holds one. NSH suggests registering the fakes behind `#[cfg(debug_assertions)]`. |
| [#6171](https://github.com/longbridge/nsh/issues/6171)                                                         | Theme syntax keys for a diff fence's added and removed lines and for storage words | Not planned. Code colors use the eight `syntax` keys that exist (`packages/app/theme.json`).                                                                                                                                                                                                                                                          |
| [#6030](https://github.com/longbridge/nsh/issues/6030), [#5695](https://github.com/longbridge/nsh/issues/5695) | `TextView`: link-scoped context menu items, and a long press on a link on touch    | Not planned. The Mac sets one file-link menu on a reply's `TextView`; touch has no link menu ([timeline README](../packages/app/src/features/timeline/README.md)).                                                                                                                                                                                    |

## Resolved

Fixed in nightly `ec27ee3` or earlier:

| Issue                                                              | Summary                                                                        | What Hoorse did                                                              |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| [#5814](https://github.com/longbridge/nsh/issues/5814) (fix #6034) | `ContextMenu` `closeOnPressOutside`                                            | Session rows use the prop.                                                   |
| [#6028](https://github.com/longbridge/nsh/issues/6028) (fix #6031) | Android: a removed scroll view's sticky cells and effects stayed in `Mounter`  | Restored `SCROLLBAR_THEME` on phones.                                        |
| [#6050](https://github.com/longbridge/nsh/issues/6050) (fix #6065) | An app theme can set the colors of code in `TextView`, `Editor` and `DiffView` | Themes carry Monokai Pro syntax colors.                                      |
| [#5966](https://github.com/longbridge/nsh/issues/5966) (fix #5968) | `ContextMenu`: a release before the due hold timer cancelled the long press    | No workaround needed.                                                        |
| [#5492](https://github.com/longbridge/nsh/issues/5492) (fix #5499) | A read-only `Editor` raised the soft keyboard                                  | No workaround needed.                                                        |
| [#5993](https://github.com/longbridge/nsh/pull/5993)               | Storage appends changes to a log instead of rewriting every key                | Described in the [native README](../packages/app/src/core/native/README.md). |
