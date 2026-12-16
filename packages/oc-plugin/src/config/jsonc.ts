import { visit, type ParseError, type ParseOptions, parse as upstreamParse } from "jsonc-parser";

export { applyEdits, modify } from "jsonc-parser";

// jsonc-parser's parse() assigns properties, so a "__proto__" key runs the prototype setter
// instead of staying a data property. jsonc-parser still decides what is valid, because
// Bun.JSONC.parse also accepts trailing text, single quotes and hex numbers; Bun then builds the
// value, keeping "__proto__" as plain data. Text with an error has no value.
export function parse(
  text: string,
  errors: ParseError[] = [],
  options?: ParseOptions,
): ReturnType<typeof upstreamParse> {
  visit(
    text,
    { onError: (error, offset, length) => void errors.push({ error, offset, length }) },
    options,
  );
  if (errors.length) return undefined;
  try {
    return Bun.JSONC.parse(text);
  } catch {
    // InvalidSymbol: Bun refused text jsonc-parser accepted, so it is not trusted as valid.
    errors.push({ error: 1 as ParseError["error"], offset: 0, length: text.length });
  }
}
