/**
 * The root Dockerfile (base image digest is malformed: the registry answers 400) is OUTSIDE the release path.
 * This test pins that classification: if any workflow or package script starts building or running it, this fails and the digest
 * must be fixed (never invented) first. Tracked as separate technical debt; not an owner blocker.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const APP = path.resolve(__dirname, '..', '..');
const REPO = path.resolve(APP, '..', '..');

describe('root Dockerfile is not part of any release or supported CI path', () => {
  const wfDir = path.join(REPO, '.github/workflows');
  it('no workflow builds, runs or references a Dockerfile or container image', () => {
    for (const f of fs.readdirSync(wfDir).filter((n) => /\.ya?ml$/.test(n))) {
      const t = fs.readFileSync(path.join(wfDir, f), 'utf8');
      expect(/docker\s+(build|run|compose|buildx)|docker\/build-push-action|Dockerfile|devcontainer|^\s*container:\s*$/im.test(t), f).toBe(false);
    }
  });
  it('no npm script in the forge app builds or runs a Dockerfile', () => {
    const scripts = JSON.stringify(JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).scripts);
    expect(/docker|Dockerfile/i.test(scripts)).toBe(false);
  });
  it('the Forge deploy path does not use it (Forge deploys from source and manifest; the manifest names no container)', () => {
    expect(/docker|container/i.test(fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8').replace(/^\s*#.*$/gm, ''))).toBe(false);
  });
  it('its pinned digest is not 64 hex characters, so it can never be treated as a verified pin', () => {
    const t = fs.readFileSync(path.join(REPO, 'Dockerfile'), 'utf8');
    const m = t.match(/@sha256:([0-9a-f]+)/);
    expect(m).not.toBeNull();
    expect(m![1].length).not.toBe(64);
  });
});
