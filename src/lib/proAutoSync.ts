import { proSyncSyncNow } from '../db/queries';
import type { ProSyncResult, ProSyncStatus } from '../types/models';

export const AUTO_SYNC_DEBOUNCE_MS = 15_000;
export const AUTO_SYNC_INTERVAL_MS = 180_000;
export const AUTO_SYNC_MAX_BACKOFF_MS = 15 * 60_000;

export type ProAutoSyncVisualState = 'synced' | 'syncing' | 'offline';

export function isProAutoSyncEligible(status: ProSyncStatus | null | undefined): boolean {
  if (!status || !status.connected || !status.hasE2eeKey) return false;
  return (
    status.licenseStatus === 'active' ||
    status.licenseStatus === 'grace' ||
    Boolean(status.gracePeriod)
  );
}

export function calcProSyncBackoffMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return 0;
  return Math.min(AUTO_SYNC_MAX_BACKOFF_MS, 30_000 * 2 ** (consecutiveFailures - 1));
}

let inFlightSync: Promise<ProSyncResult> | null = null;

export async function runProSyncGuarded(options?: {
  joinIfRunning?: boolean;
  syncFn?: () => Promise<ProSyncResult>;
}): Promise<{ skipped: true } | { skipped: false; result: ProSyncResult }> {
  if (inFlightSync) {
    if (options?.joinIfRunning) {
      const result = await inFlightSync;
      return { skipped: false, result };
    }
    return { skipped: true };
  }
  const fn = options?.syncFn ?? proSyncSyncNow;
  const run = fn();
  inFlightSync = run;
  try {
    const result = await run;
    return { skipped: false, result };
  } finally {
    if (inFlightSync === run) {
      inFlightSync = null;
    }
  }
}
