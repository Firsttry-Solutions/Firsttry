/** SYNTH-OPS scripted evaluation run: Part A (shipped read-side flow with offline verification and a negative control) and Part B (drift, access, governed clean-up) over the SYNTHETIC dataset. The transcript is deterministic: two independent runs are byte-identical. */
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluationRun } from '../support/demo/evaluationRun.mts';

describe('SYNTH-OPS evaluation run', () => {
  it('runs end to end through the real resolvers and prints a deterministic transcript', async () => {
    const first = await evaluationRun(); const second = await evaluationRun();
    expect(second).toEqual(first);
    const text = `${first.join('\n')}\n`;
    expect(text).toMatch(/SYNTHETIC EVALUATION RUN/); expect(text).not.toMatch(/Z\b|SYN_|@|customer data:/i);
    if (process.env.DEMO_TRANSCRIPT_OUT) writeFileSync(process.env.DEMO_TRANSCRIPT_OUT, text);
    else expect(text).toBe(readFileSync(join(__dirname, 'evaluationRun.transcript.txt'), 'utf8'));   // the pinned transcript: regenerate with DEMO_TRANSCRIPT_OUT=<path to this file>
    process.stdout.write(`\n${text}`);
  }, 300000);
});
