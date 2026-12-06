











export function leaseOwnedBy(
  lease: { epoch?: string } | undefined,
  epoch: string | undefined,
): boolean {
  
  if (!lease?.epoch) return true;
  return lease.epoch === epoch;
}
