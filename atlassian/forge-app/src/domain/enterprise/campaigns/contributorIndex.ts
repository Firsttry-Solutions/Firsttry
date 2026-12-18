/**
 * R77 FUTUREINT: bounded campaign contributor index. Sign-off separation of duties asks "did this approver ever hold an item of this campaign?". Answering that by reading every item (and its
 * attribution link and decision ledger) costs about 4 storage reads per item, ~4000 for the largest campaign (1000 items): beyond one UI invocation. Instead each assignment writes one create-only
 * cell per (campaign, person-token) BEFORE the item revision is written (a failed item write leaves a conservative extra cell, never a missing one), and the sign-off check is two reads plus one
 * one-row listing, whatever the campaign size.
 *
 *  - Lives in the existing CAMPAIGN_PRIORITY_INDEX family (ft:gov:v1:cpx:ctr:...): registered, TTL-bound, covered by delete-all; no new key family. It never collides with shard keys (ft:gov:v1:cpx:cmp_...).
 *  - The person token is an HMAC under the person's binding key (campaignContributorToken): erased with the key; no pseudonym or account id is stored.
 *  - Only campaigns whose items were materialised with this code carry the READY marker (written when materialisation completes, i.e. before any assignment is possible). Older campaigns have no marker and
 *    keep the original bounded item scan: nothing is migrated and nothing already stored changes meaning.
 *  - A decision can only be recorded by the current assignee (REVIEW capability enforces it), so the set of everyone ever assigned covers every decision actor. A reassigned-away assignee stays a
 *    contributor (stricter than the item scan, which looks at the current assignee only).
 */
import { KEY_FAMILIES } from '../storageKeys';

const CMP = /^cmp_[0-9a-f]{32}$/; const TOKEN = /^[0-9a-f]{32}$/;
export const contributorPrefix = (campaignId: string): string => { if (!CMP.test(campaignId)) throw new Error('KEY_PART_INVALID'); return `${KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix}ctr:${campaignId}:`; };
export const contributorReadyKey = (campaignId: string): string => `${contributorPrefix(campaignId)}ready`;
export const contributorKey = (campaignId: string, token: string): string => { if (!TOKEN.test(token)) throw new Error('KEY_PART_INVALID'); return `${contributorPrefix(campaignId)}${token}`; };
export const isContributorToken = (keyTail: string): boolean => TOKEN.test(keyTail);
export const CONTRIBUTOR_CELL = '{"v":1}';
