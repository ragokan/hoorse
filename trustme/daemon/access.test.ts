import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccessCerts, verifyAccess } from "./access";
import { People } from "./people";

const TEAM = "household.cloudflareaccess.com";
const AUD = "aud-fixture";

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "trustme-access-"));
  const file = join(dir, "people.json");
  await writeFile(
    file,
    JSON.stringify({
      access: { team: TEAM, aud: [AUD] },
      local: "alex",
      people: [
        { id: "alex", name: "Alex", email: "Alex@Example.test", seesAll: true },
        { id: "sam", name: "Sam", email: "sam@example.test" },
        { id: "robin", name: "Robin", serviceTokens: ["token-robin.access"] },
      ],
    }),
  );
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  let fetches = 0;
  let now = 1_000_000;
  const certs = new AccessCerts(
    (team) => `https://${team}/certs`,
    Object.assign(
      async () => {
        fetches++;
        return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
      },
      { preconnect: () => {} },
    ),
    () => now,
  );
  const sign = async (claims: Record<string, unknown>, kid = "k1") => {
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const head = `${part({ alg: "RS256", kid })}.${part(claims)}`;
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(head),
    );
    return `${head}.${Buffer.from(signature).toString("base64url")}`;
  };
  const base = { iss: `https://${TEAM}`, aud: [AUD], exp: 2_000, nbf: 900 };
  return {
    dir,
    people: new People(file),
    certs,
    sign,
    base,
    fetches: () => fetches,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("a signed-in email or a service token names its person; anything else is refused", async () => {
  const f = await fixture();
  try {
    const at = 1_000_000;
    const verify = (token: string | null) => verifyAccess(token, f.people, f.certs, at);
    expect(await verify(await f.sign({ ...f.base, email: "alex@example.test" }))).toMatchObject({
      person: { id: "alex" },
    });
    expect(await verify(await f.sign({ ...f.base, email: "SAM@example.test" }))).toMatchObject({
      person: { id: "sam" },
    });
    expect(
      await verify(await f.sign({ ...f.base, common_name: "token-robin.access" })),
    ).toMatchObject({ person: { id: "robin" } });
    expect(await verify(await f.sign({ ...f.base, email: "stranger@example.test" }))).toEqual({
      refused: "not a household member",
    });
    expect(
      await verify(await f.sign({ ...f.base, aud: ["other"], email: "sam@example.test" })),
    ).toEqual({ refused: "wrong Access audience" });
    expect(
      await verify(
        await f.sign({
          ...f.base,
          iss: "https://other.cloudflareaccess.com",
          email: "sam@example.test",
        }),
      ),
    ).toEqual({ refused: "wrong Access issuer" });
    expect(await verify(await f.sign({ ...f.base, exp: 900, email: "sam@example.test" }))).toEqual({
      refused: "expired Access assertion",
    });
    expect(await verify(null)).toEqual({ refused: "no Access assertion" });
    const good = await f.sign({ ...f.base, email: "sam@example.test" });
    const [head, , signature] = good.split(".");
    const forged = `${head}.${Buffer.from(JSON.stringify({ ...f.base, email: "alex@example.test" })).toString("base64url")}.${signature}`;
    expect(await verify(forged)).toEqual({ refused: "bad Access signature" });
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});

test("an unknown signing key refetches the team's certs at most once a minute", async () => {
  const f = await fixture();
  try {
    const token = await f.sign({ ...f.base, email: "sam@example.test" }, "k2");
    expect(await verifyAccess(token, f.people, f.certs, 1_000_000)).toEqual({
      refused: "unknown Access signing key",
    });
    expect(await verifyAccess(token, f.people, f.certs, 1_000_000)).toEqual({
      refused: "unknown Access signing key",
    });
    expect(f.fetches()).toBe(1);
    f.advance(61_000);
    await verifyAccess(token, f.people, f.certs, 1_000_000);
    expect(f.fetches()).toBe(2);
  } finally {
    await rm(f.dir, { recursive: true, force: true });
  }
});
