/**
 * Governance by exception: per-finding-class MATERIALITY of facts (pure). Replaces the global "drop every *At/*Utc key, treat every array as a set" rule.
 *
 *  - A timestamp is material unless the class's rule NAMES it as a volatile observation time (`observationTimes`). Exception expiry, approval validity, review deadline and
 *    access expiration therefore stay in the facts hash: changing one changes the fingerprint.
 *  - An array is order-significant unless the class's rule names its field in `setArrays` (declared per field; matched by key at any depth). A sequence-significant list
 *    (an approval chain, a rule order) therefore changes the hash when reordered.
 *  - A class without a registered rule gets DEFAULT_RULE: only the well-known observation-time names are dropped and no array is a set (the conservative side: a spurious
 *    "changed" is visible and harmless, a hidden material change is not).
 * Key order never matters (objects are canonicalised). Depth and canonical-JSON limits are those of `canonical`.
 */
import { canonicalStringify } from '../../../utils/canonicalJson';
import { sha256Hex, MAX_JSON_DEPTH, type JsonValue } from '../canonical';

export interface MaterialityRule {
  /** Keys that are observation times (when FirstTry looked), never material. Every other key, timestamps included, is material. */
  readonly observationTimes: readonly string[];
  /** Keys whose array value is a SET (order not significant). Every other array keeps its order. */
  readonly setArrays: readonly string[];
}
export const OBSERVATION_TIME_KEYS: readonly string[] = Object.freeze(['observedAt', 'observedAtUtc', 'collectedAt', 'collectedAtUtc', 'lastObservedAtUtc', 'fetchedAt', 'fetchedAtUtc', 'seenAt', 'seenAtUtc', 'lastSeenAtUtc', 'checkedAtUtc']);
export const DEFAULT_RULE: MaterialityRule = Object.freeze({ observationTimes: OBSERVATION_TIME_KEYS, setArrays: Object.freeze([]) as readonly string[] });
const permissionRule = (extraSets: readonly string[] = []): MaterialityRule => Object.freeze({ observationTimes: OBSERVATION_TIME_KEYS, setArrays: Object.freeze(['grants', 'groups', 'users', 'roles', 'permissions', 'grantees', ...extraSets]) });
/** Registered classes (the risk rule ids of policy/riskRules plus the ANYONE_BROWSE fixture class). A grant list is a set; everything else is ordered or material by default. */
export const MATERIALITY_RULES: Readonly<Record<string, MaterialityRule>> = Object.freeze({
  PUBLIC_PROJECT_ACCESS: permissionRule(), ANY_LOGGED_IN_BROWSE: permissionRule(), GROUP_PROJECT_ADMINISTRATION: permissionRule(), OPEN_PROJECT_ADMINISTRATION: permissionRule(), DIRECT_USER_GRANTS: permissionRule(), TEAM_MANAGED_INDICATIVE: permissionRule(), ANYONE_BROWSE: permissionRule(),
});
export const materialityRuleFor = (findingId: string, registry: Readonly<Record<string, MaterialityRule>> = MATERIALITY_RULES): MaterialityRule => registry[findingId] ?? DEFAULT_RULE;

function normalise(v: JsonValue, rule: MaterialityRule, setField: boolean, depth: number): JsonValue {
  if (depth > MAX_JSON_DEPTH) throw new Error('FACTS_TOO_DEEP');
  if (Array.isArray(v)) {
    const items = v.map(x => normalise(x, rule, false, depth + 1));
    return setField ? items.sort((a, b) => { const x = canonicalStringify(a), y = canonicalStringify(b); return x < y ? -1 : x > y ? 1 : 0; }) : items;
  }
  if (v && typeof v === 'object') {
    const o: { [k: string]: JsonValue } = {};
    for (const k of Object.keys(v).sort()) if (!rule.observationTimes.includes(k)) o[k] = normalise(v[k], rule, rule.setArrays.includes(k), depth + 1);
    return o;
  }
  return v;
}
/** Hash of the material facts of one finding under its class rule. */
export const materialFactsHash = (facts: JsonValue, rule: MaterialityRule): string => sha256Hex(canonicalStringify(normalise(facts, rule, false, 0)));
export const validateFacts = (facts: JsonValue, rule: MaterialityRule): void => { materialFactsHash(facts, rule); };
