const who = { accountId: 'SYN_admin' };
/** Calls ft_collectInventory_v1 with ONE client request id until it ends (IN_PROGRESS and WAITING_QUOTA continue). */
export async function collectInventoryAll(a: any, id: string, maxCalls = 40): Promise<{ last: any; calls: number }> {
  let last: any; let calls = 0;
  for (; calls < maxCalls;) { last = await a.call('ft_collectInventory_v1', { clientRequestId: id }, who); calls++; if (!last.ok || !['IN_PROGRESS', 'WAITING_QUOTA'].includes(last.data.status)) break; if (last.data.status === 'WAITING_QUOTA') await a.rt.world.advance(last.data.retryAfterSeconds * 1000); }
  return { last, calls };
}
