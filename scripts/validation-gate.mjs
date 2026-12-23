#!/usr/bin/env node
// Shared local validation contract; does not push or create PRs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, realpathSync, renameSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const required = ['intent-validator', 'test-validator'];
// Must be reported, but may be SKIP with the reason as evidence when the change does not need them.
const conditional = ['doc-validator', 'security-validator'];
const known = [...required, ...conditional, 'code-simplifier', 'cli-validator', 'visual-qa'];
const statuses = ['PASS', 'WARN', 'FAIL', 'SKIP'];
const schema = JSON.parse(readFileSync(new URL('../schemas/validation-status.schema.json', import.meta.url)));
const fail = message => { throw new Error(message); };
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const hashFile = file => existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;

// The schema is the structural source of truth; unsupported keywords fail closed.
function validate(value, rule, at = '$') {
  if (rule.$ref) return validate(value, schema.$defs[rule.$ref.split('/').at(-1)], at);
  for (const key of Object.keys(rule)) {
    if (!['$schema', '$id', '$defs', 'title', 'description', 'type', 'required', 'properties', 'additionalProperties', 'items', 'enum', 'const', 'pattern', 'minLength', 'minItems', 'format'].includes(key)) fail(`Unsupported schema keyword: ${key}`);
  }
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (rule.type && !(Array.isArray(rule.type) ? rule.type : [rule.type]).includes(type)) fail(`${at}: expected ${rule.type}`);
  if (rule.const !== undefined && value !== rule.const) fail(`${at}: expected ${rule.const}`);
  if (rule.enum && !rule.enum.includes(value)) fail(`${at}: invalid value`);
  if (type === 'string') {
    if (rule.minLength && value.trim().length < rule.minLength) fail(`${at}: empty string`);
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) fail(`${at}: invalid format`);
    if (rule.format === 'date-time' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 19) !== value.slice(0, 19))) fail(`${at}: invalid UTC timestamp`);
  }
  if (type === 'array') {
    if (rule.minItems && value.length < rule.minItems) fail(`${at}: missing items`);
    value.forEach((item, i) => validate(item, rule.items, `${at}[${i}]`));
  }
  if (type === 'object') {
    for (const key of rule.required || []) if (!(key in value)) fail(`${at}.${key}: required`);
    for (const [key, item] of Object.entries(value)) {
      if (rule.properties?.[key]) validate(item, rule.properties[key], `${at}.${key}`);
      else if (rule.additionalProperties === false) fail(`${at}.${key}: unknown field`);
      else if (typeof rule.additionalProperties === 'object') validate(item, rule.additionalProperties, `${at}.${key}`);
    }
  }
}

