/** Counters shared by all doubles of one world: calls, points, bytes, storage operations, queue events, invocations. Pure data, no behaviour. */
export interface EndpointCounters { calls: number; points: number; rejected: number }

export type KvsOpKind = 'get' | 'set' | 'delete' | 'batchDelete' | 'query' | 'transact' | 'entityGet' | 'entitySet' | 'entityDelete';

export interface KvsOpRecord {
  /** 1-based sequence among WRITE operations (set, delete, batchDelete, transact, entity set/delete); 0 for reads. */
  writeSeq: number;
  /** 1-based sequence among all operations. */
  seq: number;
  op: KvsOpKind;
  keys: string[];
  bytes: number;
  atMs: number;
  outcome: 'APPLIED' | 'REJECTED' | 'FAILED_BEFORE_APPLY' | 'APPLIED_THEN_FAILED' | 'APPLIED_THEN_KILLED' | 'KILLED_BEFORE_APPLY';
  error?: string;
}

export class Meter {
  jira = { calls: 0, points: 0, rejected429: 0, bytes: 0, byEndpoint: {} as Record<string, EndpointCounters>, byStatus: {} as Record<string, number> };
  kvs = { reads: 0, writes: 0, readUnits: 0, writeUnits: 0, bytesRead: 0, bytesWritten: 0, rejected: 0, refusedReads: 0, peakReadUnitsPerMinute: 0, refusedWrites: 0, largestValueBytes: 0, largestValueKey: '' as string, ops: [] as KvsOpRecord[] };
  queue = { pushes: 0, events: 0, deliveries: 0, duplicateDeliveries: 0, rejectedPushes: 0, maxCyclicDepth: 0 };

  jiraCall(endpoint: string, status: number, points: number, bytes: number): void {
    this.jira.calls++;
    this.jira.bytes += bytes;
    const e = (this.jira.byEndpoint[endpoint] ??= { calls: 0, points: 0, rejected: 0 });
    e.calls++;
    e.points += points;
    this.jira.points += points;
    this.jira.byStatus[String(status)] = (this.jira.byStatus[String(status)] ?? 0) + 1;
    if (status === 429) { this.jira.rejected429++; e.rejected++; }
  }

  kvsValue(key: string, bytes: number): void {
    if (bytes > this.kvs.largestValueBytes) { this.kvs.largestValueBytes = bytes; this.kvs.largestValueKey = key; }
  }

  /** Write operations in the order they were attempted. */
  writeOps(): KvsOpRecord[] { return this.kvs.ops.filter((o) => o.writeSeq > 0); }
  /** Write operations other than claims on the installation read ledger (READ_BUDGET family). A reader that claims its storage units writes that ledger key and nothing else; "no storage write" assertions of read-only paths count everything but those claims. */
  workWriteOps(): KvsOpRecord[] { return this.writeOps().filter((o) => !(o.keys.length > 0 && o.keys.every((k) => k.startsWith('ft:gov:v1:rbud:')))); }

  reset(): void {
    this.jira = { calls: 0, points: 0, rejected429: 0, bytes: 0, byEndpoint: {}, byStatus: {} };
    this.kvs = { reads: 0, writes: 0, readUnits: 0, writeUnits: 0, bytesRead: 0, bytesWritten: 0, rejected: 0, refusedReads: 0, peakReadUnitsPerMinute: 0, refusedWrites: 0, largestValueBytes: 0, largestValueKey: '', ops: [] };
    this.queue = { pushes: 0, events: 0, deliveries: 0, duplicateDeliveries: 0, rejectedPushes: 0, maxCyclicDepth: 0 };
  }
}
