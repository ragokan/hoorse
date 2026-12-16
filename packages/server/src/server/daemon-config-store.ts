import { createLimit } from "../utils/limit.js";
import { MutableDaemonConfigSchema, type MutableDaemonConfig } from "@hoorse/protocol/messages";
import {
  loadPersistedConfigAsync,
  type LoggerLike,
  type PersistedConfig,
} from "./persisted-config.js";
export type { MutableDaemonConfig };
export interface DaemonConfigReloadResult {
  appliedPaths: string[];
  restartRequiredPaths: string[];
  overrideControlledPaths: string[];
}
export interface DaemonConfigReloadSource {
  resolve(persisted: PersistedConfig): {
    mutable: MutableDaemonConfig;
    overrideControlledPaths: readonly string[];
    reloadablePaths: readonly string[];
  };
}
function valueAt(config: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined,
      config,
    );
}
function changedPaths(before: unknown, after: unknown, prefix = ""): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const beforeObject =
    before !== null && typeof before === "object" && !Array.isArray(before)
      ? (before as Record<string, unknown>)
      : undefined;
  const afterObject =
    after !== null && typeof after === "object" && !Array.isArray(after)
      ? (after as Record<string, unknown>)
      : undefined;
  if (
    (beforeObject && (afterObject || after === undefined)) ||
    (afterObject && before === undefined)
  )
    return [
      ...new Set([...Object.keys(beforeObject ?? {}), ...Object.keys(afterObject ?? {})]),
    ].flatMap((key) =>
      changedPaths(beforeObject?.[key], afterObject?.[key], prefix ? `${prefix}.${key}` : key),
    );
  return [prefix];
}
export class DaemonConfigStore {
  private current: MutableDaemonConfig;
  private readonly startupPersisted: PersistedConfig;
  private readonly fields = new Map<string, Set<(value: unknown) => void>>();
  private readonly serialize = createLimit(1);
  constructor(
    private readonly hoorseHome: string,
    initial: MutableDaemonConfig,
    private readonly logger?: LoggerLike,
    private readonly options: {
      startupPersisted?: PersistedConfig;
      reloadSource?: DaemonConfigReloadSource;
    } = {},
  ) {
    this.current = MutableDaemonConfigSchema.assert(initial);
    this.startupPersisted = options.startupPersisted ?? {};
  }
  get(): MutableDaemonConfig {
    return structuredClone(this.current);
  }
  onFieldChange(path: string, listener: (value: unknown) => void): () => void {
    let handlers = this.fields.get(path);
    if (!handlers) {
      handlers = new Set();
      this.fields.set(path, handlers);
    }
    handlers.add(listener);
    return () => {
      handlers.delete(listener);
    };
  }
  private apply(next: MutableDaemonConfig): void {
    const previous = this.current;
    this.current = next;
    for (const [path, handlers] of this.fields)
      if (JSON.stringify(valueAt(previous, path)) !== JSON.stringify(valueAt(next, path)))
        for (const handler of handlers) handler(valueAt(next, path));
  }

  reload(): Promise<DaemonConfigReloadResult> {
    return this.serialize(async () => {
      const persisted = await loadPersistedConfigAsync(this.hoorseHome, this.logger);
      const source = this.options.reloadSource;
      if (!source) throw new Error("Daemon configuration reload is unavailable");
      const resolved = source.resolve(persisted);
      const changed = changedPaths(this.current, resolved.mutable);
      const paths = changedPaths(this.startupPersisted, persisted);
      const restartRequiredPaths = paths.filter(
        (path) =>
          !resolved.reloadablePaths.some((key) => path === key || path.startsWith(key + ".")) &&
          !resolved.overrideControlledPaths.some(
            (key) => path === key || path.startsWith(key + "."),
          ),
      );
      this.apply(MutableDaemonConfigSchema.assert(resolved.mutable));
      return {
        appliedPaths: changed.map((path) => `daemon.${path}`),
        restartRequiredPaths,
        overrideControlledPaths: [...resolved.overrideControlledPaths],
      };
    });
  }
}
