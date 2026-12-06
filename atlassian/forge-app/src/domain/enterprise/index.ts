/** Lane 1 enterprise contracts (pure TypeScript, deterministic, no I/O). See each module header for its invariants. */
export * from './canonical';
export * from './actorRef';
export * from './evidenceRef';
export * from './projectIdentity';
export * from './governanceRecord';
export * from './policyVersion';
export * from './exceptionStatus';
export * from './storageKeys';
export * from './shardedEvidence';
export * from './orphanAnalysis';
export * from './historyPages';
export * from './sharedContracts';
export * from './kvPort';
export * from './runManifest';
export * from './jobRecord';
export * from './publication';
export * from './publicationOrphans';
export * from './runKeys';
export * from './dualRead';
export * from './resourceIdentity';
// Two modules export `JobStateName` with different meanings (shardedEvidence: DRAFT/COMMITTED/ABANDONED; sharedContracts: the nine collection job states).
// The barrel resolves the ambiguity explicitly and additively: the original name keeps the Lane 1 meaning, the shared one is also exported as CollectionJobStateName.
export type { JobStateName } from './shardedEvidence';
export type { JobStateName as CollectionJobStateName } from './sharedContracts';
