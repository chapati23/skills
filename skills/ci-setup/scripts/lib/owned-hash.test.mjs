import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { normalizeUses, ownedHash } from './owned-hash.mjs';

const YML = `# Managed by ci-setup; see .github/ci-setup.json
name: ci
jobs:
  lint:
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000 # v5.0.0
      - name: mise
        uses: jdx/mise-action@v3
      - uses: ./local-action
      - run: echo uses: not@this
`;

test('ownedHash: a ref bump, with or without its comment, keeps the hash', () => {
  const bumped = YML
    .replace('actions/checkout@0000000000000000000000000000000000000000 # v5.0.0', 'actions/checkout@1111111111111111111111111111111111111111 # v5.1.0')
    .replace('jdx/mise-action@v3', 'jdx/mise-action@v3.1.0');
  assert.notEqual(bumped, YML);
  assert.equal(ownedHash(bumped), ownedHash(YML));
  const noComment = YML.replace(' # v5.0.0', '');
  assert.equal(ownedHash(noComment), ownedHash(YML));
});

test('ownedHash: other edits change the hash', () => {
  assert.notEqual(ownedHash(YML.replace('actions/checkout@', 'evil/checkout@')), ownedHash(YML));
  assert.notEqual(ownedHash(YML.replace('name: ci', 'name: cj')), ownedHash(YML));
  assert.notEqual(ownedHash(YML.replace('echo uses: not@this', 'echo uses: not@that')), ownedHash(YML));
});

test('ownedHash: sha256 hex of the normalized text; text without uses: hashes raw', () => {
  const plain = 'name: ci\non: pull_request\n';
  assert.equal(ownedHash(plain), createHash('sha256').update(plain).digest('hex'));
  assert.match(ownedHash(YML), /^[0-9a-f]{64}$/);
  const n = normalizeUses(YML);
  assert.match(n, /- uses: actions\/checkout@REF\n/);
  assert.match(n, / {8}uses: jdx\/mise-action@REF\n/);
  assert.match(n, /- uses: \.\/local-action\n/);
  assert.match(n, /echo uses: not@this/);
});
