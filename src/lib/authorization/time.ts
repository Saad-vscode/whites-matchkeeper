/** Host-owned UTC-seconds high-water observation. Persist nextHighWater even
 * when authorization is denied; no data/queue mutation or clock reset here. */
export function observeOfflineTime(now: number, highWater: number): { usable: boolean; nextHighWater: number } {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(highWater) || highWater < 0)
    throw new Error("invalid offline clock state");
  return {usable:now >= highWater, nextHighWater:Math.max(now,highWater)};
}
