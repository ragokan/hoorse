export interface Routing {
  sessionID: string;
  parentID?: string;
  forkOf?: string;
  utility: boolean;
  generation: number;
}

const syntax =
  /<cc-proxy:v1:s=([A-Za-z0-9_-]+);p=([A-Za-z0-9_-]*);f=([A-Za-z0-9_-]*);u=([01]);g=(0|[1-9][0-9]*)>/g;

function encode(id: string) {
  if (
    !id ||
    Buffer.byteLength(id) > 1024 ||
    Array.from(id).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    throw new Error("Invalid cc-proxy routing ID");
  return Buffer.from(id).toString("base64url");
}

function decode(value: string) {
  const id = Buffer.from(value, "base64url").toString("utf8");
  if (encode(id) !== value) throw new Error("Invalid cc-proxy routing marker");
  return id;
}

export function marker(route: Routing) {
  if (!Number.isSafeInteger(route.generation) || route.generation < 0)
    throw new Error("Invalid cc-proxy routing generation");
  return `<cc-proxy:v1:s=${encode(route.sessionID)};p=${route.parentID ? encode(route.parentID) : ""};f=${route.forkOf ? encode(route.forkOf) : ""};u=${route.utility ? 1 : 0};g=${route.generation}>`;
}

/** Scan both SDK transport surfaces; duplicate title markers must agree completely. */
export function stripMarkers(argv: readonly string[], initialize: string) {
  let routing: Routing | undefined;
  function clean(text: string) {
    return text.replace(syntax, (_match, session, parent, fork, utility, generation) => {
      const next: Routing = {
        sessionID: decode(session),
        ...(parent ? { parentID: decode(parent) } : {}),
        ...(fork ? { forkOf: decode(fork) } : {}),
        utility: utility === "1",
        generation: Number(generation),
      };
      if (!Number.isSafeInteger(next.generation))
        throw new Error("Invalid cc-proxy routing generation");
      if (routing && JSON.stringify(routing) !== JSON.stringify(next))
        throw new Error("Conflicting cc-proxy routing markers");
      routing = next;
      return "";
    });
  }
  const cleanArgv = argv.map(clean);
  const cleanInitialize = clean(initialize);
  return { argv: cleanArgv, initialize: cleanInitialize, routing };
}
