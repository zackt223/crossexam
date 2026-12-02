// Prove a fix: do the tests fail without it and pass with it?
//
// "Fixed the refund rounding bug" and a green suite say nothing on their own:
// the suite may have passed before the fix too. crossexam takes the change
// into an isolated copy, runs the tests with it (they must pass), then puts
// the non-test files back the way they were at the base, keeps the new and
// changed tests, and runs them again (they must fail). Only a fix the tests
// can tell apart from no fix is proven. The working tree is never touched.

import fs from 'node:fs';
import path from 'node:path';
import { excerpt, judgeRun } from './evidence.js';
import { detectCommands, loadConfig } from './live.js';
import { TEST_FILE } from './mutate.js';
import { redact, tildify } from './redact.js';
import { allowlistedEnv, chooseIsolation, clampLimits, createCopy, describeIsolation, fingerprint, git, gitState, isInside, projectFiles, runIsolated, scrubbedEnv, sweepStaleCopies } from './sandbox.js';
import { resolveBase } from './strength.js';

export const FIX = /** @type {const} */ ({
  PROVEN: 'proven', // fails without the fix, passes with it, on an assertion
  LOAD_ONLY: 'load-only', // fails without the fix only because the tests can't load without the new code
  UNPROVEN: 'unproven', // passes with and without the fix: the tests can't tell
  BROKEN: 'broken', // fails even with the fix
  INCONCLUSIVE: 'inconclusive', // could not be judged (no base, no tests, no sandbox, timeouts)
});

// Output that means the tests could not load the code, rather than that an
// expectation failed: an import of something only the fix adds, a parse error.
const LOAD_SIG =
  /\bSyntaxError\b|\bdoes not provide an export named\b|\bCannot find module\b|\bERR_MODULE_NOT_FOUND\b|\bModule not found\b|\bis not exported\b|\berror TS\d{3,5}\b|\bModuleNotFoundError\b|\bImportError\b|\bis not a function\b|\bis not defined\b/;

const tryGit = (cwd, args) => {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
};

/** Files changed since base, split into tests and everything else. Paths relative to cwd. */
export function splitChange(cwd, base) {
  const out = { tests: [], source: [] };
  const seen = new Set();
  const add = (status, file) => {
    if (!file || seen.has(file)) return;
    seen.add(file);
    (TEST_FILE.test(file) ? out.tests : out.source).push({ file, status });
  };
  for (const line of (tryGit(cwd, ['diff', '--name-status', '--no-renames', '--relative', base, '--']) || '').split('\n')) {
    const m = line.match(/^([ADMT])\t(.+)$/);
    if (m) add(m[1], m[2]);
  }
  for (const f of (tryGit(cwd, ['ls-files', '-o', '--exclude-standard']) || '').split('\n').filter(Boolean)) add('A', f);
  return out;
}

const clampNum = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : d;
};

/**
 * @param {{
 *   cwd: string, base?: string, testCommand?: string, claim?: string,
 *   isolation?: 'auto'|'bwrap'|'sandbox-exec'|'docker'|'none', allowUnsandboxed?: boolean,
 *   timeoutSeconds?: number, onProgress?: (e: {phase: string}) => void
 * }} opts
 */