function capture(repo, base) {
  const root = realpathSync(git(repo, 'rev-parse', '--show-toplevel'));
  if (git(root, 'status', '--porcelain', '--untracked-files=normal')) fail('Worktree is dirty. Commit code changes and ignore workflow tmp artifacts before validation.');
  const branch = git(root, 'symbolic-ref', '--short', 'HEAD');
  const common = realpathSync(git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  if (!base || base.startsWith('-')) fail('An explicit base ref is required.');
  return {
    repository: common, branch, base_branch: base,
    head_sha: git(root, 'rev-parse', '--verify', 'HEAD^{commit}'),
    base_sha: git(root, 'rev-parse', '--verify', `${base}^{commit}`),
    plan_sha256: hashFile(path.join(root, 'tmp/current-plan.md')),
    cli_config_sha256: hashFile(path.join(root, '.cli-sync.json')),
    cli_required: existsSync(path.join(root, '.cli-sync.json')) && json(path.join(root, '.cli-sync.json')).enabled === true,
  };
}

function same(actual, expected) {
  for (const key of Object.keys(actual)) if (actual[key] !== expected[key]) fail(`Validation is stale: ${key} changed; rerun commit-and-verify.`);
}

function aggregate(results, errors) {
  if (errors.length || Object.values(results).includes('FAIL')) return 'FAIL';
  return Object.values(results).includes('WARN') ? 'WARN' : 'PASS';
}

function check(data) {
  validate(data, schema);
  if (Date.parse(data.timestamp) < Date.parse(data.snapshot.started_at)) fail('Validation completed before its snapshot.');
  if (data.overall !== aggregate(data.results, data.errors)) fail('overall disagrees with validator results/errors.');
  for (const name of Object.keys(data.results)) {
    if (!data.evidence[name]?.length) fail(`Missing execution/review evidence: ${name}`);
  }
}

const DOCS = ['*.md', '*.mdx', '*.rst', '*.adoc'];
function changed(repo, { base_sha, head_sha }, ...paths) {
  // --no-renames: a document renamed to another extension still counts as a changed document.
  // --ignore-submodules=none, --no-relative: diff.* settings must not hide a submodule update or files outside --repo.
  return git(repo, 'diff', '--name-only', '--no-renames', '--ignore-submodules=none', '--no-relative', `${base_sha}...${head_sha}`, '--', ...paths) !== '';
}
const docsChanged = (repo, snapshot) => changed(repo, snapshot, ...DOCS.map(glob => `:(top,icase)${glob}`));
const codeChanged = (repo, snapshot) => changed(repo, snapshot, ':(top)', ...DOCS.map(glob => `:(top,icase,exclude)${glob}`));

// A PASS/WARN from the test review needs an actual run. Only a change to documents alone may go without one.
function testsRan(data, repo) {
  const run = data.test_execution;
  if (!run?.ran) {
    if (codeChanged(repo, data.snapshot)) fail('test-validator has no test run (test_execution): run the tests and record the command and exit code.');
    return;
  }
  if (!run.command?.trim() || !Number.isInteger(run.exit_code)) fail('test-validator is missing the test command or exit code (test_execution); do not hide the exit code behind a pipe.');
  // One listed old failure cannot vouch for the rest of a failing run, so the recorded run must be clean.
  if (run.exit_code !== 0) fail(`Tests exited with ${run.exit_code}. If only tests that also fail on the base commit remain, list them in pre_existing_failures and record a run without them.`);
}

function ready(data, repo, base) {
  check(data);
  same(capture(repo, base || data.snapshot.base_branch), data.snapshot);
  samePolicy(repo, data.review_policy);
  if (data.overall === 'FAIL' || data.results['intent-validator'] !== 'PASS') fail('Intent or overall validation failed.');
  for (const name of [...required, ...(data.snapshot.cli_required ? ['cli-validator'] : [])]) {
    if (!['PASS', 'WARN'].includes(data.results[name])) fail(`Required validation did not execute: ${name}`);
  }
  testsRan(data, repo);
  if (data.results['doc-validator'] === 'SKIP' && docsChanged(repo, data.snapshot)) fail('Required validation did not execute: doc-validator (documents changed)');
}

// REVIEW.md as the remote default branch has it: the branch under review cannot rewrite its own policy, and
// the PR opener cannot pick a target branch that carries a weaker one.
const POLICY_FILE = 'REVIEW.md';
const MAX_POLICY_CHARS = 8000;
const MAX_POLICY_BYTES = 1024 * 1024;
function reviewPolicy(repo, base) {
  // --full-tree: the path is the repository root's REVIEW.md even when --repo is a subdirectory.
  const entry = git(repo, 'ls-tree', '--full-tree', base, '--', POLICY_FILE);
  // Only a regular file: a symlink would point the policy at a file the branch is free to edit.
  if (!/^100(644|755) blob /.test(entry)) return { base_sha: base, source: null, truncated: false, text: null };
  if (Number(git(repo, 'cat-file', '-s', `${base}:${POLICY_FILE}`)) > MAX_POLICY_BYTES) fail(`${POLICY_FILE} is larger than ${MAX_POLICY_BYTES} bytes.`);
  let text = git(repo, 'cat-file', 'blob', `${base}:${POLICY_FILE}`);
  if (!text) return { base_sha: base, source: null, truncated: false, text: null };
  const truncated = text.length > MAX_POLICY_CHARS;
  if (truncated) text = `${text.slice(0, MAX_POLICY_CHARS)}\n[policy truncated at ${MAX_POLICY_CHARS} characters]`;
  return { base_sha: base, source: `${POLICY_FILE}@${base.slice(0, 12)}`, truncated, text };
}

function policyBase(repo) {
  try { git(repo, 'symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'); }
  catch { fail('origin/HEAD is not set, so the default branch is unknown; run `git remote set-head origin --auto`.'); }
  return git(repo, 'rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}');
}

// What the status records about the policy, so ready can tell a skipped or edited policy step from the real one.
function policyRecord(policy) {
  return { base_sha: policy.base_sha, source: policy.source, sha256: policy.text === null ? null : createHash('sha256').update(policy.text).digest('hex'), truncated: policy.truncated };
}

function samePolicy(repo, recorded) {
  const base = policyBase(repo);
  if (recorded?.base_sha !== base) fail('Review policy was read from another default branch commit; rerun the policy step.');
  const actual = policyRecord(reviewPolicy(repo, base));
  for (const key of Object.keys(actual)) if (actual[key] !== recorded?.[key]) fail(`Review policy does not match ${POLICY_FILE} on the default branch (${key}); rerun the policy step.`);
}

function save(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  renameSync(temp, file);
}

export function main(args) {
  const mode = args.shift();
  const options = {};
  const positionals = [];
  while (args.length) {
    const arg = args.shift();
    if (arg.startsWith('--')) {
      if (!['--repo', '--base', '--out', '--snapshot', '--policy', '--results'].includes(arg) || !args.length || args[0].startsWith('--')) fail(`Invalid option: ${arg}`);
      options[arg.slice(2)] = args.shift();
    } else positionals.push(arg);
  }
  const repo = path.resolve(options.repo || '.');
  if (mode === 'snapshot') {
    if (!options.base || !options.out) fail('snapshot --repo <repo> --base <ref> --out <snapshot.json>');
    save(options.out, { schema_version: 2, started_at: new Date().toISOString(), ...capture(repo, options.base) });
  } else if (mode === 'record') {
    if (!options.snapshot || !options.policy || !options.results || !options.out) fail('record --snapshot <file> --policy <policy.json> --results <reviews.json> --out <status.json> --repo <repo>');
    const snapshot = json(options.snapshot);
    validate(snapshot, schema.$defs.snapshot);
    same(capture(repo, snapshot.base_branch), snapshot);
    const policy = json(options.policy);
    if (!policy || typeof policy !== 'object') fail('Expected a review policy object; rerun the policy step.');
    if (policy.text !== null && typeof policy.text !== 'string') fail('Review policy text must be a string or null; rerun the policy step.');
    const review_policy = policyRecord({ base_sha: policy.base_sha, source: policy.source ?? null, text: policy.text ?? null, truncated: policy.truncated });
    samePolicy(repo, review_policy);
    const input = json(options.results);
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Expected validator result object.');
    const results = {}, evidence = {};
    for (const [name, result] of Object.entries(input)) {
      if (!known.includes(name)) fail(`Unknown validator: ${name}`);
      const allowed = name === 'visual-qa' ? [...statuses, 'PENDING'] : statuses;
      if (!result || !allowed.includes(result.status) || !Array.isArray(result.evidence) || !result.evidence.length || result.evidence.some(x => typeof x !== 'string' || !x.trim())) fail(`Invalid result/evidence: ${name}`);
      results[name] = result.status;
      evidence[name] = result.evidence;
    }
    const run = input['test-validator']?.test_execution;
    const test_execution = run && { ran: run.ran, command: run.command ?? null, exit_code: run.exit_code ?? null, pre_existing_failures: (run.pre_existing_failures ?? []).map(x => typeof x === 'string' ? x : JSON.stringify(x)) };
    const data = { schema_version: 2, timestamp: new Date().toISOString(), snapshot, review_policy, results, evidence, ...(test_execution && { test_execution }), overall: aggregate(results, []), warnings: [], errors: [] };
    check(data);
    save(options.out, data);
  } else if (mode === 'policy') {
    if (!options.snapshot || !options.out) fail('policy --snapshot <file> --out <policy.json> --repo <repo>');
    const snapshot = json(options.snapshot);
    validate(snapshot, schema.$defs.snapshot);
    same(capture(repo, snapshot.base_branch), snapshot);
    const policy = reviewPolicy(repo, policyBase(repo));
    save(options.out, policy);
    console.log(policy.source ? `Review policy: ${policy.source}${policy.truncated ? ' (truncated)' : ''}` : 'Review policy: none');
  } else if (mode === 'check' || mode === 'ready' || mode === 'pre-push') {
    if (positionals.length !== 1) fail(`${mode} <status.json> [--repo <repo>] [--base <ref>]`);
    const data = json(positionals[0]);
    if (mode === 'check') check(data);
    else {
      ready(data, repo, options.base);
      if (mode === 'pre-push') {
        const updates = readFileSync(0, 'utf8').trim().split('\n').filter(Boolean);
        for (const update of updates) {
          const fields = update.trim().split(/\s+/);
          if (fields.length !== 4) fail('Invalid pre-push update.');
          const [localRef, localSha, remoteRef] = fields;
          const currentBranch = localRef === `refs/heads/${data.snapshot.branch}` && remoteRef === localRef && localSha === data.snapshot.head_sha;
          const validatedTag = localRef.startsWith('refs/tags/') && remoteRef === localRef && git(repo, 'rev-parse', '--verify', `${localSha}^{commit}`) === data.snapshot.head_sha;
          if (!currentBranch && !validatedTag) fail('Push contains an unvalidated ref or deletion. Validate that branch separately.');
        }
      }
    }
  } else fail('Usage: validation-gate.mjs snapshot|policy|record|check|ready|pre-push ...');
  console.log(`OK: validation ${mode}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(`ERROR: ${error.message}`); process.exitCode = 1; }
}
