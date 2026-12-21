import { inferTargetKind, matchAllowedTarget, type AllowedTargetRule } from './config.js';
import type { FreebaseClient } from './freebase-client.js';
import type { ParsedRoom } from './room-name.js';

export interface DynamicTargetManagerOptions {
  readonly staticRules: readonly AllowedTargetRule[];
  readonly configTable?: string;
  readonly serviceToken?: string;
  readonly pollIntervalMs: number;
  readonly freebaseClient: Pick<FreebaseClient, 'fetchDynamicTargets'>;
  readonly onError?: (error: unknown) => void;
}

/**
 * Manages static allowed target rules merged with optional polled rules from
 * a Freebase config table (e.g. `realtime_targets`).
 */
export class DynamicTargetManager {
  private readonly staticRules: readonly AllowedTargetRule[];
  private readonly configTable?: string;
  private readonly serviceToken?: string;
  private readonly pollIntervalMs: number;
  private readonly freebaseClient: Pick<FreebaseClient, 'fetchDynamicTargets'>;
  private readonly onError?: (error: unknown) => void;

  private dynamicRules: readonly AllowedTargetRule[] = [];
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private isRefreshing = false;

  constructor(options: DynamicTargetManagerOptions) {
    this.staticRules = [...options.staticRules];
    if (options.configTable !== undefined) {
      this.configTable = options.configTable;
    }
    if (options.serviceToken !== undefined) {
      this.serviceToken = options.serviceToken;
    }
    this.pollIntervalMs = options.pollIntervalMs;
    this.freebaseClient = options.freebaseClient;
    if (options.onError !== undefined) {
      this.onError = options.onError;
    }
  }

  getEffectiveRules(): readonly AllowedTargetRule[] {
    const merged = new Map<string, AllowedTargetRule>();

    for (const rule of this.staticRules) {
      const kind = rule.targetKind ?? inferTargetKind(rule.target);
      merged.set(`${kind}:${rule.target}`, rule);
    }

    for (const rule of this.dynamicRules) {
      const kind = rule.targetKind ?? inferTargetKind(rule.target);
      merged.set(`${kind}:${rule.target}`, rule);
    }

    return Array.from(merged.values());
  }

  matchRoom(room: ParsedRoom): AllowedTargetRule | null {
    return matchAllowedTarget(room, this.getEffectiveRules());
  }

  async refreshNow(): Promise<void> {
    if (
      this.configTable === undefined ||
      this.serviceToken === undefined ||
      this.isRefreshing
    ) {
      return;
    }

    this.isRefreshing = true;
    try {
      const fetched = await this.freebaseClient.fetchDynamicTargets(
        this.configTable,
        this.serviceToken,
      );
      this.dynamicRules = fetched;
    } catch (error: unknown) {
      this.onError?.(error);
    } finally {
      this.isRefreshing = false;
    }
  }

  start(): void {
    if (this.configTable === undefined || this.serviceToken === undefined) {
      return;
    }
    if (this.pollTimer !== null) {
      return;
    }

    void this.refreshNow();
    this.pollTimer = setInterval(() => {
      void this.refreshNow();
    }, this.pollIntervalMs);
    this.pollTimer.unref();
  }

  stop(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