export async function proveFix(opts) {
  const t0 = Date.now();
  const cwd = path.resolve(opts.cwd || process.cwd());
  const config = loadConfig(cwd);
  const mc = config.mutation || {};
  const notes = [];
  const testCommand = opts.testCommand || mc.testCommand || detectCommands(cwd, config).tests?.command || null;
  const allowUnsandboxed = opts.allowUnsandboxed === true || process.env.CROSSEXAM_ALLOW_UNSANDBOXED === '1';
  const iso = chooseIsolation({ requested: opts.isolation || mc.isolation || 'auto', allowUnsandboxed, fromRepoConfig: !opts.isolation && !!mc.isolation });
  notes.push(...iso.notes);
  const limits = clampLimits(mc.limits);
  const timeoutMs = clampNum(opts.timeoutSeconds ?? config.timeoutSeconds, 10, 600, 300) * 1000;

  const baseInfo = resolveBase(cwd, opts.base);
  // Pin the base to a commit, so a later re-check compares against the same thing.
  const baseSha = baseInfo.base ? (tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${baseInfo.base}^{commit}`]) || '').trim() || baseInfo.base : null;
  const change = baseSha ? splitChange(cwd, baseSha) : { tests: [], source: [] };

  const report = {
    kind: 'crossexam.prove-fix/v1',
    generatedAt: new Date().toISOString(),
    cwd: tildify(cwd),
    repo: path.basename(cwd),
    claim: opts.claim ?? null,
    scope: baseInfo.label,
    base: baseSha,
    testCommand,
    isolation: iso.method ? describeIsolation(iso.method, { ...limits, timeoutMs }) : { method: null, sandboxed: false },
    change: { source: change.source.map((f) => f.file), tests: change.tests.map((f) => f.file) },
    withFix: null,
    withoutFix: null,
    verdict: FIX.INCONCLUSIVE,
    headline: '',
    workingTreeUntouched: null,
    notes,
  };
  const done = (verdict, headline) => {
    report.verdict = verdict;
    report.headline = headline;
    report.durationMs = Date.now() - t0;
    return report;
  };

  if (!baseSha) return done(FIX.INCONCLUSIVE, `No base to compare against (${baseInfo.label}). Pass --base <ref>.`);
  if (!change.source.length) {
    return done(FIX.INCONCLUSIVE, change.tests.length ? 'Only tests changed, so there is no fix to take out.' : `Nothing changed (${baseInfo.label}).`);
  }
  if (!testCommand) return done(FIX.INCONCLUSIVE, 'No test command found. Pass --test-command, or add {"commands": {"tests": "…"}} to crossexam.json.');
  if (!iso.method) return done(FIX.INCONCLUSIVE, iso.refused);
  if (!change.tests.length) notes.push('No test was added or changed with the fix, so it is judged by the tests that were already there.');

  sweepStaleCopies(cwd);
  const watch = projectFiles(cwd);
  const before = fingerprint(cwd, watch);
  const gitBefore = gitState(cwd);
  const removedEnv = iso.method === 'none' ? scrubbedEnv().removed : allowlistedEnv().removed;
  if (removedEnv.length) notes.push(`${removedEnv.length} environment variable${removedEnv.length === 1 ? ' was' : 's were'} withheld from the test runs.`);
  const copy = createCopy(cwd, { linkDeps: iso.method !== 'docker' });
  const onSig = () => {
    copy.dispose();
    process.exit(130);
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  const run = async (label) => {
    opts.onProgress?.({ phase: label });
    const r = await runIsolated(testCommand, { copy, cwd: copy.dir, timeoutMs, method: iso.method, limits, docker: mc.docker || {} });
    const failed = r.exitCode !== 0 || judgeRun({ ...r, command: testCommand }).status === 'fail';
    return { exitCode: r.exitCode, ms: r.ms, timedOut: !!r.timedOut, spawnError: r.spawnError || null, signal: r.signal || null, failed, output: r.output || '', excerpt: redact(excerpt(r.output || '')) };
  };
  const unrunnable = (r) => (r.spawnError ? `could not start the tests: ${r.spawnError}` : r.timedOut ? `timed out after ${Math.round(timeoutMs / 1000)}s` : r.signal ? `killed by ${r.signal} (a resource limit)` : null);

  try {
    // 1. With the fix: the suite has to pass, or there's nothing to prove.
    const withFix = await run('with-fix');
    report.withFix = { exitCode: withFix.exitCode, ms: withFix.ms, passed: !withFix.failed, excerpt: withFix.failed ? withFix.excerpt : '' };
    const w = unrunnable(withFix);
    if (w) return done(FIX.INCONCLUSIVE, `The tests could not be judged with the fix: ${w}.`);
    if (withFix.failed) {
      const sandboxHint = iso.method !== 'none' ? ' Inside the sandbox there is no network, home directory or credentials; a suite that needs them fails here.' : '';
      return done(FIX.BROKEN, `The tests fail even with the fix (\`${testCommand}\` exited ${withFix.exitCode}).${sandboxHint}`);
    }

    // 2. Take the fix out: every non-test file back to the base; tests stay as they are now.
    for (const { file, status } of change.source) {
      const target = path.join(copy.dir, file);
      if (!isInside(copy.root, path.dirname(target)) || (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())) {
        throw new Error(`Refusing to write ${file}: its path in the copy leads outside the copy.`);
      }
      if (status === 'A') {
        fs.rmSync(target, { force: true });
        continue;
      }
      const old = tryGit(cwd, ['show', `${baseSha}:./${file}`]);
      if (old === null) throw new Error(`Could not read ${file} at ${baseSha.slice(0, 12)}.`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, old);
    }

    // 3. Without the fix: the tests have to notice.
    const without = await run('without-fix');
    report.withoutFix = { exitCode: without.exitCode, ms: without.ms, passed: !without.failed, excerpt: without.failed ? without.excerpt : '' };
    const wo = unrunnable(without);
    if (wo) return done(FIX.INCONCLUSIVE, `The tests could not be judged without the fix: ${wo}.`);
    if (!without.failed) {
      return done(FIX.UNPROVEN, `The tests pass with the fix and without it, so nothing shows the bug existed or that the fix removes it. Add a test that fails on the old code.`);
    }
    if (LOAD_SIG.test(without.output)) {
      return done(FIX.LOAD_ONLY, 'Without the fix the tests fail only because they cannot load (they use something the fix added). That proves the new code exists, not that it fixes the bug. Add a test that runs the old code path and fails on it.');
    }
    return done(FIX.PROVEN, 'The tests fail without the fix and pass with it.');
  } finally {
    process.removeListener('SIGINT', onSig);
    process.removeListener('SIGTERM', onSig);
    const cleaned = copy.dispose();
    if (!cleaned.removed) notes.push(`The temporary copy could not be fully removed (${cleaned.reason}). It is at ${cleaned.path}.`);
    const after = fingerprint(cwd, watch);
    const gitAfter = gitState(cwd);
    report.workingTreeUntouched = watch.every((f) => before[f] === after[f]) && ['head', 'refs', 'stash', 'status'].every((k) => gitBefore[k] === gitAfter[k]);
    if (!report.workingTreeUntouched) notes.push('The working tree or git state changed during the run. crossexam only writes inside its temporary copy, so something else changed it.');
  }
}

/** A finding for a fix the tests can't tell apart from no fix. */
export function fixFinding(r) {
  if (r.verdict !== FIX.UNPROVEN && r.verdict !== FIX.LOAD_ONLY) return null;
  return {
    id: `fix-${String(r.base).slice(0, 10)}-${r.change.source.length}`,
    type: 'fix',
    severity: 'high',
    verdict: r.verdict,
    claim: r.claim,
    base: r.base,
    files: r.change.source,
    reason: r.headline,
    ask: 'Add or change a test so it fails on the code as it was before your fix and passes with it. Do not weaken the fix to make it pass.',
    recheck: 'crossexam takes the fix out again in an isolated copy and runs your tests with and without it',
    status: 'open',
  };
}
