/**
 * attestationModule (R77 WS1, G11 review sealing / attestation ledger, P10 attested export). Administrator-only; PAID writes. Reads and writes STORED FirstTry evidence only: no Jira call, no collection, no new scope.
 *
 *  ft_getAttestationLedger_v1     ADMIN VIEW_EVIDENCE            {limit?}                                       the verified ledger and its seals (newest first), the live binding of each OPEN seal, and the display model.
 *  ft_sealReview_v1               ADMIN_LICENSED REVIEW          {runId, expectedSeq}                           a person seals a committed run judged against the policy in force; binds run content hash, policy hash, anchor state.
 *  ft_attestSeal_v1               ADMIN_LICENSED APPROVE         {sealSeq, outcome, expectedSeq}                a DIFFERENT person attests or rejects the seal (central separation hook + domain check); refused when the run or policy changed.
 *  ft_exportAttestationLedger_v1  ADMIN EXPORT_EVIDENCE (FREE)   {}                                            the companion document of the format 5 pack with a content hash and its offline verifier; free floor in every licence state.
 * Person-derived data: the stored value is a per-seal salted COMMITMENT of the acting pseudonym, never the pseudonym. Writing is refused with IDENTITY_PERSISTENCE_NOT_APPROVED while the identity approval is off (central guard, class PERSON_ATTRIBUTED_WRITE).
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { anchorAssuranceOf, buildAttestationExport, verifyAttestationExport, verifyAttestationLedger } from '../../../domain/enterprise/attestation/ledger';
import { attestationDisplay } from '../../../domain/enterprise/attestation/display';
import { bindingNowOf, decideSeal, readAttestationLedger, sealReview, separationOf, type BindingPorts } from '../../../infra/enterprise/attestationService';
import { readRunAnchor } from '../../../infra/enterprise/chainAdapter';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const exactly = (p: Json, allowed: readonly string[]) => Object.keys(p).every((k) => allowed.includes(k));
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const RUN_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const portsOf = (c: EnterpriseCall): BindingPorts => ({ anchorOf: async (runId) => (await readRunAnchor(runId, c.deps.kv, c.deps.clock)).state });
/** The only actor value a handler may store comes from the central guard; without a persistable person nothing is written. */
const actorRefOf = (c: EnterpriseCall): string | null => (c.attribution && c.attribution.persistable && c.attribution.storedActor.kind === 'PSEUDONYM' ? (c.attribution.storedActor.ref as string) : null);

