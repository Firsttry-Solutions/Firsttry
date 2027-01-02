// The candidate the guard integration selftests run against. Historical regression: 89d1026a (the published candidate). Candidate job: CANDIDATE_SHA is the exact commit under test.
export const HISTORICAL_CANDIDATE = '89d1026a69f7f82c545f55cb76c55cbfa4a20b01';
// With a candidate directory in play the commit must be named explicitly: an empty value never silently becomes the historical candidate.
if (process.env.CAND_DIR && !process.env.CANDIDATE_SHA) throw new Error('CAND_DIR is set but CANDIDATE_SHA is empty: the commit under test must be named (the historical job names 89d1026a explicitly)');
export const CAND_SHA = process.env.CANDIDATE_SHA || HISTORICAL_CANDIDATE;
if (!/^[0-9a-f]{40}$/.test(CAND_SHA)) throw new Error('CANDIDATE_SHA must be a full 40-hex commit');
export const REL = `atlassian/forge-app/tools/release/approvals/dev-staging-${CAND_SHA.slice(0, 8)}.json`; // file name only; the approval's applicationSha is always the full CAND_SHA
