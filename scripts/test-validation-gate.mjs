#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gate = path.join(root, 'scripts/validation-gate.mjs');
const temporary = mkdtempSync(path.join(os.tmpdir(), 'workflow-validation-'));
let count = 0;
const run = (cmd, args, cwd, input) => spawnSync(cmd, args, { cwd, encoding: 'utf8', input });
function ok(result) { assert.equal(result.status, 0, result.stderr || result.stdout); return result.stdout.trim(); }
function rejected(result, pattern) { assert.notEqual(result.status, 0, result.stdout); assert.match(result.stderr + result.stdout, pattern); }
const git = (repo, ...args) => ok(run('git', args, repo));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value));
function fixture() {
  const repo = path.join(temporary, `repo-${++count}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Workflow Test');
  git(repo, 'config', 'user.email', 'workflow@example.invalid');
  git(repo, 'config', 'commit.gpgsign', 'false');
  git(repo, 'config', 'core.hooksPath', path.join(repo, '.git/hooks'));
  writeFileSync(path.join(repo, '.gitignore'), 'tmp/\n');
  writeFileSync(path.join(repo, 'code.txt'), 'initial\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'test: initial');
  // The review policy is read from the remote default branch (origin/HEAD); here it follows the local main.
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/heads/main');
  git(repo, 'switch', '-qc', 'feature');
  mkdirSync(path.join(repo, 'tmp'));
  writeFileSync(path.join(repo, 'tmp/current-plan.md'), '# Approved fixture plan\n');
  const results = Object.fromEntries(['intent-validator', 'doc-validator', 'security-validator', 'test-validator'].map(name => [name, { status: 'PASS', evidence: ['Fixture review/test log'] }]));
  results['test-validator'].test_execution = { ran: true, command: 'npm test', exit_code: 0, pre_existing_failures: [] };
  const invoke = (...args) => run(process.execPath, [gate, ...args, '--repo', repo], repo);
  const snapshot = () => ok(invoke('snapshot', '--base', 'main', '--out', 'tmp/snapshot.json'));
  const record = () => {
    writeJson(path.join(repo, 'tmp/results.json'), results);
    const policy = invoke('policy', '--snapshot', 'tmp/snapshot.json', '--out', 'tmp/review-policy.json');
    if (policy.status !== 0) return policy;
    return invoke('record', '--snapshot', 'tmp/snapshot.json', '--policy', 'tmp/review-policy.json', '--results', 'tmp/results.json', '--out', 'tmp/validation-status.json');
  };
  const ready = () => invoke('ready', 'tmp/validation-status.json', '--base', 'main');
  const readStatus = () => JSON.parse(readFileSync(path.join(repo, 'tmp/validation-status.json')));
  return { repo, results, invoke, snapshot, record, ready, readStatus };
}

try {
  const valid = fixture();
  valid.snapshot();
  ok(valid.record());
  ok(valid.ready());
  valid.results['doc-validator'].status = 'WARN';
  ok(valid.record());
  assert.equal(valid.readStatus().overall, 'WARN');
  ok(valid.ready());

  const skipped = fixture();
  skipped.snapshot();
  skipped.results['test-validator'].status = 'SKIP';
  ok(skipped.record());
  rejected(skipped.ready(), /did not execute: test-validator/);

  // Conditional reviews may be SKIP with a reason; the documentation review only while no document changed.
  const conditional = fixture();
  conditional.results['doc-validator'].status = 'SKIP';
  conditional.results['security-validator'].status = 'SKIP';
  writeFileSync(path.join(conditional.repo, 'code.txt'), 'changed\n');
  git(conditional.repo, 'commit', '-qam', 'test: code only');
  conditional.snapshot();
  ok(conditional.record());
  ok(conditional.ready());
  mkdirSync(path.join(conditional.repo, 'docs'));
  writeFileSync(path.join(conditional.repo, 'docs/Guide.MD'), '# Guide\n');
  git(conditional.repo, 'add', '.');
  git(conditional.repo, 'commit', '-qm', 'test: document');
  conditional.snapshot();
  ok(conditional.record());
  rejected(conditional.ready(), /doc-validator \(documents changed\)/);
  conditional.results['doc-validator'].status = 'PASS';
  ok(conditional.record());
  ok(conditional.ready());
  // A test PASS/WARN needs a recorded run; only a documents-only change may go without one.
  const untested = fixture();
  const execution = value => { untested.results['test-validator'].test_execution = value; ok(untested.record()); return untested.ready(); };
  mkdirSync(path.join(untested.repo, 'docs'));
  writeFileSync(path.join(untested.repo, 'docs/Guide.MD'), '# Guide\n');
  git(untested.repo, 'add', '.');
  git(untested.repo, 'commit', '-qm', 'test: document only');
  untested.snapshot();
  ok(execution({ ran: false }));
  ok(execution(undefined));
  writeFileSync(path.join(untested.repo, 'code.txt'), 'changed\n');
  git(untested.repo, 'commit', '-qam', 'test: code');
  untested.snapshot();
  for (const status of ['PASS', 'WARN']) {
    untested.results['test-validator'].status = status;
    rejected(execution(undefined), /no test run/);
    rejected(execution({ ran: false, command: null, exit_code: null }), /no test run/);
    rejected(execution({ ran: true, command: 'npm test | tail', exit_code: null }), /command or exit code/);
    rejected(execution({ ran: true, command: ' ', exit_code: 0 }), /command or exit code/);
    rejected(execution({ ran: true, command: 'npm test', exit_code: 1 }), /exited with 1/);
    // A listed old failure does not excuse a failing run; the run without it does pass.
    rejected(execution({ ran: true, command: 'npm test', exit_code: 1, pre_existing_failures: [{ test: 'old', base: 'fails too' }] }), /exited with 1/);
    ok(execution({ ran: true, command: 'npm test -- --skip old', exit_code: 0, pre_existing_failures: [{ test: 'old', base: 'fails too' }] }));
    ok(execution({ ran: true, command: 'npm test', exit_code: 0 }));
  }
  // A submodule update needs a test run even when diff.* settings hide it.
  const submodule = fixture();
  git(submodule.repo, 'config', 'diff.ignoreSubmodules', 'all');
  git(submodule.repo, 'switch', '-qc', 'gitlink', 'main');
  mkdirSync(path.join(submodule.repo, 'sub'));
  git(submodule.repo, 'update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},sub`);
  git(submodule.repo, 'commit', '-qm', 'test: gitlink');
  delete submodule.results['test-validator'].test_execution;
  submodule.snapshot();
  ok(submodule.record());
  rejected(submodule.ready(), /no test run/);
  git(submodule.repo, 'config', 'diff.relative', 'true');
  rejected(run(process.execPath, [gate, 'ready', path.join(submodule.repo, 'tmp/validation-status.json'), '--base', 'main', '--repo', path.join(submodule.repo, 'tmp')], submodule.repo), /no test run/);
  // Renaming a document to another extension still needs the documentation review.
  const renamed = fixture();
  git(renamed.repo, 'switch', '-q', 'main');
  writeFileSync(path.join(renamed.repo, 'guide.md'), '# Guide\n');
  git(renamed.repo, 'add', '.');
  git(renamed.repo, 'commit', '-qm', 'test: guide');
  git(renamed.repo, 'switch', '-q', 'feature');
  git(renamed.repo, 'reset', '-q', '--hard', 'main');
  git(renamed.repo, 'mv', 'guide.md', 'guide.txt');
  git(renamed.repo, 'commit', '-qm', 'test: rename');
  renamed.results['doc-validator'].status = 'SKIP';
  renamed.snapshot();
  ok(renamed.record());
  rejected(renamed.ready(), /documents changed/);
  // An on-request Standards Review is still accepted, and its FAIL still blocks.
  conditional.results['code-simplifier'] = { status: 'FAIL', evidence: ['Standards review log'] };
  ok(conditional.record());
  rejected(conditional.ready(), /failed/);
  const failed = fixture();
  failed.snapshot();
  failed.results['security-validator'].status = 'FAIL';
  ok(failed.record());
  assert.equal(failed.readStatus().overall, 'FAIL');
  rejected(failed.ready(), /failed/);
  const tampered = failed.readStatus();
  tampered.overall = 'PASS';
  writeJson(path.join(failed.repo, 'tmp/tampered.json'), tampered);
  rejected(failed.invoke('check', 'tmp/tampered.json'), /disagrees/);
  tampered.overall = 'FAIL';
  tampered.timestamp = 'not-a-date';
  writeJson(path.join(failed.repo, 'tmp/tampered.json'), tampered);
  rejected(failed.invoke('check', 'tmp/tampered.json'), /timestamp/);

  for (const mutation of ['missing-result', 'missing-evidence', 'unknown-validator']) {
    const f = fixture();
    f.snapshot();
    if (mutation === 'missing-result') delete f.results['security-validator'];
    if (mutation === 'missing-evidence') f.results['security-validator'].evidence = [];
    if (mutation === 'unknown-validator') f.results.typo = { status: 'PASS', evidence: ['x'] };
    rejected(f.record(), /required|evidence|Unknown/);
  }
  for (const change of ['head', 'base', 'plan', 'branch', 'dirty', 'untracked']) {
    const f = fixture();
    f.snapshot();
    ok(f.record());
    if (change === 'head') git(f.repo, 'commit', '--allow-empty', '-qm', 'test: new commit');
    if (change === 'base') {
      git(f.repo, 'switch', '-q', 'main');
      git(f.repo, 'commit', '--allow-empty', '-qm', 'test: base changed');
      git(f.repo, 'switch', '-q', 'feature');
    }
    if (change === 'plan') writeFileSync(path.join(f.repo, 'tmp/current-plan.md'), '# Different plan\n');
    if (change === 'branch') git(f.repo, 'switch', '-qc', 'other');
    if (change === 'dirty') writeFileSync(path.join(f.repo, 'code.txt'), 'changed\n');
    if (change === 'untracked') writeFileSync(path.join(f.repo, 'new-code.txt'), 'untracked\n');
    rejected(f.ready(), /stale|dirty/);
    rejected(f.record(), /stale|dirty/);
  }
  const cli = fixture();
  writeJson(path.join(cli.repo, '.cli-sync.json'), { enabled: true });
  git(cli.repo, 'add', '.cli-sync.json');
  git(cli.repo, 'commit', '-qm', 'test: cli enabled');
  cli.snapshot();
  ok(cli.record());
  rejected(cli.ready(), /cli-validator/);
  cli.results['cli-validator'] = { status: 'PASS', evidence: ['CLI review log'] };
  ok(cli.record());
  ok(cli.ready());

  const legacy = fixture();
  writeJson(path.join(legacy.repo, 'tmp/old.json'), { ready_for_pr: true, intent_validation: { status: 'FAIL' } });
  rejected(legacy.invoke('ready', 'tmp/old.json'), /schema_version/);
  // Actual installed hooks and local bare remote, with no network or user repo writes.
  const publication = fixture();
  ok(run('bash', [path.join(root, 'hooks/install-hooks.sh')], publication.repo));
  git(publication.repo, 'commit', '--allow-empty', '-qm', 'test: commit before validation');
  const remote = path.join(temporary, 'remote.git');
  git(temporary, 'init', '--bare', '-q', remote);
  git(publication.repo, 'remote', 'add', 'origin', remote);
  rejected(run('git', ['push', 'origin', 'feature'], publication.repo), /ENOENT/);
  publication.snapshot();
  ok(publication.record());
  ok(run('git', ['push', 'origin', 'feature'], publication.repo));
  git(publication.repo, 'commit', '--allow-empty', '-qm', 'test: unvalidated commit');
  rejected(run('git', ['push', 'origin', 'feature'], publication.repo), /stale/);
  publication.snapshot();
  ok(publication.record());
  git(publication.repo, 'tag', '-a', 'v-test', '-m', 'fixture tag');
  ok(run('git', ['push', 'origin', 'feature', '--tags'], publication.repo));
  rejected(run('git', ['push', 'origin', 'feature:other'], publication.repo), /unvalidated ref/);

  const custom = fixture();
  writeFileSync(path.join(custom.repo, '.git/hooks/pre-push'), '# custom user hook\n');
  rejected(run('bash', [path.join(root, 'hooks/install-hooks.sh')], custom.repo), /existing custom hook/);
  assert.equal(readFileSync(path.join(custom.repo, '.git/hooks/pre-push'), 'utf8'), '# custom user hook\n');
  const another = fixture();
  writeJson(path.join(another.repo, 'tmp/borrowed.json'), valid.readStatus());
  rejected(another.invoke('ready', 'tmp/borrowed.json'), /repository changed/);
  const linked = path.join(temporary, 'linked-worktree');
  git(publication.repo, 'worktree', 'add', '-qb', 'linked', linked, 'main');
  git(linked, 'config', 'core.hooksPath', path.join(temporary, 'custom-hooks'));
  ok(run('bash', [path.join(root, 'hooks/install-hooks.sh')], linked));
  mkdirSync(path.join(linked, 'tmp'), { recursive: true });
  writeJson(path.join(linked, 'tmp/results.json'), valid.results);
  ok(run(process.execPath, [gate, 'snapshot', '--repo', linked, '--base', 'main', '--out', 'tmp/snapshot.json'], linked));
  ok(run(process.execPath, [gate, 'policy', '--repo', linked, '--snapshot', 'tmp/snapshot.json', '--out', 'tmp/review-policy.json'], linked));
  ok(run(process.execPath, [gate, 'record', '--repo', linked, '--snapshot', 'tmp/snapshot.json', '--policy', 'tmp/review-policy.json', '--results', 'tmp/results.json', '--out', 'tmp/validation-status.json'], linked));
  ok(run('git', ['push', 'origin', 'linked'], linked));
  // post-merge 는 sh 래퍼가 Node 의 graft.mjs 를 호출한다(Graft CLI 가 없어도 종료 코드 0). 예전 bash 갱신 스크립트는 정리된다.
  const customHooks = path.join(temporary, 'custom-hooks');
  assert.ok(existsSync(path.join(customHooks, 'workflow/scripts/graft.mjs')));
  assert.ok(!existsSync(path.join(customHooks, 'workflow/scripts/graft-refresh.sh')));
  ok(spawnSync('sh', [path.join(customHooks, 'post-merge')], { cwd: linked, encoding: 'utf8', env: { ...process.env, GRAFT_PACKAGE: '@nanonets/graft@0.0.0' } }));
  // 설정 저장소 자신에 hook 을 설치하면 브랜치가 바꾼 실행기가 아니라 설치본(~/.claude) 실행기를 쓴다(worktree 포함).
  const selfRepo = path.join(temporary, 'setup-self');
  for (const dir of ['hooks', 'scripts', 'schemas']) mkdirSync(path.join(selfRepo, dir), { recursive: true });
  for (const file of ['hooks/install-hooks.sh', 'hooks/pre-commit', 'hooks/pre-push', 'hooks/post-merge']) {
    writeFileSync(path.join(selfRepo, file), readFileSync(path.join(root, file)));
  }
  // 실행기·Graft 갱신·스키마 세 파일 모두 브랜치 것과 설치본 것을 다른 내용으로 두어 어느 쪽을 복사했는지 각각 확인한다.
  const copied = ['scripts/validation-gate.mjs', 'scripts/graft.mjs', 'schemas/validation-status.schema.json'];
  for (const file of copied) writeFileSync(path.join(selfRepo, file), `// branch ${file}\n`);
  git(temporary, 'init', '-q', selfRepo);
  const selfHome = path.join(temporary, 'self-home');
  const installSelf = (cwd, ...args) => spawnSync('bash', [path.join(selfRepo, 'hooks/install-hooks.sh'), ...args], { cwd, encoding: 'utf8', env: { ...process.env, HOME: selfHome } });
  const installed = (file) => path.join(selfHome, '.claude', file);
  rejected(installSelf(selfRepo), /setup\.sh/);
  assert.ok(!existsSync(path.join(selfRepo, '.git/hooks/pre-push')));
  for (const file of copied) {
    mkdirSync(path.dirname(installed(file)), { recursive: true });
    writeFileSync(installed(file), `// installed ${file}\n`);
  }
  // 설치본 중 하나라도 없으면 복사 전에 그 파일을 알리고 멈춘다(cp 실패 메시지가 아니라 설치기의 안내).
  for (const file of copied) {
    rmSync(installed(file));
    rejected(installSelf(selfRepo), new RegExp(`${file.replace(/\./g, '\\.')} 이 없으니 \\./setup\\.sh`));
    assert.ok(!existsSync(path.join(selfRepo, '.git/hooks/pre-push')));
    writeFileSync(installed(file), `// installed ${file}\n`);
  }
  const assertInstalledCopies = () => {
    for (const file of copied) {
      assert.equal(readFileSync(path.join(selfRepo, '.git/hooks/workflow', file), 'utf8'), `// installed ${file}\n`, file);
    }
  };
  ok(installSelf(selfRepo));
  assertInstalledCopies();
  git(selfRepo, 'add', '-A');
  git(selfRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'test: self');
  const selfLinked = path.join(temporary, 'setup-self-linked');
  git(selfRepo, 'worktree', 'add', '-qb', 'self-linked', selfLinked);
  rmSync(path.join(selfRepo, '.git/hooks/workflow'), { recursive: true });
  ok(installSelf(selfLinked));
  assertInstalledCopies();
  // 리뷰 정책은 기본 브랜치(origin/HEAD) 의 REVIEW.md 만 쓴다. 브랜치가 바꾼 REVIEW.md·심볼릭 링크는 정책이 아니다.
  const policyFixture = setup => {
    const f = fixture();
    git(f.repo, 'switch', '-q', 'main');
    setup(f.repo);
    git(f.repo, 'add', '-A');
    git(f.repo, 'commit', '-qm', 'test: policy base', '--allow-empty');
    git(f.repo, 'switch', '-q', 'feature');
    git(f.repo, 'reset', '-q', '--hard', 'main');
    return { ...f, policy: () => f.invoke('policy', '--snapshot', 'tmp/snapshot.json', '--out', 'tmp/review-policy.json'), readPolicy: () => JSON.parse(readFileSync(path.join(f.repo, 'tmp/review-policy.json'))) };
  };
  const based = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), '# base policy\n'));
  writeFileSync(path.join(based.repo, 'REVIEW.md'), '# head policy\n');
  git(based.repo, 'commit', '-qam', 'test: branch rewrites policy');
  based.snapshot();
  assert.match(ok(based.policy()), /Review policy: REVIEW\.md@/);
  const basePolicy = based.readPolicy();
  assert.equal(basePolicy.text, '# base policy');
  assert.equal(basePolicy.base_sha, git(based.repo, 'rev-parse', 'main'));
  assert.equal(basePolicy.truncated, false);
  // --repo 가 하위 디렉터리여도 저장소 루트의 REVIEW.md 를 읽는다.
  mkdirSync(path.join(based.repo, 'sub'), { recursive: true });
  ok(run(process.execPath, [gate, 'policy', '--repo', path.join(based.repo, 'sub'), '--snapshot', 'tmp/snapshot.json', '--out', 'tmp/sub-policy.json'], based.repo));
  assert.equal(JSON.parse(readFileSync(path.join(based.repo, 'tmp/sub-policy.json'))).text, '# base policy');
  writeFileSync(path.join(based.repo, 'code.txt'), 'after snapshot\n');
  git(based.repo, 'commit', '-qam', 'test: after snapshot');
  rejected(based.policy(), /stale/);
  const absent = policyFixture(() => {});
  writeFileSync(path.join(absent.repo, 'REVIEW.md'), '# only on the branch\n');
  git(absent.repo, 'add', 'REVIEW.md');
  git(absent.repo, 'commit', '-qm', 'test: branch adds policy');
  absent.snapshot();
  assert.match(ok(absent.policy()), /Review policy: none/);
  assert.deepEqual(absent.readPolicy(), { base_sha: git(absent.repo, 'rev-parse', 'main'), source: null, truncated: false, text: null });
  const empty = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), '  \n\n'));
  empty.snapshot();
  assert.match(ok(empty.policy()), /Review policy: none/);
  assert.equal(empty.readPolicy().text, null);
  const linkedPolicy = policyFixture(repo => { writeFileSync(path.join(repo, 'target.md'), '# via link\n'); symlinkSync('target.md', path.join(repo, 'REVIEW.md')); });
  linkedPolicy.snapshot();
  ok(linkedPolicy.policy());
  assert.equal(linkedPolicy.readPolicy().text, null);
  const long = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), 'x'.repeat(9000)));
  long.snapshot();
  assert.match(ok(long.policy()), /\(truncated\)/);
  assert.ok(long.readPolicy().text.endsWith('[policy truncated at 8000 characters]'));
  assert.equal(long.readPolicy().text.length, 8000 + '\n[policy truncated at 8000 characters]'.length);
  const huge = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), 'x'.repeat(1024 * 1024 + 1)));
  huge.snapshot();
  rejected(huge.policy(), /larger than/);
  const broken = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), '# base policy\n'));
  broken.snapshot();
  const snapshotFile = path.join(broken.repo, 'tmp/snapshot.json');
  writeJson(snapshotFile, { ...JSON.parse(readFileSync(snapshotFile)), base_sha: '0'.repeat(40) });
  rejected(broken.policy(), /stale/);
  // 정책 단계를 건너뛰거나 정책 결과·상태를 고치면 record·ready 가 막는다.
  const bound = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), '# bound policy\n'));
  bound.snapshot();
  writeJson(path.join(bound.repo, 'tmp/results.json'), bound.results);
  const recordWith = (...extra) => bound.invoke('record', '--snapshot', 'tmp/snapshot.json', ...extra, '--results', 'tmp/results.json', '--out', 'tmp/validation-status.json');
  rejected(recordWith(), /--policy/);
  ok(bound.policy());
  const policyFile = path.join(bound.repo, 'tmp/review-policy.json');
  const realPolicy = bound.readPolicy();
  writeJson(policyFile, { ...realPolicy, text: null, source: null });
  rejected(recordWith('--policy', 'tmp/review-policy.json'), /does not match/);
  writeJson(policyFile, { ...realPolicy, text: '# weaker policy' });
  rejected(recordWith('--policy', 'tmp/review-policy.json'), /does not match/);
  writeJson(policyFile, { ...realPolicy, base_sha: '0'.repeat(40) });
  rejected(recordWith('--policy', 'tmp/review-policy.json'), /another default branch/);
  writeJson(policyFile, { ...realPolicy, text: ['# bound policy'] });
  rejected(recordWith('--policy', 'tmp/review-policy.json'), /string or null/);
  writeJson(policyFile, realPolicy);
  ok(recordWith('--policy', 'tmp/review-policy.json'));
  assert.equal(bound.readStatus().review_policy.source, realPolicy.source);
  ok(bound.ready());
  const statusFile = path.join(bound.repo, 'tmp/validation-status.json');
  const realStatus = bound.readStatus();
  writeJson(statusFile, { ...realStatus, review_policy: { ...realStatus.review_policy, source: null, sha256: null } });
  rejected(bound.ready(), /does not match/);
  const { review_policy: _dropped, ...withoutPolicy } = realStatus;
  writeJson(statusFile, withoutPolicy);
  rejected(bound.ready(), /review_policy: required/);
  // 정책은 대상 브랜치가 아닌 기본 브랜치(origin/HEAD)에서 읽는다. 대상 브랜치는 PR 을 여는 사람이 고른다.
  const targeted = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), '# default policy\n'));
  git(targeted.repo, 'switch', '-qc', 'weak', 'main');
  writeFileSync(path.join(targeted.repo, 'REVIEW.md'), '# weak policy\n');
  git(targeted.repo, 'commit', '-qam', 'test: weaker policy on another branch');
  git(targeted.repo, 'switch', '-q', 'feature');
  git(targeted.repo, 'reset', '-q', '--hard', 'weak');
  ok(targeted.invoke('snapshot', '--base', 'weak', '--out', 'tmp/snapshot.json'));
  assert.match(ok(targeted.policy()), /REVIEW\.md@/);
  assert.equal(targeted.readPolicy().text, '# default policy');
  assert.equal(targeted.readPolicy().base_sha, git(targeted.repo, 'rev-parse', 'main'));
  writeJson(path.join(targeted.repo, 'tmp/results.json'), targeted.results);
  const recordTargeted = () => targeted.invoke('record', '--snapshot', 'tmp/snapshot.json', '--policy', 'tmp/review-policy.json', '--results', 'tmp/results.json', '--out', 'tmp/validation-status.json');
  ok(recordTargeted());
  assert.equal(targeted.readStatus().review_policy.base_sha, git(targeted.repo, 'rev-parse', 'main'));
  ok(targeted.invoke('ready', 'tmp/validation-status.json', '--base', 'weak'));
  // 기본 브랜치가 움직이면(REVIEW.md 가 그대로여도) 정책을 다시 읽어야 한다.
  git(targeted.repo, 'switch', '-q', 'main');
  writeFileSync(path.join(targeted.repo, 'other.txt'), 'unrelated\n');
  git(targeted.repo, 'add', 'other.txt');
  git(targeted.repo, 'commit', '-qm', 'test: default branch moves without touching the policy');
  git(targeted.repo, 'switch', '-q', 'feature');
  rejected(targeted.invoke('ready', 'tmp/validation-status.json', '--base', 'weak'), /default branch/);
  git(targeted.repo, 'switch', '-q', 'main');
  writeFileSync(path.join(targeted.repo, 'REVIEW.md'), '# stricter default policy\n');
  git(targeted.repo, 'commit', '-qam', 'test: default policy moves');
  git(targeted.repo, 'switch', '-q', 'feature');
  rejected(targeted.invoke('ready', 'tmp/validation-status.json', '--base', 'weak'), /default branch/);
  rejected(recordTargeted(), /default branch/);
  // 실제 원격 추적 구조: origin/HEAD -> origin/main. 로컬 main 만 움직이면 정책 기준은 그대로이고,
  // fetch 로 origin/main 이 움직여야 정책을 다시 읽어야 한다(로컬 브랜치와 원격 tip 을 혼동하지 않는다).
  const tracked = policyFixture(repo => writeFileSync(path.join(repo, 'REVIEW.md'), '# remote policy\n'));
  git(tracked.repo, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(tracked.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git(tracked.repo, 'switch', '-q', 'main');
  writeFileSync(path.join(tracked.repo, 'REVIEW.md'), '# local-only policy\n');
  git(tracked.repo, 'commit', '-qam', 'test: local main moves, not pushed');
  git(tracked.repo, 'switch', '-q', 'feature');
  tracked.snapshot();
  ok(tracked.policy());
  assert.equal(tracked.readPolicy().text, '# remote policy');
  assert.equal(tracked.readPolicy().base_sha, git(tracked.repo, 'rev-parse', 'refs/remotes/origin/main'));
  writeJson(path.join(tracked.repo, 'tmp/results.json'), tracked.results);
  ok(tracked.invoke('record', '--snapshot', 'tmp/snapshot.json', '--policy', 'tmp/review-policy.json', '--results', 'tmp/results.json', '--out', 'tmp/validation-status.json'));
  ok(tracked.invoke('ready', 'tmp/validation-status.json', '--base', 'main'));
  git(tracked.repo, 'update-ref', 'refs/remotes/origin/main', 'main');  // fetch 가 원격의 새 tip 을 가져온 상태
  rejected(tracked.invoke('ready', 'tmp/validation-status.json', '--base', 'main'), /default branch|stale/);
  // 기본 브랜치를 모르면 대상 브랜치로 대신하지 않고 멈춘다.
  const headless = policyFixture(() => {});
  git(headless.repo, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
  headless.snapshot();
  rejected(headless.policy(), /origin\/HEAD/);
  const plan = fixture();
  const planHook = path.join(root, 'hooks/copy-plan-on-accept.mjs');
  const hookInput = JSON.stringify({ tool_name: 'ExitPlanMode', cwd: plan.repo, session_id: 'fixture-session' });
  const planEnv = { ...process.env, WORKFLOW_APPROVED_PLAN: '' };
  ok(spawnSync(process.execPath, [planHook], { cwd: plan.repo, encoding: 'utf8', input: hookInput, env: planEnv }));
  assert.equal(readFileSync(path.join(plan.repo, 'tmp/current-plan.md'), 'utf8'), '# Approved fixture plan\n');
  const approved = path.join(temporary, 'explicit-plan.md');
  writeFileSync(approved, '# Explicit approved plan\n');
  ok(spawnSync(process.execPath, [planHook], { cwd: plan.repo, encoding: 'utf8', input: hookInput, env: { ...planEnv, WORKFLOW_APPROVED_PLAN: approved } }));
  assert.equal(readFileSync(path.join(plan.repo, 'tmp/current-plan.md'), 'utf8'), '# Explicit approved plan\n');
  console.log(`OK: validation gate, stale-state rejection and real push hooks (${count} isolated repositories)`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