export function createAttestationModule(): EnterpriseResolverModule {
  const get: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (!exactly(p, ['limit']) || (p.limit !== undefined && !isInt(p.limit, 1, 50))) return bad(call, 'REQUEST_INVALID', ['LIMIT_INVALID_OR_UNKNOWN_FIELD']);
    const limit = (p.limit as number | undefined) ?? 25;
    const cur = await readAttestationLedger(call.deps.kv);
    if (cur.status === 'INVALID') {
      const v = verifyAttestationLedgerSafe(cur.entries);
      return ok(call, { status: 'LEDGER_INVALID', total: cur.entries.length, reasons: v, display: attestationDisplay({ ledgerOk: false, reasons: v.length ? v : ['ATTESTATION_STORE_INVALID'], headSeq: 0, total: cur.entries.length, seals: [] }) });
    }
    const newest = [...cur.verdict.seals].reverse().slice(0, limit);
    const seals = [];
    for (const s of newest) seals.push({ ...s, bindingNow: s.state === 'OPEN' ? await bindingNowOf(call.deps.kv, s) : null });
    const view = { ledgerOk: true, reasons: [] as string[], headSeq: cur.verdict.headSeq, total: cur.entries.length, seals };
    return ok(call, { status: cur.entries.length === 0 ? 'EMPTY' : 'OK', headSeq: view.headSeq, total: view.total, sealsTotal: cur.verdict.seals.length, seals, display: attestationDisplay(view) });
  };
  const seal: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (!exactly(p, ['runId', 'expectedSeq']) || typeof p.runId !== 'string' || !RUN_ID.test(p.runId) || !isInt(p.expectedSeq, 0, 500)) return bad(call, 'REQUEST_INVALID', ['RUN_ID_OR_EXPECTED_SEQ_INVALID']);
    const r = await sealReview(call.deps.kv, at(call), actorRefOf(call), { runId: p.runId, expectedSeq: p.expectedSeq }, portsOf(call));
    if (r.status === 'REFUSED') return bad(call, r.code, r.reasons ?? []);
    return ok(call, { status: r.status, seal: { seq: r.entry.seq, runId: r.entry.runId, runContentHash: r.entry.runContentHash, policy: r.entry.policy, runAnchorState: r.entry.runAnchorState, anchorAssurance: anchorAssuranceOf(r.entry.runAnchorState), atUtc: r.entry.atUtc }, limited: anchorAssuranceOf(r.entry.runAnchorState) === 'LIMITED', limitedNote: anchorAssuranceOf(r.entry.runAnchorState) === 'LIMITED' ? 'LIMITED: the chain anchor of this run was not verified when sealed. This seal is a provisional review only, cannot be attested and is not a verified-provenance claim. It can be rejected.' : null, diagnostics: r.diagnostics ?? [] });
  };
  const attest: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (!exactly(p, ['sealSeq', 'outcome', 'expectedSeq']) || !isInt(p.sealSeq, 1, 500) || (p.outcome !== 'ATTEST' && p.outcome !== 'REJECT') || !isInt(p.expectedSeq, 1, 500)) return bad(call, 'REQUEST_INVALID', ['SEAL_SEQ_OUTCOME_OR_EXPECTED_SEQ_INVALID']);
    const r = await decideSeal(call.deps.kv, at(call), actorRefOf(call), { sealSeq: p.sealSeq, outcome: p.outcome, expectedSeq: p.expectedSeq }, portsOf(call));
    if (r.status === 'REFUSED') return bad(call, r.code, r.reasons ?? []);
    return ok(call, { status: r.status, decision: { seq: r.entry.seq, sealSeq: r.entry.sealSeq, action: r.entry.action, runAnchorState: r.entry.runAnchorState, anchorAssurance: anchorAssuranceOf(r.entry.runAnchorState), atUtc: r.entry.atUtc }, diagnostics: r.diagnostics ?? [] });
  };
  const exportLedger: EnterpriseHandler = async (request, call) => {
    if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const cur = await readAttestationLedger(call.deps.kv);
    if (cur.entries.length === 0 && cur.status === 'OK') return bad(call, 'NOTHING_TO_EXPORT');
    if (cur.status !== 'OK' && cur.entries.length === 0) return bad(call, cur.code);   // an unreadable store is refused, never exported as an empty (verifying) ledger
    const document = buildAttestationExport(cur.entries, at(call));   // a ledger that does not verify is exported WITH its failed verification, never silently repaired
    const text = JSON.stringify(document, null, 2) + '\n';
    return ok(call, { document, text, filename: `firsttry-attestation-ledger-${sha256Hex(canonicalJson(document.ledger)).slice(0, 12)}`, selfCheck: verifyAttestationExport(document) });
  };
  return {
    name: 'attestation',
    resolvers: { ft_getAttestationLedger_v1: get, ft_sealReview_v1: seal, ft_attestSeal_v1: attest, ft_exportAttestationLedger_v1: exportLedger },
    separation: { ft_attestSeal_v1: async ({ request, actor, deps }) => separationOf(deps.kv, payloadOf(request).sealSeq, actor.kind === 'PSEUDONYM' ? (actor.ref as string) : null) },
    classification: {
      ft_getAttestationLedger_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE', attribution: 'NONE' },
      ft_sealReview_v1: { class: 'ADMIN_LICENSED', capability: 'REVIEW', attribution: 'PERSON_ATTRIBUTED_WRITE' },
      ft_attestSeal_v1: { class: 'ADMIN_LICENSED', capability: 'APPROVE', attribution: 'PERSON_ATTRIBUTED_WRITE' },
      ft_exportAttestationLedger_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE', attribution: 'NONE' },
    },
  };
}
const verifyAttestationLedgerSafe = (entries: readonly unknown[]): string[] => [...verifyAttestationLedger(entries).reasons];
export const attestationModule: EnterpriseResolverModule = createAttestationModule();
