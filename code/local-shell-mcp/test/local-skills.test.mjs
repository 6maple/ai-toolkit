import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  isDirectLoopbackSkillRequest,
  parseSkillFrontmatter,
  scanLocalSkills,
} from '../src/local-skills.mjs';

test('parseSkillFrontmatter parses single-line and folded descriptions', () => {
  const single = '---\nname: ja\ndescription: ban auto use.\n---\n# ja\n';
  assert.deepEqual(parseSkillFrontmatter(single, 'fallback'), {
    name: 'ja',
    description: 'ban auto use.',
  });

  const folded = '---\nname: demo\ndescription: >-\n  First line\n  second line\n---\n';
  assert.deepEqual(parseSkillFrontmatter(folded, 'fallback'), {
    name: 'demo',
    description: 'First line second line',
  });
});

test('scanLocalSkills discovers SKILL.md entries cleanly', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lsm-skills-'));
  try {
    const dirA = path.join(tmpRoot, 'alpha');
    const dirB = path.join(tmpRoot, 'empty-dir');
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    fs.writeFileSync(
      path.join(dirA, 'SKILL.md'),
      '---\nname: alpha\ndescription: Alpha skill\n---\nbody\n',
      'utf8',
    );

    const skills = scanLocalSkills([tmpRoot]);
    assert.equal(skills.length, 1);
    assert.equal(skills[0].name, 'alpha');
    assert.equal(skills[0].description, 'Alpha skill');
    assert.equal(skills[0].path, path.join(dirA, 'SKILL.md'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('isDirectLoopbackSkillRequest blocks non-loopback hosts and proxy headers', () => {
  assert.equal(
    isDirectLoopbackSkillRequest(
      { socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:38475' } },
      38475,
    ),
    true,
  );
  assert.equal(
    isDirectLoopbackSkillRequest(
      { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'example.ts.net' } },
      38475,
    ),
    false,
  );
  assert.equal(
    isDirectLoopbackSkillRequest(
      {
        socket: { remoteAddress: '127.0.0.1' },
        headers: { host: '127.0.0.1:38475', 'x-forwarded-for': '1.2.3.4' },
      },
      38475,
    ),
    false,
  );
});