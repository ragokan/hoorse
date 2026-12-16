// A minimal MCP stdio client for a session's `ardia mcp` child: newline-delimited JSON-RPC,
// initialize handshake, tools/call. Kept here (no runtime dependency on an MCP SDK) so the
// Trustme plugin loads straight from the checkout with no install of its own.

export interface McpContentPart {
  type?: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface McpToolResult {
  content?: McpContentPart[];
  isError?: boolean;
}

export interface McpClient {
  callTool(
    name: string,
    args: Record<string, unknown>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<McpToolResult>;
  close(): Promise<void>;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export async function connectMcp(
  command: readonly string[],
  env: Record<string, string>,
  cwd: string,
  signal?: AbortSignal,
): Promise<McpClient> {
  const child = Bun.spawn([...command], {
    cwd,
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let closing: Promise<void> | undefined;
  let exited = false;
  let buffer = "";

  const failPending = (message: string) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
      pending.delete(id);
    }
  };

  const write = async (message: unknown) => {
    if (exited) throw new Error("Ardia MCP closed");
    child.stdin.write(JSON.stringify(message) + "\n");
    await child.stdin.flush();
  };

  const handleLine = (line: string) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message.id !== "number") return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    if (isRecord(message.error)) {
      const said = typeof message.error.message === "string" ? message.error.message : "MCP error";
      entry.reject(new Error(said));
    } else {
      entry.resolve(message.result);
    }
  };

  void (async () => {
    try {
      for await (const chunk of child.stdout) {
        buffer += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          handleLine(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
        }
      }
    } catch {
      // Stream closed; child exit settles pending calls.
    }
  })();

  void (async () => {
    await child.exited;
    exited = true;
    failPending("Ardia MCP closed");
  })();

  const request = (
    method: string,
    params: unknown,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<unknown> => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const callerSignal = options.signal;
      if (callerSignal?.aborted) {
        reject(new Error("Aborted"));
        return;
      }
      const onAbort = () => {
        const entry = pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(id);
        reject(new Error("Aborted"));
      };
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        callerSignal?.removeEventListener("abort", onAbort);
        reject(new Error("Ardia MCP timed out"));
      }, options.timeoutMs ?? 30_000);
      pending.set(id, {
        resolve: (value) => {
          callerSignal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (error) => {
          callerSignal?.removeEventListener("abort", onAbort);
          reject(error);
        },
        timer,
      });
      callerSignal?.addEventListener("abort", onAbort, { once: true });
      write({ jsonrpc: "2.0", id, method, params }).catch((error: unknown) => {
        const entry = pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(error instanceof Error ? error : new Error("Ardia MCP write failed"));
      });
    });
  };

  try {
    await request(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "trustme", version: "1" },
      },
      { timeoutMs: 30_000, signal },
    );
    await write({ jsonrpc: "2.0", method: "notifications/initialized" });
  } catch (error) {
    await closeChild();
    throw error;
  }

  async function closeChild() {
    if (closing) return closing;
    closing = (async () => {
      if (exited) return;
      const killer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      try {
        try {
          await child.stdin.end();
        } catch {
          // Already closed.
        }
        await child.exited;
      } finally {
        clearTimeout(killer);
      }
    })();
    return closing;
  }

  return {
    async callTool(name, args, options = {}) {
      const result = await request(
        "tools/call",
        { name, arguments: args },
        { timeoutMs: options.timeoutMs ?? 60_000, signal: options.signal },
      );
      if (!isRecord(result)) throw new Error("Ardia MCP sent no result");
      const content = Array.isArray(result.content)
        ? result.content.filter(isRecord).map((part) => ({
            type: typeof part.type === "string" ? part.type : undefined,
            text: typeof part.text === "string" ? part.text : undefined,
            data: typeof part.data === "string" ? part.data : undefined,
            mimeType: typeof part.mimeType === "string" ? part.mimeType : undefined,
          }))
        : [];
      return { content, ...(result.isError === true ? { isError: true } : {}) };
    },
    close: async () => {
      failPending("Ardia MCP closed");
      await closeChild();
    },
  };
}
