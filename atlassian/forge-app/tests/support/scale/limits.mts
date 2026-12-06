/**
 * Platform limits enforced by the scale-harness doubles. The table lives in the C5 shared module (src/domain/enterprise/platformLimits.ts) so that product code
 * and the harness cannot drift; this file only re-exports it (R66).
 */
export * from '../../../src/domain/enterprise/platformLimits';
