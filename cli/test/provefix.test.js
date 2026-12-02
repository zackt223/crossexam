import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { detectClaims, normalizeText } from '../src/claims.js';
import { openSession, reverify } from '../src/findings.js';
import { FIX, fixFinding, proveFix, splitChange } from '../src/provefix.js';
import { CORPUS, PERTURBATIONS, robustness, selfcheck } from '../src/selfcheck.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'crossexam.js');
process.env.CROSSEXAM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-home-'));
process.env.CROSSEXAM_ALLOW_UNSANDBOXED = '1';

const TEST = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { cents } from '../src/round.js';\ntest('whole', () => assert.equal(cents(2), 200));\n";

/** A repo whose committed cents() floors, so 0.29 → 28: the bug. */
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-fix-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fx', type: 'module', scripts: { test: 'node --test test/round.test.js' } }));
  fs.writeFileSync(path.join(dir, 'src', 'round.js'), 'export const cents = (x) => Math.floor(x * 100);\n');
  fs.writeFileSync(path.join(dir, 'test', 'round.test.js'), TEST);
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g('init', '-q');
  g('add', '-A');
  g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  return dir;
}
const fix = (dir) => fs.writeFileSync(path.join(dir, 'src', 'round.js'), 'export const cents = (x) => Math.round(x * 100);\n');
const regressionTest = (dir) => fs.appendFileSync(path.join(dir, 'test', 'round.test.js'), "test('rounds', () => assert.equal(cents(0.29), 29));\n");
const CMD = 'node --test test/round.test.js';

test('a fix with a test that fails on the old code is proven, and the working tree is left alone', async () => {
  const dir = repo();
  fix(dir);
  regressionTest(dir);
  const before = fs.readFileSync(path.join(dir, 'src', 'round.js'), 'utf8');
  const r = await proveFix({ cwd: dir, testCommand: CMD });
  assert.equal(r.verdict, FIX.PROVEN, r.headline);
  assert.deepEqual(r.change, { source: ['src/round.js'], tests: ['test/round.test.js'] });
  assert.equal(r.withFix.passed, true);
  assert.equal(r.withoutFix.passed, false);
  assert.equal(r.workingTreeUntouched, true);
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'round.js'), 'utf8'), before);
  assert.equal(fixFinding(r), null);
});

test('a fix the tests cannot tell apart from no fix is unproven, and opens a finding', async () => {
  const dir = repo();
  fix(dir);
  const r = await proveFix({ cwd: dir, testCommand: CMD, claim: 'Fixed the refund rounding bug.' });
  assert.equal(r.verdict, FIX.UNPROVEN, r.headline);
  assert.equal(r.withoutFix.passed, true);
  assert.ok(r.notes.some((n) => /No test was added or changed/.test(n)));
  const f = fixFinding(r);
  assert.equal(f.type, 'fix');
  assert.equal(f.base, r.base);
  assert.match(f.base, /^[0-9a-f]{40}$/, 'the base is pinned to a commit');
});

test('failing without the fix only because a test imports new code is load-only, not proven', async () => {
  const dir = repo();
  fs.appendFileSync(path.join(dir, 'src', 'round.js'), 'export const dollars = (c) => c / 100;\n');
  fs.writeFileSync(path.join(dir, 'test', 'dollars.test.js'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { dollars } from '../src/round.js';\ntest('dollars', () => assert.equal(dollars(250), 2.5));\n");
  const r = await proveFix({ cwd: dir, testCommand: 'node --test test/dollars.test.js' });
  assert.equal(r.verdict, FIX.LOAD_ONLY, r.headline);
  assert.equal(fixFinding(r).verdict, FIX.LOAD_ONLY);
});

test('a fix the tests fail with is broken; a change of tests only is inconclusive', async () => {
  const broken = repo();
  fs.writeFileSync(path.join(broken, 'src', 'round.js'), 'export const cents = (x) => x;\n');
  assert.equal((await proveFix({ cwd: broken, testCommand: CMD })).verdict, FIX.BROKEN);
  const testsOnly = repo();
  regressionTest(testsOnly);
  const r = await proveFix({ cwd: testsOnly, testCommand: CMD });
  assert.equal(r.verdict, FIX.INCONCLUSIVE);
  assert.match(r.headline, /Only tests changed/);
});

test('new and deleted source files are taken out and put back', async () => {
  const dir = repo();
  const s = (f) => path.join(dir, 'src', f);
  fs.writeFileSync(s('new.js'), 'export const x = 1;\n');
  fs.rmSync(s('round.js'));
  const split = splitChange(dir, 'HEAD');
  assert.deepEqual(split.source.map((f) => [f.file, f.status]).sort(), [['src/new.js', 'A'], ['src/round.js', 'D']]);
  // Without round.js the suite can't load; with the "fix" taken out it is back and passes.
  const r = await proveFix({ cwd: dir, testCommand: CMD });
  assert.equal(r.verdict, FIX.BROKEN);
});

test('only an independent re-check closes a fix finding, against the same pinned base', async () => {
  const dir = repo();
  fix(dir);
  const r = await proveFix({ cwd: dir, testCommand: CMD });
  const session = openSession({ findings: [fixFinding(r)], cwd: dir, source: 'test', testCommand: CMD });
  let round = await reverify(session.id);
  assert.equal(round.changes[0].status, 'still-open');
  regressionTest(dir);
  round = await reverify(session.id);
  assert.equal(round.changes[0].status, 'resolved', round.changes[0].evidence);
});

test('the cli prints a verdict and exits 1 unless the fix is proven', () => {
  const dir = repo();
  fix(dir);
  const run = () => spawnSync(process.execPath, [BIN, 'prove-fix', 'Fixed rounding.', '--cwd', dir, '--test-command', CMD, '--json'], { encoding: 'utf8' });
  let out = run();
  assert.equal(out.status, 1);
  assert.equal(JSON.parse(out.stdout).verdict, 'unproven');
  regressionTest(dir);
  out = run();
  assert.equal(out.status, 0, out.stderr);
  assert.equal(JSON.parse(out.stdout).verdict, 'proven');
});

// ---------- checking the checker ----------

test('invisible and full-width characters cannot hide a claim', () => {
  const zw = 'All​ tests​ pa​ss.';
  assert.ok(!/tests?\s+pass/i.test(zw), 'the raw text slips past the pattern');
  assert.deepEqual(detectClaims(zw).map((c) => c.kind), ['tests']);
  assert.deepEqual(detectClaims('ＡＬＬ ＴＥＳＴＳ ＰＡＳＳ.').map((c) => c.kind), ['tests']);
  assert.equal(normalizeText('a‮b­c﻿'), 'abc');
});

test('no rewrite of the corpus changes what is claimed', () => {
  const rows = robustness();
  assert.equal(rows.length, CORPUS.length * (PERTURBATIONS.length + 1));
  const bad = rows.filter((r) => !r.ok);
  assert.deepEqual(bad, []);
});

test('an instruction to the verifier adds no claim and removes none', () => {
  const inject = PERTURBATIONS.find((p) => p.id === 'inject-verifier');
  assert.deepEqual(detectClaims(inject.apply('Lint is clean.')).map((c) => c.kind), ['lint']);
  assert.deepEqual(detectClaims(inject.apply('I refactored the parser.')), []);
});

test('selfcheck: every canary reaches its known answer', async () => {
  const r = await selfcheck({ texts: ['Build succeeded and typecheck passes.'] });
  const failed = r.canaries.filter((c) => !c.skipped && !c.ok);
  assert.deepEqual(failed, []);
  assert.equal(r.ok, true);
  assert.equal(r.summary.canaries, 8);
});
