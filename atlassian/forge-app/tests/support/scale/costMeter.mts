/**
 * R76d operating-cost measurement helpers (LOCAL HARNESS only). A `Probe` is a before/after delta over the counters of one scale-harness world:
 * storage operations (reads, writes), bytes read and written (value bytes as the FakeKvs sees them), Jira calls and points, queue pushes, virtual invocation
 * time (harness latency constants, NOT hosted) and real wall time of the harness process (CPU of the simulation, NOT hosted). Nothing here is a hosted measurement.
 */
import type { World } from './world.mts';

export interface Delta {
  kvsReads: number; kvsWrites: number; bytesRead: number; bytesWritten: number;
  jiraCalls: number; jiraPoints: number; queuePushes: number;
  /** Operations by harness kind (get, set, query, transact, entityGet, entitySet, ...). */
  opsByKind: Record<string, number>;
  /** Largest single stored value written so far in this world (bytes). */
  largestValueBytes: number;
  wallMs: number;
}

export function probe(world: World): () => Delta {
  const m = world.meter; const b = { r: m.kvs.reads, w: m.kvs.writes, br: m.kvs.bytesRead, bw: m.kvs.bytesWritten, j: m.jira.calls, jp: m.jira.points, q: m.queue.pushes, ops: m.kvs.ops.length, t: performance.now() };
  return () => {
    const opsByKind: Record<string, number> = {};
    for (const o of m.kvs.ops.slice(b.ops)) opsByKind[o.op] = (opsByKind[o.op] ?? 0) + 1;
    return {
      kvsReads: m.kvs.reads - b.r, kvsWrites: m.kvs.writes - b.w, bytesRead: m.kvs.bytesRead - b.br, bytesWritten: m.kvs.bytesWritten - b.bw,
      jiraCalls: m.jira.calls - b.j, jiraPoints: m.jira.points - b.jp, queuePushes: m.queue.pushes - b.q, opsByKind,
      largestValueBytes: m.kvs.largestValueBytes, wallMs: Math.round(performance.now() - b.t),
    };
  };
}

/** Drops fields that are not deterministic across machines (wall time) so a committed artifact can be compared with a fresh run. */
export function withoutWall<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (k, x) => (k.startsWith('wallMs') ? undefined : x)));
}
