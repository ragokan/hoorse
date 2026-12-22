import type { Logger } from "../logger.js";
import { existsSync, readFileSync } from "node:fs";
import { field } from "@hoorse/protocol/guards";

import { ensurePrivateFile, writePrivateFileAtomicSync } from "../private-files.js";

/** How much of a lease is used up before a renewal is written again (or half of a shorter lease). */
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

interface Subscription {
  expiresAt: number;
  principal?: string;
  /** The device asked for the Board's alerts (Sources › This device). */
  boardAlerts?: true;
}

/**
 * Store for Expo push tokens.
 *
 * Tokens are persisted to disk so pushes still work after daemon restarts.
 */
export class PushTokenStore {
  private readonly logger: Logger;
  // Each token's lease, and the person whose connection registered it when the daemon serves several.
  private subscriptions = new Map<string, Subscription>();
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly leaseMs: number;
  private readonly write: typeof writePrivateFileAtomicSync;

  constructor(
    logger: Logger,
    filePath: string,
    now: () => number,
    leaseMs: number,
    write: typeof writePrivateFileAtomicSync = writePrivateFileAtomicSync,
  ) {
    this.logger = logger.child({ component: "token-store" });
    this.filePath = filePath;
    this.now = now;
    this.leaseMs = leaseMs;
    this.write = write;
    this.loadFromDisk();
  }

  /** `boardAlerts`: what the device asked for; left out, a renewal keeps the earlier answer. */
  renewToken(token: string, principal?: string, boardAlerts?: boolean): void {
    const normalized = token.trim();
    if (!normalized) return;
    const now = this.now();
    const current = this.subscriptions.get(normalized);
    const alerts = boardAlerts === undefined ? current?.boardAlerts === true : boardAlerts;
    if (
      current !== undefined &&
      current.expiresAt - now > this.leaseMs - Math.min(RENEW_AFTER_MS, this.leaseMs / 2) &&
      current.principal === principal &&
      (current.boardAlerts === true) === alerts
    )
      return;
    const next = new Map(this.subscriptions);
    next.set(normalized, {
      expiresAt: now + this.leaseMs,
      ...(principal === undefined ? {} : { principal }),
      ...(alerts ? { boardAlerts: true as const } : {}),
    });
    this.persist(next);
    this.subscriptions = next;
    this.logger.debug({ total: this.subscriptions.size }, "Renewed token");
  }

  revokeToken(token: string): void {
    const normalized = token.trim();
    if (!normalized) return;
    if (!this.subscriptions.has(normalized)) return;
    const next = new Map(this.subscriptions);
    next.delete(normalized);
    this.persist(next);
    this.subscriptions = next;
    this.logger.debug({ total: this.subscriptions.size }, "Revoked token");
  }

  /** `allowed` keeps only the tokens of the people it allows (a token without a person never passes). */
  getActiveTokens(allowed?: (principal: string | undefined) => boolean): string[] {
    const now = this.now();
    const active = new Map(this.subscriptions);
    for (const [token, { expiresAt }] of this.subscriptions) {
      if (expiresAt <= now) {
        active.delete(token);
      }
    }
    if (active.size !== this.subscriptions.size) {
      try {
        this.persist(active);
        this.subscriptions = active;
      } catch {
        // Keep the previous state so a later send retries pruning. Expired tokens
        // are still excluded from this delivery.
      }
    }
    if (!allowed) return Array.from(active.keys());
    return Array.from(active).flatMap(([token, { principal }]) =>
      allowed(principal) ? [token] : [],
    );
  }

  /** The tokens whose devices asked for the Board's alerts. */
  getBoardAlertTokens(): string[] {
    return this.getActiveTokens().filter(
      (token) => this.subscriptions.get(token)?.boardAlerts === true,
    );
  }

  private loadFromDisk(): void {
    try {
      if (!existsSync(this.filePath)) {
        return;
      }
      ensurePrivateFile(this.filePath);
      const raw = readFileSync(this.filePath, "utf-8");
      const stored = field(JSON.parse(raw), "subscriptions");
      const loaded = new Map<string, Subscription>();
      const subscriptions: unknown[] = Array.isArray(stored) ? stored : [];
      for (const value of subscriptions) {
        const rawToken = field(value, "token");
        const rawExpiresAt = field(value, "expiresAt");
        const principal = field(value, "principal");
        if (typeof rawToken !== "string" || typeof rawExpiresAt !== "string") continue;
        const token = rawToken.trim();
        const expiresAt = Date.parse(rawExpiresAt);
        if (token && Number.isFinite(expiresAt)) {
          loaded.set(token, {
            expiresAt,
            ...(typeof principal === "string" ? { principal } : {}),
            ...(field(value, "boardAlerts") === true ? { boardAlerts: true as const } : {}),
          });
        }
      }
      this.subscriptions = loaded;

      this.logger.info({ total: this.subscriptions.size }, "Loaded push tokens");
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn({ err }, "Failed to load push tokens");
    }
  }

  private persist(subscriptions: ReadonlyMap<string, Subscription>): void {
    try {
      const payload =
        JSON.stringify(
          {
            subscriptions: Array.from(
              subscriptions,
              ([token, { expiresAt, principal, boardAlerts }]) => ({
                token,
                expiresAt: new Date(expiresAt).toISOString(),
                ...(principal === undefined ? {} : { principal }),
                ...(boardAlerts ? { boardAlerts } : {}),
              }),
            ),
          },
          null,
          2,
        ) + "\n";
      this.write(this.filePath, payload);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.warn({ err }, "Failed to persist push tokens");
      throw err;
    }
  }
}
