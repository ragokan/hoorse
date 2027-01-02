/** For an `await using` declaration: closes the resource when the scope ends, however it ends. */
export function closing<T extends { close(): unknown }>(resource: T): T & AsyncDisposable {
  return Object.assign(resource, {
    [Symbol.asyncDispose]: async () => void (await resource.close()),
  });
}

/** For an `await using` declaration: stops a Bun server and its open connections when the scope ends. */
export function stopping<T extends { stop(closeActiveConnections?: boolean): unknown }>(
  server: T,
): T & AsyncDisposable {
  return Object.assign(server, {
    [Symbol.asyncDispose]: async () => void (await server.stop(true)),
  });
}
