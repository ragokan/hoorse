// sign-android.sh with stand-ins for zipalign and apksigner: an APK signed by any other key is not handed out.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./lib";

const KEY = "ab".repeat(32);
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sign(printed: string, expected: string[]) {
  const root = mkdtempSync(join(tmpdir(), "trustme-sign-"));
  roots.push(root);
  const put = (name: string, text: string) => {
    writeFileSync(join(root, name), text, { mode: 0o755 });
    return join(root, name);
  };
  put("zipalign", "#!/bin/sh\nexit 0\n");
  put(
    "apksigner",
    `#!/bin/sh
if [ "$1" = sign ]; then
  while [ "$1" != --out ]; do shift; done
  cp "$3" "$2"
else
  printf 'Verifies\\nNumber of signers: 1\\n${printed}'
fi\n`,
  );
  const out = join(root, "out.apk");
  const script = join(import.meta.dir, "sign-android.sh");
  const files = [put("in.apk", "apk"), out, put("keystore", "k"), "alias", put("password", "p")];
  const result = run(["zsh", "-f", script, ...files, root, ...expected]);
  return { code: result.code, out: result.stdout + result.stderr, signed: existsSync(out) };
}

test.skipIf(process.platform !== "darwin")(
  "only an APK with the expected certificate is handed out",
  () => {
    const colons = KEY.toUpperCase().match(/../g)!.join(":");
    for (const line of [
      `Signer #1 certificate SHA-256 digest: ${KEY}\\n`,
      `V2 Signer: certificate SHA-256 digest: ${KEY}\\nV3 Signer: certificate SHA-256 digest: ${KEY}\\nSource Stamp Signer certificate SHA-256 digest: ${"cd".repeat(32)}\\n`,
    ])
      expect(sign(line, [colons])).toMatchObject({ code: 0, signed: true });
    const other = `Signer #1 certificate SHA-256 digest: ${"cd".repeat(32)}\\n`;
    expect(sign(other, [KEY])).toEqual({
      code: 1,
      out: expect.stringContaining("not signed by"),
      signed: false,
    });
    expect(sign("", [KEY])).toMatchObject({ code: 1, signed: false });
    // Without a certificate to expect, nothing is signed.
    expect(sign(`Signer #1 certificate SHA-256 digest: ${KEY}\\n`, [])).toMatchObject({
      code: 1,
      signed: false,
    });
  },
);
