#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync, realpathSync, rmSync, existsSync, chmodSync, utimesSync, symlinkSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ps from './lib/plan-status.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'scripts/plan-status.mjs');
const temporary = mkdtempSync(path.join(os.tmpdir(), 'plan-status-'));
let seq = 0;
const fresh = () => path.join(temporary, 'dir-' + ++seq);
const base = { intent: '테스트 의도', task: { issue_url: 'https://example.invalid/o/r/issues/1' }, steps: [
  { id: 's1', title: '분석', agent: 'backend' },
  { id: 's2', title: '구현', agent: 'backend', depends_on: ['s1'] },
  { id: 's3', title: '테스트', agent: 'qa', depends_on: ['s2'] },
] };
const copy = (v) => JSON.parse(JSON.stringify(v));
const raises = (fn, pattern) => assert.throws(fn, (e) => e instanceof ps.PlanStatusError && pattern.test(e.message), String(pattern));
const waitFor = async (cond, ms = 5000) => { const until = Date.now() + ms; while (!cond() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 20)); };
const rejects = (promise, pattern) => assert.rejects(promise, (e) => e instanceof ps.PlanStatusError && pattern.test(e.message), String(pattern));
const at = (minutes) => new Date(Date.UTC(2026, 0, 1, 0, minutes));

// 검증
assert.deepEqual(ps.validatePlanInput(base), []);
assert.match(ps.validatePlanInput({ ...base, intent: ' ' }).join(), /intent/);
assert.match(ps.validatePlanInput({ ...base, steps: [] }).join(), /steps/);
assert.match(ps.validatePlanInput({ intent: 'x', steps: [{ id: 'a', title: 't' }, { id: 'a', title: 't' }] }).join(), /중복/);
assert.match(ps.validatePlanInput({ intent: 'x', steps: [{ id: 'a', title: 't', depends_on: ['b'] }] }).join(), /없는 Step/);
assert.match(ps.validatePlanInput({ intent: 'x', steps: [{ id: 'a', title: 't', depends_on: ['b'] }, { id: 'b', title: 't', depends_on: ['a'] }] }).join(), /순환/);

// 등록과 전이
{
  const dir = fresh();
  const plan = ps.initPlan(dir, base, at(0));
  assert.equal(plan.revision, 1);
  raises(() => ps.initPlan(dir, base), /이미 Plan/);
  raises(() => ps.transition(dir, { stepId: 's2', to: 'IN_PROGRESS' }), /선행 Step/);
  raises(() => ps.transition(dir, { stepId: 's1', to: 'DONE' }), /허용되지 않습니다/);
  raises(() => ps.transition(dir, { stepId: 'zz', to: 'IN_PROGRESS' }), /없는 Step/);
  ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS', now: at(0) });
  raises(() => ps.transition(dir, { stepId: 's1', to: 'BLOCKED', type: 'bad', reason: 'x' }), /막힘 유형/);
  raises(() => ps.transition(dir, { stepId: 's1', to: 'BLOCKED', type: 'decision' }), /막힘 사유/);
  ps.transition(dir, { stepId: 's1', to: 'BLOCKED', type: 'decision', reason: '인증 방식 결정 필요', now: at(1) });
  let info = ps.analyze(dir, { now: at(2) });
  assert.deepEqual(info.attention, [{ step: 's1', flag: 'needs-decision' }]);
  ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS', now: at(3) });
  assert.equal(ps.mergedSteps(dir).s1.started_at, at(0).toISOString(), '막힘 해소 후에도 시작 시각을 유지한다');
  ps.transition(dir, { stepId: 's1', to: 'DONE', now: at(5) });
  raises(() => ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS' }), /허용되지 않습니다/);
  info = ps.analyze(dir, { now: at(5) });
  assert.deepEqual(info.progress, { done: 1, total: 3, percent: 33 });
  assert.deepEqual(info.agents.map((a) => [a.agent, a.done, a.total]), [['backend', 1, 2], ['qa', 0, 1]]);
  const events = JSON.parse(readFileSync(path.join(dir, 'status/backend.json'))).events;
  assert.deepEqual(events.map((e) => e.to), ['IN_PROGRESS', 'BLOCKED', 'IN_PROGRESS', 'DONE']);
}

// 정체·장시간·실패 재시도
{
  const dir = fresh();
  ps.initPlan(dir, base, at(0));
  ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS', now: at(0) });
  assert.deepEqual(ps.analyze(dir, { now: at(9) }).attention, []);
  assert.deepEqual(ps.analyze(dir, { now: at(11) }).attention, [{ step: 's1', flag: 'stalled' }]);
  ps.touch(dir, at(30));
  assert.deepEqual(ps.analyze(dir, { now: at(32) }).attention, [{ step: 's1', flag: 'long' }], '활동이 있으면 정체가 아니라 장시간으로 표시한다');
  ps.transition(dir, { stepId: 's1', to: 'FAILED', now: at(33) });
  assert.deepEqual(ps.analyze(dir, { now: at(33) }).attention, [{ step: 's1', flag: 'failed' }]);
  ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS', now: at(34) });
  assert.equal(ps.mergedSteps(dir).s1.attempts, 2);
  ps.transition(dir, { stepId: 's1', to: 'DONE', now: at(35) });
  ps.transition(dir, { stepId: 's2', to: 'IN_PROGRESS', now: at(35) });
  assert.deepEqual(ps.analyze(dir, { now: at(60), thresholds: { stallMinutes: 100, longMinutes: 100 } }).attention, [], '장시간은 정한 기준(분)으로만 판정한다');
}

// 개정
{
  const dir = fresh();
  ps.initPlan(dir, base, at(0));
  const reorder = copy(base); reorder.steps[2].agent = 'dev';
  let result = ps.revisePlan(dir, reorder, { reason: '담당 조정', now: at(1) });
  assert.equal(result.plan.approval, 'approved');
  assert.equal(result.plan.revision_info.approved_by, 'auto');
  const added = copy(base); added.steps.push({ id: 's4', title: '마무리', depends_on: ['s3'] });
  result = ps.revisePlan(dir, added, { reason: '마무리 Step 추가', now: at(2) });
  assert.equal(result.plan.approval, 'proposed');
  assert.match(result.change.reasons.join(), /Step 추가 또는 병합: s4/);
  assert.equal(ps.currentPlan(dir).revision, 2, '승인 전에는 현재 개정이 바뀌지 않는다');
  assert.deepEqual(ps.analyze(dir).pending_revisions, [3]);
  raises(() => ps.revisePlan(dir, added, { reason: '재시도' }), /승인 대기/);
  ps.approveRevision(dir, 3, at(3));
  assert.equal(ps.currentPlan(dir).revision, 3);
  assert.equal(ps.currentPlan(dir).revision_info.approved_by, 'user');
  raises(() => ps.revisePlan(dir, { ...added, intent: '다른 의도' }, { reason: 'x' }), /의도/);
  raises(() => ps.revisePlan(dir, added, {}), /사유/);
  const removed = copy(added); removed.steps = removed.steps.filter((s) => s.id !== 's4');
  result = ps.revisePlan(dir, removed, { reason: '불필요', approved: true, now: at(4) });
  assert.equal(result.plan.revision_info.approved_by, 'user');
  assert.deepEqual(ps.analyze(dir).superseded, ['s4']);
  assert.equal(ps.analyze(dir).progress.total, 3, '폐기된 Step 은 진행률에서 제외한다');
  const revive = copy(removed); revive.steps.push({ id: 's4', title: '되살림' });
  raises(() => ps.revisePlan(dir, revive, { reason: 'x', approved: true }), /폐기된 Step id/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('plan.')).sort(), ['plan.r1.json', 'plan.r2.json', 'plan.r3.json', 'plan.r4.json']);
}
// 분할(replaces 로 대응) 은 자동 승인, 거부된 개정은 현재가 되지 않는다
{
  const dir = fresh();
  ps.initPlan(dir, base, at(0));
  const split = copy(base);
  split.steps = [base.steps[0], { id: 's2a', title: '구현 A', agent: 'backend', depends_on: ['s1'], replaces: ['s2'] }, { id: 's2b', title: '구현 B', agent: 'backend', depends_on: ['s2a'], replaces: ['s2'] }, { ...base.steps[2], depends_on: ['s2b'] }];
  const result = ps.revisePlan(dir, split, { reason: '구현 분할', now: at(1) });
  assert.equal(result.plan.approval, 'approved');
  assert.deepEqual(ps.analyze(dir).superseded, ['s2']);
  const edit = copy(split); edit.steps[0].title = '다른 문구';
  const proposed = ps.revisePlan(dir, edit, { reason: '문구', now: at(2) });
  assert.equal(proposed.plan.approval, 'proposed');
  ps.rejectRevision(dir, proposed.plan.revision);
  assert.equal(ps.currentPlan(dir).revision, 2);
  const oneToOne = copy(split); oneToOne.steps[0] = { id: 's1x', title: '다른 분석', agent: 'backend', replaces: ['s1'] }; oneToOne.steps[1].depends_on = ['s1x'];
  const replaced = ps.revisePlan(dir, oneToOne, { reason: '1:1 대체', now: at(3) });
  assert.equal(replaced.plan.approval, 'proposed', '1:1 대체는 문구 변경과 같아서 승인이 필요하다');
  assert.match(replaced.change.reasons.join(), /1:1 대체: s1/);
}

// 동시 갱신: 실제로 동시에 실행한 두 프로세스가 같은 에이전트 파일·다른 에이전트 파일에 쓸 때 기록을 잃지 않는다
{
  const { spawn } = await import('node:child_process');
  const dir = fresh();
  const steps = Array.from({ length: 80 }, (_, i) => ({ id: 'p' + i, title: 'P' + i, agent: i % 3 === 0 ? 'other' : 'same' }));
  ps.initPlan(dir, { intent: 'x', steps });
  const script = "import * as ps from '" + path.join(root, 'scripts/lib/plan-status.mjs') + "'; const [dir, parity] = process.argv.slice(1); for (let i = Number(parity); i < 80; i += 2) { ps.transition(dir, { stepId: 'p' + i, to: 'IN_PROGRESS' }); ps.touch(dir); }";
  const runAsync = (parity) => new Promise((resolve) => { const child = spawn(process.execPath, ['--input-type=module', '-e', script, dir, String(parity)]); let err = ''; child.stderr.on('data', (d) => (err += d)); child.on('close', (code) => resolve({ code, err })); });
  const results = await Promise.all([runAsync(0), runAsync(1)]);
  results.forEach((r) => assert.equal(r.code, 0, r.err));
  const merged = ps.mergedSteps(dir);
  assert.equal(Object.values(merged).filter((e) => e.state === 'IN_PROGRESS').length, 80, '동시 갱신에서 잃어버린 Step 이 없다');
  const events = ps.readStatuses(dir).flatMap((s) => s.events);
  assert.equal(events.length, 80);
  assert.doesNotThrow(() => JSON.parse(readFileSync(path.join(dir, 'activity.json'))));
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.tmp') || n === '.lock'), []);
  assert.deepEqual(readdirSync(path.join(dir, 'status')).filter((n) => n.endsWith('.tmp')), []);
}

// 저장소 연결: 실제 git worktree 로 확인, 워크트리를 지워도 파일이 남는다
{
  const store = path.join(temporary, 'store');
  const repo = path.join(temporary, 'repo');
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'repo-wt1');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  raises(() => ps.link(repo, { store }), /메인 체크아웃/);
  assert.equal(existsSync(path.join(repo, 'tmp')), false, '메인 체크아웃에는 아무것도 만들지 않는다');
  const first = ps.link(wt, { store });
  assert.equal(first.created, true);
  assert.equal(path.basename(path.dirname(first.dir)), 'repo');
  assert.ok(lstatSync(path.join(wt, 'tmp/plan-status')).isSymbolicLink());
  assert.equal(realpathSync(path.join(wt, 'tmp/plan-status')), realpathSync(first.dir));
  assert.equal(ps.link(wt, { store }).created, false, '다시 실행해도 같은 링크를 유지한다');
  ps.initPlan(path.join(wt, 'tmp/plan-status'), base);
  ps.transition(path.join(wt, 'tmp/plan-status'), { stepId: 's1', to: 'IN_PROGRESS' });
  writeFileSync(path.join(wt, '.plan-status.json'), JSON.stringify({ stall_minutes: 1, long_minutes: 5 }));
  assert.deepEqual(ps.loadThresholds(first.dir), { stallMinutes: 1, longMinutes: 5 });
  writeFileSync(path.join(wt, '.plan-status.json'), JSON.stringify({ stall_minutes: -1 }));
  assert.deepEqual(ps.loadThresholds(first.dir), ps.DEFAULT_THRESHOLDS, '잘못된 값은 기본값을 쓴다');
  rmSync(path.join(wt, '.plan-status.json'));
  let listed = ps.listTasks(store);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].lifecycle, '진행');
  // 활동 기준: hook(기본)은 Step 갱신·touch 만, files 는 worktree 의 바뀐 파일과 마지막 커밋 시각도 본다
  {
    const dir = path.join(wt, 'tmp/plan-status');
    const t0 = Date.now();
    const later = (m) => new Date(t0 + m * 60000);
    const meta = () => JSON.parse(readFileSync(path.join(first.dir, 'meta.json'), 'utf8'));
    ps.transition(dir, { stepId: 's1', to: 'DONE', now: new Date(t0) });
    ps.transition(dir, { stepId: 's2', to: 'IN_PROGRESS', now: new Date(t0) });
    mkdirSync(path.join(wt, 'src'), { recursive: true });
    writeFileSync(path.join(wt, 'src', 'work.txt'), 'x');
    utimesSync(path.join(wt, 'src', 'work.txt'), later(15), later(15));
    assert.equal(ps.activitySource(dir), 'hook');
    assert.deepEqual(ps.analyze(dir, { now: later(17) }).attention.map((a) => a.flag), ['stalled'], 'hook 기준에서는 파일 변경을 활동으로 보지 않는다');
    ps.setActivitySource(dir, 'files');
    const filesInfo = ps.analyze(dir, { now: later(17.1) });
    assert.equal(filesInfo.activity_source, 'files');
    assert.deepEqual(filesInfo.attention, [], 'files 기준에서는 바뀐 파일의 수정 시각이 활동이다');
    assert.equal(ps.link(wt, { store }).created, false);
    assert.equal(meta().activity_source, 'files', '다시 link 해도 활동 기준을 지우지 않는다');
    raises(() => ps.setActivitySource(dir, 'agent'), /활동 기준/);
    // touch 는 하위 디렉터리에서도 위로 올라가 tmp/plan-status 를 찾는다
    utimesSync(path.join(dir, 'activity.json'), new Date(t0 - 60000), new Date(t0 - 60000));
    const before = JSON.parse(readFileSync(path.join(dir, 'activity.json'))).last_activity;
    const touched = spawnSync(process.execPath, [cli, 'touch'], { cwd: path.join(wt, 'src'), encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
    assert.equal(touched.status, 0, touched.stderr);
    const afterTouch = JSON.parse(readFileSync(path.join(dir, 'activity.json'))).last_activity;
    assert.notEqual(afterTouch, before);
    spawnSync(process.execPath, [cli, 'touch'], { cwd: wt, encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'activity.json'))).last_activity, afterTouch, '30초 안의 touch 는 다시 쓰지 않는다');
    // hook 입력(stdin JSON)의 cwd 를 먼저 쓴다
    utimesSync(path.join(dir, 'activity.json'), new Date(t0 - 60000), new Date(t0 - 60000));
    const viaHook = spawnSync(process.execPath, [cli, 'touch'], { cwd: temporary, input: JSON.stringify({ hook_event_name: 'PostToolUse', cwd: path.join(wt) }), encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
    assert.equal(viaHook.status, 0, viaHook.stderr);
    assert.notEqual(JSON.parse(readFileSync(path.join(dir, 'activity.json'))).last_activity, afterTouch, 'hook 입력의 cwd 로 찾은 worktree 에 기록한다');
    // hook 의 touch 는 중앙 저장소 밖을 가리키는 tmp/plan-status 링크를 따라가지 않는다
    const evilRepo = path.join(temporary, 'evil');
    const victim = path.join(temporary, 'victim');
    mkdirSync(path.join(evilRepo, 'tmp'), { recursive: true });
    mkdirSync(victim);
    symlinkSync(victim, path.join(evilRepo, 'tmp', 'plan-status'));
    const evil = spawnSync(process.execPath, [cli, 'touch'], { cwd: evilRepo, input: JSON.stringify({ cwd: evilRepo }), encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
    assert.equal(evil.status, 0, evil.stderr);
    assert.deepEqual(readdirSync(victim), [], '중앙 저장소 밖에는 쓰지 않는다');
    // 명시 명령도 중앙 저장소 밖을 가리키는 링크를 따라 쓰지 않는다
    writeFileSync(path.join(temporary, 'p.json'), JSON.stringify(base));
    const evilInit = spawnSync(process.execPath, [cli, 'init', '--file', path.join(temporary, 'p.json')], { cwd: evilRepo, encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
    assert.equal(evilInit.status, 1);
    assert.match(evilInit.stderr, /중앙 저장소/);
    assert.deepEqual(readdirSync(victim), []);
    // link 는 tmp 자체가 심볼릭 링크면 거부한다
    const evilWt = path.join(temporary, 'repo-wt-evil');
    git(repo, 'worktree', 'add', '-q', '-b', 'evil', evilWt);
    symlinkSync(victim, path.join(evilWt, 'tmp'));
    raises(() => ps.link(evilWt, { store }), /심볼릭 링크/);
    assert.deepEqual(readdirSync(victim), []);
    git(repo, 'worktree', 'remove', '--force', evilWt);
    // CLI: activity 명령
    const activityRun = spawnSync(process.execPath, [cli, 'activity', 'hook'], { cwd: wt, encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
    assert.equal(activityRun.status, 0, activityRun.stderr);
    assert.equal(meta().activity_source, 'hook');
    rmSync(path.join(wt, 'src'), { recursive: true });
  }
  git(repo, 'worktree', 'remove', '--force', wt);
  assert.ok(existsSync(path.join(first.dir, 'plan.r1.json')), '워크트리 삭제 뒤에도 Plan 파일이 남는다');
  listed = ps.listTasks(store);
  assert.equal(listed[0].lifecycle, '중단');
  assert.equal(listed[0].alive, false);
}

// CLI 전체 흐름
{
  const store = path.join(temporary, 'cli-store');
  const dir = path.join(temporary, 'cli-dir');
  const file = path.join(temporary, 'plan.json');
  writeFileSync(file, JSON.stringify(base));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--dir', dir, '--store', store], { encoding: 'utf8' });
  const okRun = (...args) => { const r = run(...args); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const badActivity = run('init', '--file', file, '--activity', 'agent');
  assert.equal(badActivity.status, 1);
  assert.equal(existsSync(path.join(dir, 'plan.r1.json')), false, '잘못된 활동 기준이면 Plan 을 등록하지 않는다');
  assert.match(okRun('init', '--file', file, '--activity', 'files'), /Plan 등록: r1 .*활동 기준: files/);
  okRun('step', 'start', 's1');
  const blocked = run('step', 'block', 's1', '--type', 'decision');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /막힘 사유/);
  okRun('step', 'block', 's1', '--type', 'decision', '--reason', '결정 필요');
  const shown = okRun('show');
  assert.match(shown, /판단 필요/);
  assert.match(shown, /decision: 결정 필요/);
  assert.equal(JSON.parse(okRun('show', '--json')).attention[0].flag, 'needs-decision');
  assert.equal(okRun('touch'), '');
  assert.match(run('step', 'done', 's1').stderr, /허용되지 않습니다/);
  assert.equal(run('bogus').status, 1);
  assert.match(okRun('--help'), /plan-status/);
  // 제어 문자는 출력 전에 공백으로 바꾼다
  okRun('step', 'start', 's1');
  okRun('step', 'block', 's1', '--type', 'external', '--reason', 'x\x1b]0;PWNED\x07\x1b[2Jy');
  const escaped = okRun('show');
  assert.equal(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(escaped), false, 'show 출력에 제어 문자가 없다');
  assert.match(escaped, /external: x \]0;PWNED {2}\[2Jy/);
  const nowhere = path.join(temporary, 'no-link');
  mkdirSync(nowhere);
  const noLink = spawnSync(process.execPath, [cli, 'init', '--file', file], { cwd: nowhere, encoding: 'utf8' });
  assert.equal(noLink.status, 1);
  assert.match(noLink.stderr, /link/);
  assert.equal(existsSync(path.join(nowhere, 'tmp')), false, 'link 없이 tmp/plan-status 를 만들지 않는다');
  assert.equal(spawnSync(process.execPath, [cli, 'touch'], { cwd: nowhere, encoding: 'utf8' }).status, 0);
}

// TUI: Story → Task → Step 표, 단계 진행 막대, 단계 흐름, 상세 화면, 키 입력, 전각 폭
{
  const tui = await import('./lib/plan-status-tui.mjs');
  const store = path.join(temporary, 'tui-store');
  const mk = (key, plan) => { const d = path.join(store, key); ps.initPlan(d, plan, at(0)); return d; };
  const a = mk('repo/wt-a', { intent: '의도 A', story: '인증 개편', task: { issue_url: 'https://example.com/o/r/issues/7' }, steps: [
    { id: 's1', title: '한글 제목이 긴 분석 단계', agent: 'backend', detail: '첫 줄 내용\n- 둘째 줄', verify: '테스트 통과' },
    { id: 's2', title: '구현', agent: 'backend', depends_on: ['s1'] }, { id: 's3', title: '문서', agent: 'docs', depends_on: ['s1'] }] });
  const b = mk('repo/wt-b', { intent: '의도 B', steps: [{ id: 'x1', title: '끝난 작업', agent: 'main' }] });
  ps.transition(a, { stepId: 's1', to: 'IN_PROGRESS', now: at(0) });
  ps.noteStep(a, { stepId: 's1', note: '자료 조사 중', now: at(1) });
  ps.transition(a, { stepId: 's1', to: 'BLOCKED', type: 'decision', reason: '인증 방식 결정 필요', now: at(1) });
  ps.transition(b, { stepId: 'x1', to: 'IN_PROGRESS', now: at(0) });
  ps.transition(b, { stepId: 'x1', to: 'DONE', now: at(1) });
  // 메모는 상태를 바꾸지 않는다
  assert.equal(ps.mergedSteps(a).s1.state, 'BLOCKED');
  raises(() => ps.noteStep(a, { stepId: 's1', note: ' ' }), /메모/);
  raises(() => ps.noteStep(a, { stepId: 'nope', note: 'x' }), /없는 Step/);
  const tasks = ps.listTasks(store, { now: at(2) });
  assert.equal(tasks.find((x) => x.key === 'repo/wt-a').story, '인증 개편');
  const state = tui.initState({ mode: 'table' });
  const opts = { width: 150, height: 30, color: false, now: at(2) };
  let lines = tui.render(tasks, state, opts);
  assert.equal(lines.length, 30);
  for (const l of lines) assert.ok(tui.cellWidth(l) <= 150, '한 줄이 화면 폭을 넘는다: ' + l);
  let text = lines.join('\n');
  assert.match(text, /Story 1 · Task 2 · 주의 1/);
  assert.match(text, /▾ 인증 개편 +■+ ·+ ·+ +0\/3 +wt-a › s1/, 'Story 행: 단계 막대와 현재 단계');
  assert.match(text, /▾ wt-a {2}#7 +■+ ·+ ·+ +0\/3 +s1 한글 제목이 긴 분석 단계 /, 'Task 행: 칸 하나가 Step 하나');
  assert.match(text, /■ s1 {2}한글 제목이 긴 분석 단계 +막힘 .*backend .*판단: 인증 방식 결정 필요/);
  assert.match(text, /· s2 {2}구현 +대기 .*선행: s1/);
  assert.match(text, /▸ \(Story 없음\) +█+ +1\/1 +완료/, '끝난 Story 는 접혀서 시작한다');
  assert.doesNotMatch(text, /x1 끝난 작업/);
  // Task 행을 고르면 하단에 단계 흐름(선행 관계 층)이 나온다
  let rows = tui.buildRows(tasks, state);
  state.cursor = rows.findIndex((r) => r.kind === 'task' && r.task.key === 'repo/wt-a');
  text = tui.render(tasks, state, opts).join('\n');
  assert.match(text, /wt-a {2}#7 단계 흐름 {3}의도: 의도 A/);
  assert.match(text, /■ s1 → \[· s2 · · s3\]/);
  assert.deepEqual(tui.flowLayers(tasks[0].steps).map((l) => l.map((s) => s.id)), [['s1'], ['s2', 's3']]);
  // 막대가 폭을 넘으면 앞쪽 완료 구간을 줄인다
  const many = Array.from({ length: 30 }, (_, i) => ({ state: i < 20 ? 'DONE' : i === 20 ? 'IN_PROGRESS' : 'PENDING' }));
  // 여유가 있으면 Step 마다 넓게(최대 4칸), 색을 쓰면 상태를 색으로 구분하는 막대로 그린다
  assert.deepEqual(tui.segments([{ state: 'DONE' }, { state: 'PENDING' }], 20), [['███ ', 'green'], ['··· ', 'dim']]);
  assert.deepEqual(tui.segments([{ state: 'IN_PROGRESS' }], 3, { color: true }), [['██ ', 'yellow']]);
  const seg = tui.segments(many, 15);
  assert.equal(seg[0][0], '█×20');
  assert.ok(seg.reduce((n, [x]) => n + x.length, 0) <= 15);
  // Step 행에서 Enter → 상세 화면(내용·완료 기준·막힌 사유·기록), Esc → 목록
  state.cursor = rows.findIndex((r) => r.id === 's:repo/wt-a:s1');
  tui.handleKey(state, 'enter', rows);
  lines = tui.render(tasks, state, opts);
  for (const l of lines) assert.ok(tui.cellWidth(l) <= 150);
  for (const l of tui.render(tasks, state, { ...opts, width: 60 })) assert.equal(tui.cellWidth(l), 60, '좁은 화면에서도 폭을 지킨다');
  text = lines.map((l) => l.trimEnd()).join('\n');
  assert.match(text, /Plan 현황 › 인증 개편 › wt-a {2}#7 › s1/);
  assert.match(text, /상태 {2}막힘\(decision\) {4}담당 {2}backend/);
  assert.match(text, / 내용\n {3}첫 줄 내용\n {3}- 둘째 줄/);
  assert.match(text, / 완료 기준\n {3}테스트 통과/);
  assert.match(text, / 막힌 사유\n {3}\d\d:\d\d {2}인증 방식 결정 필요/);
  assert.match(text, /\d\d:\d\d {2}시작 {2}backend\n {3}\d\d:\d\d {2}메모: 자료 조사 중 {2}backend\n {3}\d\d:\d\d {2}막힘\(decision\): 인증 방식 결정 필요/);
  tui.handleKey(state, 'down', rows);
  assert.equal(tui.render(tasks, state, { ...opts, height: 40 }).length, 40);
  assert.equal(state.scroll, 0, '내용이 화면보다 짧으면 스크롤하지 않는다');
  tui.handleKey(state, 'esc', rows);
  assert.equal(state.view, null);
  assert.match(tui.render(tasks, state, opts).join('\n'), /단계 진행/);
  // 내용이 없는 Step 의 상세
  rows = tui.buildRows(tasks, state);
  state.cursor = rows.findIndex((r) => r.id === 's:repo/wt-a:s2');
  tui.handleKey(state, 'right', rows);
  assert.match(tui.render(tasks, state, opts).join('\n'), /Plan 에 적힌 내용이 없습니다/);
  tui.handleKey(state, 'left', rows);
  // 끝난 Story 펼치기
  rows = tui.buildRows(tasks, state);
  tui.handleKey(state, 'G', rows);
  tui.handleKey(state, 'space', rows);
  rows = tui.buildRows(tasks, state);
  tui.handleKey(state, 'down', rows);
  tui.handleKey(state, 'space', rows);
  assert.match(tui.render(tasks, state, opts).join('\n'), /✔ x1 {2}끝난 작업/);
  // ← 는 접기 또는 부모로 이동
  rows = tui.buildRows(tasks, state);
  state.cursor = rows.findIndex((r) => r.id === 's:repo/wt-a:s1');
  tui.handleKey(state, 'left', rows);
  assert.equal(rows[state.cursor].kind, 'task');
  // 주의 항목만 보기
  tui.handleKey(state, 'a', rows);
  const filtered = tui.render(tasks, state, opts).join('\n');
  assert.match(filtered, /주의 항목만/);
  assert.doesNotMatch(filtered, /wt-b|s2 {2}구현/);
  assert.equal(tui.handleKey(state, 'q', rows).quit, true);
  assert.deepEqual(tui.parseKeys('\x1b[A\x1b[Bj q\x1b'), ['up', 'down', 'j', 'space', 'q', 'esc']);
  assert.equal(tui.fit('a\x1b[2Jb', 6), 'a [2Jb');
  // 색상 코드는 color 옵션일 때만 들어간다
  assert.match(tui.render(tasks, tui.initState({ mode: 'table' }), { ...opts, color: true }).join('\n'), /\x1b\[31m/);
  assert.doesNotMatch(tui.render(tasks, tui.initState({ mode: 'table' }), opts).join('\n'), /\x1b/);
  // 선택 행은 반전 대신 배경색으로 강조한다(반전하면 █ 막대가 배경색으로 칠해진다)
  const colored = tui.render(tasks, tui.initState({ mode: 'table' }), { ...opts, color: true }).join('\n');
  assert.match(colored, /\x1b\[48;5;238m/);
  assert.doesNotMatch(colored, /\x1b\[7m/);
  // detail·verify 변경은 문구 변경이라 승인이 필요하다. story 는 자유롭게 바꾼다
  const rv = fresh();
  ps.initPlan(rv, { intent: 'i', story: 'A', steps: [{ id: 'k', title: 'K', detail: '처음' }] }, at(0));
  assert.equal(ps.revisePlan(rv, { intent: 'i', story: 'B', steps: [{ id: 'k', title: 'K', detail: '처음' }] }, { reason: '묶음 변경', now: at(1) }).plan.approval, 'approved');
  assert.equal(ps.currentPlan(rv).story, 'B');
  assert.equal(ps.revisePlan(rv, { intent: 'i', steps: [{ id: 'k', title: 'K', detail: '바뀜' }] }, { reason: '내용 변경', now: at(2) }).plan.approval, 'proposed');
  raises(() => ps.initPlan(fresh(), { intent: 'i', story: 3, steps: [{ id: 'k', title: 'K', detail: 1 }] }), /story 는 문자열[\s\S]*detail 는 문자열/);
  // 메모는 끝난 Step 의 경과와 담당을 바꾸지 않는다. --agent 는 작성자(by)로만 남는다
  const nd = fresh();
  ps.initPlan(nd, { intent: 'i', steps: [{ id: 'k', title: 'K', agent: 'main' }, { id: 'm', title: 'M' }] }, at(0));
  ps.transition(nd, { stepId: 'k', to: 'IN_PROGRESS', now: at(0) });
  ps.transition(nd, { stepId: 'k', to: 'DONE', now: at(5) });
  ps.transition(nd, { stepId: 'm', to: 'IN_PROGRESS', now: at(5) });
  ps.noteStep(nd, { stepId: 'k', note: '나중 메모', now: at(120) });
  ps.noteStep(nd, { stepId: 'm', note: '다른 에이전트 메모', agent: 'qa', now: at(121) });
  const ndInfo = ps.analyze(nd, { now: at(122) });
  assert.equal(ndInfo.steps.find((x) => x.id === 'k').took_minutes, 5);
  assert.equal(ndInfo.steps.find((x) => x.id === 'm').agent, 'main');
  assert.equal(ps.readStatuses(nd).flatMap((x) => x.events).find((e) => e.note === '다른 에이전트 메모').by, 'qa');
  assert.ok(!existsSync(path.join(nd, 'status', 'qa.json')));
  // 좁은 화면에서도 막대 열은 16칸 이상이고, 100열이면 Step 3개 Task 의 막대가 Step 마다 2칸 이상이다
  for (const w of [80, 90, 100, 101, 102, 120]) {
    const row = tui.render(tasks, tui.initState({ mode: 'table' }), { ...opts, width: w }).find((l) => l.includes('wt-a  #7'));
    assert.ok(/■■ ·+ ·+/.test(row), w + '열 막대: ' + row);
    assert.equal(tui.cellWidth(row), w);
  }
  // 80열에서도 주의 / 사유 열이 남는다
  assert.match(tui.render(tasks, tui.initState({ mode: 'table' }), { ...opts, width: 80 }).join('\n'), /판단: /);
  // 간트(기본 화면): 시간축 막대, Story·Task 는 묶음 첫 줄에만, 지금 표시, 눈금 변경, 표 전환
  {
    const g = tui.initState();
    assert.equal(g.mode, 'gantt');
    const gl = tui.render(tasks, g, { ...opts, width: 130 });
    assert.equal(gl.length, 30);
    for (const l of gl) assert.equal(tui.cellWidth(l), 130, '간트 줄 폭: ' + l);
    const gt = gl.join('\n');
    assert.match(gt, /^WBS {3}Story 1 · Task 2 · 주의 1 {4}눈금 \d+(분|시간|일)\/칸/);
    assert.match(gt, /▼/);
    assert.match(gt, /인증 개편 +wt-a {2}#7 +s1 한글 제목이 긴 분 +backend +│[ │]*▓+■+/, 'Story·Task·Step·담당 + 진행(▓)→막힘(■) 막대');
    assert.match(gt, /\n {2,}s2 구현 +backend +│[ │]*│/, '시작 전 Step 은 막대가 없고 Story·Task 칸은 비운다');
    assert.match(gt, / █ 완료 {2}▓ 진행 중 {2}■ 막힘 {2}│ 지금/);
    assert.doesNotMatch(gt, /예상|예정|·{3}/, '예상 시간은 그리지 않는다');
    const before = g.scale ?? g.autoScale;
    let gr = tui.buildRows(tasks, g);
    tui.handleKey(g, '-', gr);
    assert.equal(g.scale, Math.min(tui.SCALES.length - 1, before + 1));
    tui.handleKey(g, 'right', gr);
    assert.equal(g.shift, 8);
    tui.handleKey(g, '0', gr);
    assert.equal(g.scale, null);
    assert.equal(g.shift, 0);
    // 커서: 색이 없으면 › 로 표시, Enter 로 상세
    assert.match(tui.render(tasks, g, { ...opts, width: 130 }).join('\n'), /\n›/);
    gr = tui.buildRows(tasks, g);
    tui.handleKey(g, 'enter', gr);
    assert.match(tui.render(tasks, g, opts).join('\n'), /Esc 목록으로/);
    tui.handleKey(g, 'esc', gr);
    tui.handleKey(g, 't', gr);
    assert.equal(g.mode, 'table');
    assert.match(tui.render(tasks, g, opts).join('\n'), /단계 진행/);
    // 일정 계산: 기록된 시각만 그린다. 시작 전 Step 은 막대가 없다
    const now = at(10).getTime();
    const plan = tui.schedule([
      { id: 'a', state: 'DONE', started_at: at(0).toISOString(), finished_at: at(5).toISOString(), depends_on: [] },
      { id: 'b', state: 'IN_PROGRESS', started_at: at(5).toISOString(), depends_on: ['a'] },
      { id: 'c', state: 'PENDING', depends_on: ['b'] },
    ], now);
    assert.deepEqual(plan.get('a').segs, [[at(0).getTime(), at(5).getTime(), 'done']]);
    assert.deepEqual(plan.get('b').segs, [[at(5).getTime(), now, 'run']]);
    assert.deepEqual(plan.get('c').segs, []);
    // 막힘·실패는 막힌(실패한) 시각부터 지금까지 막힘 색. 시작 전에 막힌 Step 도 예정이 아니라 막힘으로 그린다
    const stopPlan = tui.schedule([
      { id: 'p', state: 'BLOCKED', started_at: null, blocker: { since: at(4).toISOString() }, depends_on: [] },
      { id: 'f', state: 'FAILED', started_at: at(0).toISOString(), failed_at: at(3).toISOString(), depends_on: [] },
    ], at(10).getTime());
    assert.deepEqual(stopPlan.get('p').segs, [[at(4).getTime(), at(10).getTime(), 'stop']]);
    assert.deepEqual(stopPlan.get('f').segs, [[at(0).getTime(), at(3).getTime(), 'run'], [at(3).getTime(), at(10).getTime(), 'stop']]);
    // 색이 없어도 표 화면의 선택 행은 › 로 보인다
    const tbl = tui.initState({ mode: 'table' });
    assert.match(tui.render(tasks, tbl, opts).join('\n'), /\n›/);
  }

  // Story 플랜·Task 플랜 화면
  {
    const store2 = path.join(temporary, 'tui-plan-store');
    const mk2 = (key, plan) => { const dir = path.join(store2, key); ps.initPlan(dir, plan, at(0)); return dir; };
    const p1 = mk2('repo/wt-p1', { intent: '로그인 흐름을 다시 쓴다\n세션 만료도 처리', story: '인증 개편', task: { title: '로그인 재작성', issue_url: 'https://example.com/o/r/issues/11' }, steps: [
      { id: 'a1', title: '분석', agent: 'backend', detail: '현재 흐름 조사\n- 쿠키 확인', verify: '조사 문서 작성' },
      { id: 'a2', title: '구현', agent: 'backend', depends_on: ['a1'], detail: '새 흐름 구현' },
      { id: 'a3', title: '문서', agent: 'docs', depends_on: ['a1', 'a2'] }] });
    mk2('repo/wt-p2', { intent: '세션 저장소 교체', story: '인증 개편', task: { title: '세션 저장소', issue_url: 'https://example.com/o/r/issues/12' }, steps: [{ id: 'b1', title: '교체', agent: 'main' }] });
    ps.transition(p1, { stepId: 'a1', to: 'IN_PROGRESS', now: at(0) });
    ps.transition(p1, { stepId: 'a1', to: 'BLOCKED', type: 'decision', reason: '방식 결정 필요', now: at(1) });
    const pt = ps.listTasks(store2, { now: at(2) });
    const po = { width: 100, height: 30, color: false, now: at(2) };
    const R = (s, o = po) => tui.render(pt, s, o);
    const txt = (s, o = po) => R(s, o).map((l) => l.trimEnd()).join('\n');
    const press = (s, ...keys) => { for (const k of keys) tui.handleKey(s, k, tui.buildRows(pt, s), pt); };
    // 표: Story 행 Enter → Story 플랜
    const s = tui.initState({ mode: 'table' });
    assert.equal(tui.buildRows(pt, s)[0].kind, 'story');
    press(s, 'enter');
    let t = txt(s);
    assert.match(t, /^Plan 현황 › 인증 개편 /);
    assert.match(t, / 인증 개편\n/);
    assert.match(t, /wt-p1 {2}#11 .*진행 0\/3/);
    assert.match(t, /주의 1/);
    assert.match(t, /의도: 로그인 흐름을 다시 쓴다\n *세션 만료도 처리/, 'intent 줄바꿈');
    assert.match(t, /wt-p2 {2}#12 .*진행 0\/1/);
    for (const l of R(s)) assert.equal(tui.cellWidth(l), 100);
    assert.match(t, /Enter Task 플랜/);
    // ↓ 로 두 번째 Task 선택(선택 행은 ›), Enter → Task 플랜(Story 플랜에서 왔다)
    press(s, 'down');
    assert.match(txt(s), /\n›[^\n]*wt-p2/);
    press(s, 'up', 'enter');
    t = txt(s);
    assert.match(t, /^Plan 현황 › 인증 개편 › wt-p1 {2}#11 /);
    assert.match(t, /로그인 재작성/, '제목');
    assert.match(t, /https:\/\/example\.com\/o\/r\/issues\/11/, 'Issue URL');
    assert.match(t, / 의도\n {3}로그인 흐름을 다시 쓴다\n {3}세션 만료도 처리/);
    assert.match(t, /개정 {2}r1 .*대기 개정 {2}없음/);
    assert.match(t, /■ a1 {2}분석 .*backend/);
    assert.match(t, /\n {6}내용 {2}현재 흐름 조사\n {12}- 쿠키 확인\n {6}완료 기준 {2}조사 문서 작성\n/);
    assert.match(t, /· a2 {2}구현 .*backend.*\n {6}내용 {2}새 흐름 구현\n {6}선행 {2}a1\n/);
    assert.match(t, /· a3 {2}문서 .*docs.*\n {6}선행 {2}a1, a2/);
    for (const l of R(s)) assert.equal(tui.cellWidth(l), 100);
    assert.match(t, /Esc\/← Story 플랜/);
    // Step 선택 → Enter → Step 상세 → Esc → Task 플랜 (선택 유지)
    press(s, 'down', 'enter');
    t = txt(s);
    assert.match(t, /^Plan 현황 › 인증 개편 › wt-p1 {2}#11 › a2/);
    assert.match(t, /Esc Task 플랜으로/);
    press(s, 'esc');
    assert.equal(s.view, null);
    t = txt(s);
    assert.match(t, /^Plan 현황 › 인증 개편 › wt-p1/);
    assert.match(t, /\n›[^\n]*a2 {2}구현/);
    // Esc → Story 플랜 → Esc → 표
    press(s, 'esc');
    assert.match(txt(s), /Enter Task 플랜/);
    press(s, 'left');
    assert.equal(s.pages.length, 0);
    assert.match(txt(s), /단계 진행/);
    // 표: Task 행 Enter → 바로 Task 플랜, Esc → 표. Space 는 펼침 토글, →/← 는 펼치기·접기
    const s2 = tui.initState({ mode: 'table' });
    let rows2 = tui.buildRows(pt, s2);
    s2.cursor = rows2.findIndex((r) => r.kind === 'task' && r.task.key === 'repo/wt-p2');
    press(s2, 'enter');
    assert.match(txt(s2), /^Plan 현황 › 인증 개편 › wt-p2/);
    press(s2, 'esc');
    assert.equal(s2.pages.length, 0);
    const openCount = () => tui.buildRows(pt, s2).length;
    const full = openCount();
    press(s2, 'space'); assert.ok(openCount() < full, 'Space 접기');
    press(s2, 'space'); assert.equal(openCount(), full, 'Space 펼치기');
    press(s2, 'left'); assert.ok(openCount() < full, '← 접기');
    press(s2, 'right'); assert.equal(openCount(), full, '→ 펼치기');
    // 표: Step 행 Enter 는 Step 상세
    rows2 = tui.buildRows(pt, s2);
    s2.cursor = rows2.findIndex((r) => r.kind === 'step' && r.step.id === 'a1');
    press(s2, 'enter');
    assert.deepEqual(s2.view, { key: 'repo/wt-p1', step: 'a1' });
    assert.equal(s2.pages.length, 0);
    press(s2, 'esc');
    // 간트: p → Task 플랜, s → Story 플랜, Esc → 간트, Enter → Step 상세
    const g2 = tui.initState();
    let gr2 = tui.buildRows(pt, g2);
    g2.cursor = gr2.findIndex((r) => r.step.id === 'a2');
    press(g2, 'p');
    assert.match(txt(g2), /^Plan 현황 › 인증 개편 › wt-p1/);
    press(g2, 'esc');
    assert.equal(g2.mode, 'gantt'); assert.equal(g2.cursor, gr2.findIndex((r) => r.step.id === 'a2'));
    press(g2, 's');
    assert.match(txt(g2), /^Plan 현황 › 인증 개편 /);
    assert.match(txt(g2), /wt-p2/);
    press(g2, 'esc');
    press(g2, 'enter');
    assert.deepEqual(g2.view, { key: 'repo/wt-p1', step: 'a2' });
    press(g2, 'esc');
    assert.match(txt(g2, { ...po, width: 130 }), /p Task 플랜 {2}s Story 플랜/);
    // 간트에서 Story 없는 Task 는 s 무시, p 는 동작
    const store3 = path.join(temporary, 'tui-plan-store3');
    ps.initPlan(path.join(store3, 'repo/wt-n'), { intent: '무소속', steps: [{ id: 'n1', title: '단계', agent: 'main' }] }, at(0));
    const nt = ps.listTasks(store3, { now: at(2) });
    const g3 = tui.initState();
    tui.handleKey(g3, 's', tui.buildRows(nt, g3), nt);
    assert.equal(g3.pages.length, 0, 'Story 없음이면 s 무시');
    tui.handleKey(g3, 'p', tui.buildRows(nt, g3), nt);
    assert.match(tui.render(nt, g3, po).join('\n'), /Plan 현황 › \(Story 없음\) › wt-n/);
    // 긴 Task 플랜: PgDn 으로 스크롤하고 줄이 화면 높이를 지킨다
    const small = { ...po, height: 12 };
    const s4 = tui.initState({ mode: 'table' });
    s4.cursor = tui.buildRows(pt, s4).findIndex((r) => r.kind === 'task' && r.task.key === 'repo/wt-p1');
    press(s4, 'enter');
    assert.equal(R(s4, small).length, 12);
    const first = txt(s4, small);
    press(s4, 'pgdn');
    assert.ok(s4.pages[0].scroll > 0 || txt(s4, small) !== first, 'PgDn 스크롤');
    assert.equal(R(s4, small).length, 12);
    press(s4, 'pgup', 'pgup');
    assert.equal(R(s4, small).length, 12);
    assert.match(txt(s4, small), /Plan 현황 › 인증 개편 › wt-p1/);
    // 색: TTY 일 때만 SGR
    assert.match(R(s4, { ...po, color: true }).join('\n'), /\x1b\[/);
    assert.doesNotMatch(R(s4, po).join('\n'), /\x1b/);
    assert.deepEqual(tui.parseKeys('\x1b[5~\x1b[6~'), ['pgup', 'pgdn']);
  }
  // CLI step note
  const noteRun = spawnSync(process.execPath, [cli, '--dir', a, 'step', 'note', 's2', '--note', '착수 전 메모'], { encoding: 'utf8' });
  assert.equal(noteRun.status, 0, noteRun.stderr);
  assert.equal(ps.mergedSteps(a).s2.note, '착수 전 메모');
  assert.equal(ps.mergedSteps(a).s2.state, 'PENDING');
  // CLI --once: 파이프로 한 화면 출력
  const once = spawnSync(process.execPath, [cli, 'tui', '--once'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store, NO_COLOR: '1' } });
  assert.equal(once.status, 0, once.stderr);
  assert.match(once.stdout, /인증 개편/);
  // 인자 없이 실행하면 TUI(파이프에서는 간트 한 화면), help 는 도움말
  const bare = spawnSync(process.execPath, [cli], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store, NO_COLOR: '1' } });
  // 파이프로 내보내면 NO_COLOR 가 없어도 색 코드를 넣지 않는다
  const piped = spawnSync(process.execPath, [cli, 'tui', '--once'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store, NO_COLOR: '' } });
  assert.equal(piped.status, 0);
  assert.doesNotMatch(piped.stdout, /\x1b\[/, '파이프 출력에 SGR 없음');
  assert.equal(bare.status, 0, bare.stderr);
  assert.match(bare.stdout, /^WBS /);
  assert.match(spawnSync(process.execPath, [cli, 'help'], { encoding: 'utf8' }).stdout, /보기 \(사람용\)[\s\S]*기록 \(에이전트용/);
  // 빈 저장소
  const empty = spawnSync(process.execPath, [cli, 'tui', '--once'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: path.join(temporary, 'nowhere') } });
  assert.match(empty.stdout, /등록된 Plan 이 없습니다/);
}

// 스키마 파일과 구현이 만드는 파일의 키가 일치하는지 확인
{
  const load = (n) => JSON.parse(readFileSync(path.join(root, 'schemas', n), 'utf8'));
  const check = (value, schema, where, defs) => {
    if (schema.$ref) return check(value, defs[schema.$ref.split('/').pop()], where, defs);
    if (schema.enum) return assert.ok(schema.enum.includes(value), where + ' 값 ' + value + ' 가 enum 에 없다');
    if (schema.const !== undefined) return assert.equal(value, schema.const, where);
    if (schema.type === 'object' || schema.properties) {
      if (typeof value !== 'object' || value === null) return;
      for (const key of schema.required || []) assert.ok(key in value, where + '.' + key + ' 필수 키가 없다');
      for (const [key, v] of Object.entries(value)) {
        const sub = schema.properties?.[key] ?? (typeof schema.additionalProperties === 'object' ? schema.additionalProperties : null);
        if (!sub) { assert.notEqual(schema.additionalProperties, false, where + '.' + key + ' 는 스키마에 없는 키다'); continue; }
        check(v, sub, where + '.' + key, defs);
      }
    } else if (schema.type === 'array') for (const [i, item] of value.entries()) if (schema.items) check(item, schema.items, where + '[' + i + ']', defs);
  };
  const dir = fresh();
  ps.initPlan(dir, { ...base, story: '묶음', steps: [...base.steps.slice(0, 2).map((s, i) => ({ ...s, verify: '확인', detail: '내용', ...(i ? {} : { replaces: [] }) }))] }, at(0));
  ps.noteStep(dir, { stepId: 's2', note: '메모만', now: at(0) });
  ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS', now: at(0) });
  ps.transition(dir, { stepId: 's1', to: 'BLOCKED', type: 'external', reason: '권한', note: '메모', now: at(1) });
  const revised = copy(base); revised.steps = revised.steps.slice(0, 2); revised.steps.push({ id: 's9', title: '추가', depends_on: ['s2'] });
  ps.revisePlan(dir, revised, { reason: '추가', now: at(2) });
  ps.approveRevision(dir, 2, at(3));
  const planSchema = load('plan.schema.json'); const statusSchema = load('plan-status.schema.json');
  for (const p of ps.loadPlans(dir)) check(p, planSchema, 'plan.r' + p.revision, planSchema.$defs);
  for (const s of ps.readStatuses(dir)) check(s, statusSchema, 'status', statusSchema.$defs);
}

// 정리: 끝난 Task 중 오래된 것만, --yes 일 때만 지운다
{
  const store = path.join(temporary, 'prune-store');
  const done = path.join(store, 'r/old-done'); const active = path.join(store, 'r/active'); const fresh2 = path.join(store, 'r/new-done');
  const one = { intent: 'x', steps: [{ id: 'a', title: 'A' }] };
  for (const d of [done, active, fresh2]) ps.initPlan(d, one, at(0));
  ps.transition(done, { stepId: 'a', to: 'IN_PROGRESS', now: at(0) }); ps.transition(done, { stepId: 'a', to: 'DONE', now: at(1) });
  ps.transition(active, { stepId: 'a', to: 'IN_PROGRESS', now: at(0) });
  const later = new Date(at(0).getTime() + 40 * 86400000);
  ps.transition(fresh2, { stepId: 'a', to: 'IN_PROGRESS', now: later }); ps.transition(fresh2, { stepId: 'a', to: 'DONE', now: later });
  const dry = await ps.prune(store, { days: 30, now: later });
  assert.deepEqual(dry.map((p) => p.key), ['r/old-done']);
  assert.ok(existsSync(done), '--yes 없이는 지우지 않는다');
  raises(() => ps.prune(store, { days: -1 }), /--days/);
  await ps.prune(store, { days: 30, apply: true, now: later });
  assert.equal(existsSync(done), false);
  assert.ok(existsSync(active) && existsSync(fresh2), '진행 중이거나 최근에 끝난 Task 는 남긴다');
  const out = spawnSync(process.execPath, [cli, 'prune', '--days', '0'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /대상: 종료 {2}r\/new-done/);
  assert.match(out.stdout, /--yes/);
  assert.ok(existsSync(fresh2));
  // 읽을 수 없는 저장소 디렉터리가 있으면 prune 은 일부만 정리하지 않고 오류로 멈춘다(목록은 그 저장소만 건너뜀)
  if (process.getuid?.() !== 0) {
    const locked = path.join(store, 'r');
    chmodSync(locked, 0o000);
    try {
      await assert.rejects(() => ps.prune(store, { days: 0, apply: true, now: later }), /읽을 수 없는 저장소/);
      const skipped = [];
      assert.deepEqual(ps.listTasks(store, { onSkip: (p) => skipped.push(p) }), []);
      assert.deepEqual(skipped.length, 1);
      const cliOut = spawnSync(process.execPath, [cli, 'prune', '--days', '0', '--yes'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
      assert.equal(cliOut.status, 1); assert.match(cliOut.stderr, /읽을 수 없는 저장소/);
    } finally { chmodSync(locked, 0o755); }
    assert.ok(existsSync(fresh2), '읽지 못한 저장소의 기록은 지우지 않는다');
  }
}

// 기록 삭제(remove): 종료·중단은 지우고 진행 중은 --force 가 있어야 지운다. key 는 list 의 key 와 정확히 일치해야 한다
{
  const store = path.join(temporary, 'remove-store');
  const one = { intent: 'x', story: '묶음', steps: [{ id: 'a', title: 'A' }] };
  const done = path.join(store, 'r/done'); const active = path.join(store, 'r/active'); const stopped = path.join(store, 'r/stopped'); const other = path.join(store, 'r2/solo');
  for (const p of [done, active, stopped, other]) ps.initPlan(p, one, at(0));
  ps.transition(done, { stepId: 'a', to: 'IN_PROGRESS', now: at(0) }); ps.transition(done, { stepId: 'a', to: 'DONE', now: at(1) });
  ps.transition(active, { stepId: 'a', to: 'IN_PROGRESS', now: at(0) });
  writeFileSync(path.join(stopped, 'meta.json'), JSON.stringify({ schema_version: 1, worktree_path: path.join(temporary, 'no-such-worktree') }));
  const lifecycleOf = (key) => ps.listTasks(store).find((t) => t.key === key)?.lifecycle;
  assert.equal(lifecycleOf('r/stopped'), '중단');
  const env = { ...process.env, PLAN_STATUS_STORE: store };
  const run = (...args) => spawnSync(process.execPath, [cli, 'remove', ...args], { encoding: 'utf8', env });
  assert.match(spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' }).stdout, /remove \[--force\] .*<key>\.\.\./);
  // 라이브러리: 진행 중은 거부, 경로 탈출·형식 오류는 not_found, 바깥 디렉터리는 건드리지 않는다
  const outside = path.join(temporary, 'remove-outside'); mkdirSync(outside);
  const bad = ['../remove-outside', '/etc', 'r', 'r/done/x', 'r//done', '.hidden/x', 'r/.lock', 'r/nope', ''];
  const refusedAll = ps.removeTasks(store, bad);
  assert.deepEqual(refusedAll.removed, []);
  assert.deepEqual(refusedAll.refused.map((x) => x.reason), bad.map(() => 'not_found'));
  assert.ok(existsSync(outside) && existsSync(done));
  const first = ps.removeTasks(store, ['r/done', 'r/active', 'r/stopped']);
  assert.deepEqual(first.removed, [{ key: 'r/done', lifecycle: '종료' }, { key: 'r/stopped', lifecycle: '중단' }]);
  assert.deepEqual(first.refused, [{ key: 'r/active', reason: 'in_progress' }]);
  assert.equal(existsSync(done) || existsSync(stopped), false);
  assert.ok(existsSync(active));
  // CLI: 텍스트·종료 코드·--json
  let out = run('r/active', 'r/ghost');
  assert.equal(out.status, 1);
  assert.match(out.stdout, /건너뜀: r\/active {2}\(진행 중, --force 필요\)/);
  assert.match(out.stdout, /건너뜀: r\/ghost {2}\(기록 없음\)/);
  out = run('--json', '--force', 'r/active');
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { removed: [{ key: 'r/active', lifecycle: '진행' }], refused: [] });
  assert.equal(existsSync(active), false);
  assert.equal(existsSync(path.join(store, 'r')), false, '비게 된 저장소 디렉터리는 함께 지운다');
  out = run('--json', 'r2/solo', '../x');
  assert.equal(out.status, 1);
  assert.deepEqual(JSON.parse(out.stdout), { removed: [], refused: [{ key: 'r2/solo', reason: 'in_progress' }, { key: '../x', reason: 'not_found' }] });
  // --store 로 중앙 저장소 지정(HerdRabbit 호출 형태)
  out = spawnSync(process.execPath, [cli, 'remove', '--force', '--json', '--store', store, 'r2/solo'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: '' } });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { removed: [{ key: 'r2/solo', lifecycle: '진행' }], refused: [] });
  assert.equal(existsSync(path.join(store, 'r2')), false);
  // 삭제 중 예외(부모 디렉터리 쓰기 금지)는 그 key 만 error 로 거부하고, 앞서 지운 결과는 남는다
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    for (const k of ['e1/a', 'e2/b', 'e3/c']) ps.initPlan(path.join(store, k), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
    chmodSync(path.join(store, 'e2'), 0o555);
    try {
      const res = ps.removeTasks(store, ['e1/a', 'e2/b', 'e3/c'], { force: true });
      assert.deepEqual(res.removed.map((x) => x.key), ['e1/a', 'e3/c']);
      assert.deepEqual(res.refused, [{ key: 'e2/b', reason: 'error' }]);
      assert.ok(ps.listTasks(store).some((x) => x.key === 'e2/b'), 'rename 이 실패하면 기록이 그대로 남는다');
    } finally { chmodSync(path.join(store, 'e2'), 0o755); }
    assert.deepEqual(ps.removeTasks(store, ['e2/b'], { force: true }).removed.map((x) => x.key), ['e2/b'], '같은 key 로 다시 시도할 수 있다');
    ps.initPlan(path.join(store, 'e4/d'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
    chmodSync(path.join(store, 'e4'), 0o555);
    try {
      const cliOut = spawnSync(process.execPath, [cli, 'remove', '--force', 'e4/d'], { encoding: 'utf8', env });
      assert.equal(cliOut.status, 1); assert.match(cliOut.stdout, /건너뜀: e4\/d {2}\(삭제 실패\)/);
    } finally { chmodSync(path.join(store, 'e4'), 0o755); }
    ps.removeTasks(store, ['e4/d'], { force: true });
  }
  out = run();
  assert.equal(out.status, 1); assert.match(out.stderr, /사용법: remove/);
  // 값 옵션에 값이 없으면 저장소를 열기 전에 사용법 오류
  ps.initPlan(path.join(store, 'p/keep'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  for (const args of [['remove', '--force', '--store'], ['remove', '--store', '--json', 'p/keep'], ['remove', '--store', '', 'p/keep'], ['list', '--store']]) {
    out = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env });
    assert.equal(out.status, 1, args.join(' ')); assert.match(out.stderr, /--store 에 값이 필요합니다/);
  }
  assert.ok(existsSync(path.join(store, 'p/keep')), '값 없는 --store 로 기본 저장소를 지우지 않는다');
  out = spawnSync(process.execPath, [cli, 'list', '--days'], { encoding: 'utf8', env }); assert.equal(out.status, 1); assert.match(out.stderr, /--days 에 값이 필요/);
  // -- 뒤는 모두 위치 인자(key 가 --로 시작해도 지울 수 있다)
  ps.initPlan(path.join(store, '--repo/task'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  out = run('--json', '--force', '--', '--repo/task');
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout), { removed: [{ key: '--repo/task', lifecycle: '진행' }], refused: [] });
  // 요청한 key 의 기록만 분석한다: 손상된 다른 기록이 있어도 정상 key 는 지워진다
  for (const k of ['q/good', 'q/bad']) ps.initPlan(path.join(store, k), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  writeFileSync(path.join(store, 'q/bad/meta.json'), '{깨진 JSON');
  const mixed = ps.removeTasks(store, ['q/bad', 'q/good'], { force: true });
  assert.ok(mixed.removed.some((x) => x.key === 'q/good'), '정상 key 는 지워진다');
  assert.equal(existsSync(path.join(store, 'q/good')), false);
  assert.deepEqual(mixed.refused, [{ key: 'q/bad', reason: 'error' }]);
  assert.ok(existsSync(path.join(store, 'q/bad')), '손상된 기록은 지우지 않고 남긴다');
  rmSync(path.join(store, 'q'), { recursive: true, force: true });
  // key 는 실제 디렉터리 엔트리 이름과 정확히 같아야 한다(철자·대소문자가 다르면 not_found, 기록은 남는다)
  ps.initPlan(path.join(store, 'cs/Mixed'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  const spelled = ps.removeTasks(store, ['CS/Mixed', 'cs/mixed', 'cs/MIXED', 'cs/Mixed/'], { force: true });
  assert.deepEqual(spelled.refused.map((x) => x.reason), ['not_found', 'not_found', 'not_found', 'not_found']);
  assert.ok(existsSync(path.join(store, 'cs/Mixed')));
  assert.deepEqual(ps.removeTasks(store, ['cs/Mixed'], { force: true }).removed.map((x) => x.key), ['cs/Mixed']);
  // 목록을 읽는 사이 저장소 디렉터리가 지워져도(ENOENT) 그 항목만 건너뛴다
  ps.initPlan(path.join(store, 'ghost/t'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  ps.initPlan(path.join(store, 'solid/t'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  {
    const fsDefault = (await import('node:fs')).default; const originalReaddir = fsDefault.readdirSync; const ghost = path.join(store, 'ghost');
    fsDefault.readdirSync = (p, ...rest) => { if (p === ghost) rmSync(ghost, { recursive: true, force: true }); return originalReaddir(p, ...rest); };
    try { assert.deepEqual(ps.listTasks(store).map((x) => x.key).filter((k) => k !== 'p/keep'), ['solid/t']); } finally { fsDefault.readdirSync = originalReaddir; }
  }
  rmSync(path.join(store, 'solid'), { recursive: true, force: true });
  // 탐색 권한 오류(ENOENT·ENOTDIR 이 아닌 오류)는 그 key 의 error 로 기록하고 다음 key 를 계속 지운다
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    for (const k of ['e5/x', 'e6/y']) ps.initPlan(path.join(store, k), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
    chmodSync(path.join(store, 'e5'), 0o000);
    try {
      const res = ps.removeTasks(store, ['e5/x', 'e6/y'], { force: true });
      assert.deepEqual(res.refused, [{ key: 'e5/x', reason: 'error' }]);
      assert.deepEqual(res.removed.map((x) => x.key), ['e6/y']);
      // 목록은 권한이 막힌 저장소 디렉터리만 건너뛰고 다른 기록을 낸다
      ps.initPlan(path.join(store, 'e8/ok'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
      assert.ok(ps.listTasks(store).some((x) => x.key === 'e8/ok'), '권한 막힌 저장소가 있어도 list 가 나머지를 낸다');
      // 저장소 디렉터리는 읽을 수 있지만 안의 기록을 탐색할 수 없는 경우(lstat EACCES): 목록은 건너뛰고 remove 는 그 key 의 error
      ps.initPlan(path.join(store, 'e7/z'), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
      chmodSync(path.join(store, 'e7'), 0o444);
      try {
        assert.ok(ps.listTasks(store).some((x) => x.key === 'e8/ok') && !ps.listTasks(store).some((x) => x.key === 'e7/z'));
        assert.deepEqual(ps.removeTasks(store, ['e7/z', 'e8/ok'], { force: true }), { removed: [{ key: 'e8/ok', lifecycle: '진행' }], refused: [{ key: 'e7/z', reason: 'error' }] });
      } finally { chmodSync(path.join(store, 'e7'), 0o755); }
      ps.removeTasks(store, ['e7/z'], { force: true });
    } finally { chmodSync(path.join(store, 'e5'), 0o755); }
    ps.removeTasks(store, ['e5/x'], { force: true });
  }
  // 확인받은 집합(forceKeys)만 진행 중이어도 지운다. 그 뒤 새로 진행이 된 Task 는 거부한다
  for (const k of ['f/old', 'f/new']) ps.initPlan(path.join(store, k), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
  const scoped = ps.removeTasks(store, ['f/old', 'f/new'], { forceKeys: ['f/old'] });
  assert.deepEqual(scoped.removed.map((x) => x.key), ['f/old']);
  assert.deepEqual(scoped.refused, [{ key: 'f/new', reason: 'in_progress' }]);
  ps.removeTasks(store, ['f/new'], { force: true });
  // 삭제는 숨김 이름으로 rename 한 뒤 지운다: rename 뒤 정리에 실패해도 기록은 이미 목록에서 빠졌으므로 removed 이고, 잔여물은 다음 삭제 때 정리한다
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    for (const k of ['g/stuck', 'g/other']) ps.initPlan(path.join(store, k), { intent: 'x', steps: [{ id: 'a', title: 'A' }] }, at(0));
    const locked = path.join(store, 'g/stuck/locked'); mkdirSync(locked); writeFileSync(path.join(locked, 'f'), 'x'); chmodSync(locked, 0o555);
    try {
      const res = ps.removeTasks(store, ['g/stuck'], { force: true });
      assert.deepEqual(res.removed.map((x) => x.key), ['g/stuck']); assert.deepEqual(res.refused, []);
      assert.equal(ps.listTasks(store).some((x) => x.key === 'g/stuck'), false);
      assert.ok(readdirSync(path.join(store, 'g')).some((n) => n.startsWith('.removing-')), '정리하지 못한 숨김 잔여물');
    } finally { for (const n of readdirSync(path.join(store, 'g'))) if (n.startsWith('.removing-')) chmodSync(path.join(store, 'g', n, 'locked'), 0o755); }
    ps.removeTasks(store, ['g/other'], { force: true });
    assert.equal(existsSync(path.join(store, 'g')), false, '다음 삭제가 잔여물을 정리하고 빈 저장소 디렉터리를 지운다');
  }
}

// TUI 기록 삭제: d → 확인 줄 → y 만 삭제, 그 외는 취소, 진행 중이 있으면 y 를 두 번
{
  const tui = await import('./lib/plan-status-tui.mjs');
  const store = path.join(temporary, 'remove-tui-store');
  const mkTask = (key, story, finish) => {
    const p = path.join(store, key);
    ps.initPlan(p, { intent: 'x', story, steps: [{ id: 'a', title: 'A' }] }, at(0));
    if (finish) { ps.transition(p, { stepId: 'a', to: 'IN_PROGRESS', now: at(0) }); ps.transition(p, { stepId: 'a', to: 'DONE', now: at(1) }); }
  };
  mkTask('r/fin', '묶음', true); mkTask('r/run', '묶음', false); mkTask('r/solo', '혼자', true);
  const tasks = ps.listTasks(store, { now: at(2) });
  const opts = { width: 150, height: 30, color: false, now: at(2) };
  const rowsOf = (s) => tui.buildRows(tasks, s);
  const press = (s, ...keys) => keys.map((k) => tui.handleKey(s, k, rowsOf(s), tasks));
  const select = (s, pick) => { s.cursor = rowsOf(s).findIndex(pick); assert.ok(s.cursor >= 0); };
  const last = (s) => tui.render(tasks, s, opts).at(-1).trim();
  // 표: Task 행
  let s = tui.initState({ mode: 'table' });
  select(s, (r) => r.kind === 'task' && r.task.key === 'r/fin');
  assert.deepEqual(press(s, 'd')[0], { quit: false });
  assert.equal(last(s), 'r/fin 기록을 지울까요? (y/N)');
  assert.deepEqual(press(s, 'n')[0], { quit: false }); assert.equal(s.confirm, null);
  press(s, 'd'); assert.equal(press(s, 'q')[0].quit, false, '확인 중 q 는 종료가 아니라 취소다'); assert.equal(s.confirm, null);
  press(s, 'd'); assert.deepEqual(press(s, 'y')[0], { quit: false, remove: { keys: ['r/fin'], forceKeys: [] } });
  assert.equal(tui.handleKey(tui.initState(), '\x03', [], []).quit, true);
  // 표: Story 행(진행 중 Task 포함 → 두 번 확인, 두 번째 y 에서 force)
  s = tui.initState({ mode: 'table' });
  select(s, (r) => r.kind === 'story' && r.story.name === '묶음');
  press(s, 'd');
  assert.equal(last(s), 'Story 묶음의 Task 2개 기록을 지울까요? (y/N)');
  let r = press(s, 'y')[0];
  assert.equal(r.remove, undefined);
  assert.equal(last(s), '진행 중인 Task 1개가 포함됩니다. 정말 지울까요? (y/N)');
  r = press(s, 'y')[0];
  assert.deepEqual(r.remove, { keys: ['r/fin', 'r/run'], forceKeys: ['r/run'] });
  // 대상은 마지막으로 그린 화면의 선택 행으로 정한다: 그린 뒤 순서가 바뀌어도 다른 행을 지우지 않고, 행이 사라졌으면 확인을 띄우지 않는다
  s = tui.initState({ mode: 'table' });
  select(s, (x) => x.kind === 'task' && x.task.key === 'r/fin'); tui.render(tasks, s, opts);
  tui.handleKey(s, 'd', rowsOf(s).reverse(), tasks);
  assert.equal(s.confirm?.name, 'r/fin');
  s.confirm = null;
  tui.handleKey(s, 'd', rowsOf(s).filter((x) => x.id !== 't:r/fin'), tasks);
  assert.equal(s.confirm, null);
  press(s, 'd', 'y', 'x'); assert.equal(s.confirm, null, '두 번째 확인에서 y 가 아니면 취소');
  // Story 행: 그린 뒤 하위 Task 구성이 바뀌었으면 확인을 띄우지 않는다
  s = tui.initState({ mode: 'table' });
  select(s, (x) => x.kind === 'story' && x.story.name === '묶음'); tui.render(tasks, s, opts);
  tui.handleKey(s, 'd', tui.buildRows(tasks.filter((x) => x.key !== 'r/run'), s), tasks);
  assert.equal(s.confirm, null);
  tui.handleKey(s, 'd', rowsOf(s), tasks);
  assert.equal(s.confirm?.name, '묶음', '구성이 같으면 확인을 띄운다');
  // 순서만 바뀐 Story 구성은 같은 구성이다. 구성이 다르면 확인 대신 알림을 보인다
  s.confirm = null;
  {
    const reordered = rowsOf(s).map((x) => (x.kind === 'story' ? { ...x, story: { ...x.story, tasks: [...x.story.tasks].reverse() } } : x));
    tui.handleKey(s, 'd', reordered, tasks);
    assert.equal(s.confirm?.name, '묶음', '순서만 바뀌면 확인을 띄운다');
    s.confirm = null;
    tui.handleKey(s, 'd', tui.buildRows(tasks.filter((x) => x.key !== 'r/run'), s), tasks);
    assert.equal(s.confirm, null); assert.equal(s.notice, '목록이 바뀌어 다시 선택하세요');
    assert.match(last(s), /목록이 바뀌어 다시 선택하세요/);
  }
  // 좁은 터미널: 질문과 (y/N) 이 들어가지 않으면 확인을 띄우지 않고 알린다(진행 중인 Task 가 있으면 두 번째 확인 문구도 들어가야 한다)
  for (const [width, key, expectConfirm] of [[20, 'r/fin', false], [32, 'r/fin', true], [32, 'r/run', false], [80, 'r/run', true]]) {
    const ns = tui.initState({ mode: 'table' });
    select(ns, (x) => x.kind === 'task' && x.task.key === key);
    const narrow = { ...opts, width };
    tui.render(tasks, ns, narrow);
    tui.handleKey(ns, 'd', rowsOf(ns), tasks);
    const line1 = tui.render(tasks, ns, narrow).at(-1);
    assert.ok(tui.cellWidth(line1) <= width, line1);
    if (expectConfirm) {
      assert.ok(ns.confirm, width + ' ' + key); assert.match(line1, /\(y\/N\)/);
      if (key === 'r/run') { tui.handleKey(ns, 'y', rowsOf(ns), tasks); assert.match(tui.render(tasks, ns, narrow).at(-1), /정말 지울까요\? \(y\/N\)/); }
    } else { assert.equal(ns.confirm, null, width + ' ' + key); assert.match(line1, /좁아서 삭제 불가/); }
  }
  // 확인이 떠 있는 동안 터미널이 좁아져 질문이 잘리면 y 는 승인이 아니라 취소다(첫 확인·두 번째 확인 모두)
  for (const [key, presses] of [['r/fin', 1], ['r/run', 1], ['r/run', 2]]) {
    const ns = tui.initState({ mode: 'table' });
    select(ns, (x) => x.kind === 'task' && x.task.key === key);
    tui.render(tasks, ns, { ...opts, width: 80 });
    tui.handleKey(ns, 'd', rowsOf(ns), tasks);
    assert.ok(ns.confirm, key);
    if (presses === 2) { tui.handleKey(ns, 'y', rowsOf(ns), tasks); assert.equal(ns.confirm?.stage, 'force'); }
    tui.render(tasks, ns, { ...opts, width: 20 });
    const res = tui.handleKey(ns, 'y', rowsOf(ns), tasks);
    assert.equal(res.remove, undefined, key + ' 잘린 질문의 y 는 삭제하지 않는다');
    assert.equal(ns.confirm, null);
    assert.match(tui.render(tasks, ns, { ...opts, width: 20 }).at(-1), /좁아서 삭제 불가/);
  }
  // 80열·긴 key: 이름을 줄여도 질문과 (y/N) 은 남는다
  {
    const longStore = path.join(temporary, 'remove-tui-long');
    const longKey = 'repo-with-a-very-long-name/' + '긴작업이름'.repeat(12);
    ps.initPlan(path.join(longStore, longKey), { intent: 'x', story: '묶음' + '긴'.repeat(60), steps: [{ id: 'a', title: 'A' }] }, at(0));
    const longTasks = ps.listTasks(longStore, { now: at(2) });
    for (const kind of ['task', 'story']) {
      const ls = tui.initState({ mode: 'table' });
      const rowsL = () => tui.buildRows(longTasks, ls);
      ls.cursor = rowsL().findIndex((x) => x.kind === kind);
      tui.render(longTasks, ls, { width: 80, height: 30, color: false, now: at(2) });
      tui.handleKey(ls, 'd', rowsL(), longTasks);
      const lastLine = tui.render(longTasks, ls, { width: 80, height: 30, color: false, now: at(2) }).at(-1);
      assert.match(lastLine, /기록을 지울까요\? \(y\/N\)/, kind); assert.ok(tui.cellWidth(lastLine) <= 80, lastLine);
      assert.match(lastLine, /…/);
    }
  }
  // Step 행은 무시, 간트에서는 선택 행의 Task
  s = tui.initState({ mode: 'table' });
  s.open.add('g:묶음'); s.open.add('t:r/fin'); s.seen.add('g:묶음'); s.seen.add('r/fin');
  select(s, (r) => r.kind === 'step'); press(s, 'd'); assert.equal(s.confirm, null);
  s = tui.initState({ mode: 'gantt' });
  select(s, (r) => r.task.key === 'r/solo'); press(s, 'd');
  assert.equal(last(s), 'r/solo 기록을 지울까요? (y/N)');
  // runTui: 주입된 삭제 함수 호출, 확인 대기는 1초 갱신에 지워지지 않고, 실패는 하단에 알리며 계속한다
  const handlers = {}; const frames = [];
  const ttyIn = { isTTY: true, setRawMode() {}, resume() {}, pause() {}, setEncoding() {}, on: (e, f) => { handlers[e] = f; }, removeListener() {} };
  const ttyOut = { isTTY: true, columns: 150, rows: 30, write: (x) => frames.push(x), on() {}, removeListener() {} };
  const calls = [];
  tui.runTui({ stdin: ttyIn, stdout: ttyOut, store, pullRequest: () => null, now: () => at(2), remove: (keys, o) => { calls.push([keys, o]); throw new Error('디스크 오류'); } });
  try {
    handlers.data('\x1b[B');
    handlers.data('d');
    await new Promise((resolve) => setTimeout(resolve, 1300));
    assert.match(frames.at(-1), /기록을 지울까요\? \(y\/N\)/, '1초 갱신이 확인 상태를 지우지 않는다');
    handlers.data('y');
    assert.equal(calls.length, 0); assert.match(frames.at(-1), /진행 중인 Task 1개가 포함됩니다/);
    handlers.data('y');
    assert.equal(calls.length, 1); assert.deepEqual(calls[0], [['r/run'], { forceKeys: ['r/run'] }]);
    assert.match(frames.at(-1), /삭제 실패: 디스크 오류/);
    handlers.data('j');
    assert.doesNotMatch(frames.at(-1), /삭제 실패/, '다음 키에서 알림이 사라진다');
    // 한 입력에 'dyy' 처럼 여러 키가 와도 확인 단계에 들어가면 남은 키를 버린다
    handlers.data('dyy');
    assert.equal(calls.length, 1); assert.match(frames.at(-1), /기록을 지울까요\? \(y\/N\)/);
    handlers.data('n');
    handlers.data('k'); handlers.data('d'); handlers.data('yy');
    assert.equal(calls.length, 1, '다음 확인 단계로 넘어가면 남은 y 를 버린다'); assert.match(frames.at(-1), /진행 중인 Task 1개가 포함됩니다/);
    handlers.data('n');
    // 확인 대기 중의 r 은 취소다
    handlers.data('d'); handlers.data('r'); handlers.data('y');
    assert.equal(calls.length, 1, 'd, r, y 는 삭제하지 않는다');
  } finally { handlers.data('\x03'); }
}

// 가져오기(import): 등록 정보(meta)만 쓰고, 진행 상태는 읽을 때마다 Plan 문서·git·PR 로 추정한다. worktree 에는 쓰지 않는다
{
  const imp = await import('./lib/plan-status-import.mjs');
  const store = path.join(temporary, 'import-store');
  const repo = path.join(temporary, 'import-repo');
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, '.gitignore'), 'tmp/\n'); writeFileSync(path.join(repo, 'f'), 'x');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'import-wt');
  git(repo, 'worktree', 'add', '-q', '-b', '7-feature', wt);
  const t = (m) => new Date(Date.UTC(2026, 0, 1, 9, m));
  const doc = '# Plan\n\n## 의도\n장치 목록 API 를\nruntime 으로 옮긴다.\n\n둘째 문단\n\n## 범위\n1. 목록 라우트: GET\n2. 단건 라우트\n\n## 제외\n- 없음\n';
  assert.deepEqual(imp.parsePlanDoc(doc), { intent: '장치 목록 API 를 runtime 으로 옮긴다.', ranges: ['목록 라우트: GET', '단건 라우트'] });
  assert.deepEqual(imp.parsePlanDoc('## 범위\n- 가\n- 나\n').ranges, ['가', '나'], '번호 목록이 없으면 글머리표');
  const noPr = () => null;
  assert.match((await imp.importWorktree(wt, { store, pullRequest: noPr })).skipped, /current-plan/);
  assert.match((await imp.importWorktree(repo, { store, pullRequest: noPr })).skipped, /메인 체크아웃/);
  mkdirSync(path.join(wt, 'tmp'));
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), doc); utimesSync(path.join(wt, 'tmp/current-plan.md'), t(10), t(10));
  writeFileSync(path.join(wt, 'tmp/story-handoff.json'), JSON.stringify({ story: { title: '장치 API 이전', base_branch: 'main' }, tasks: [{ branch: '7-feature', base_branch: 'main', issue_url: 'https://example.invalid/o/r/issues/7', name: '장치 목록' }] }));
  writeFileSync(path.join(wt, 'tmp/story-handoff.md'), '#'); utimesSync(path.join(wt, 'tmp/story-handoff.md'), t(0), t(0));
  const key = path.join(store, 'import-repo', 'import-wt');
  // 조회마다 시각을 2분씩 넘겨(캐시 시각은 조회가 끝난 시각이라 1분 간격으로는 아직 만료 전일 수 있다) 프로세스 안 5초 메모와 1분 PR 캐시를 지나게 한다(캐시 자체는 아래에서 따로 확인)
  let clock = 200;
  let pr = noPr;
  const look = () => ps.analyzeAsync(key, { now: t(clock += 2), store, pullRequest: pr });
  const steps = (info) => Object.fromEntries(info.steps.map((s) => [s.id, s.state]));
  // 등록은 meta.json 만 쓴다. Plan 만 있으면 Plan 작성 중
  let r = await imp.importWorktree(wt, { store, pullRequest: noPr, now: t(100) });
  assert.equal(r.phase, 'Plan 작성 중');
  assert.deepEqual(readdirSync(key).filter((n) => n !== 'pr-cache.json' && n !== 'seen.json'), ['meta.json'], 'Plan·상태 파일을 쓰지 않는다(PR 캐시·마지막 활동 시각만 더해질 수 있음)');
  const meta = JSON.parse(readFileSync(path.join(key, 'meta.json'), 'utf8'));
  assert.deepEqual(Object.keys(meta).sort(), ['activity_source', 'branch', 'created_at', 'imported_at', 'repo_path', 'schema_version', 'source', 'worktree_path']);
  assert.equal(meta.source, 'imported'); assert.equal(meta.activity_source, 'files'); assert.equal(meta.branch, '7-feature');
  assert.equal(meta.worktree_path, realpathSync(wt)); assert.equal(meta.imported_at, t(100).toISOString());
  let info = (await look());
  assert.equal(info.source, 'imported'); assert.equal(info.phase, 'Plan 작성 중');
  assert.deepEqual(Object.keys(steps(info)), ['plan', 'r1', 'r2', 'verify', 'pr', 'review']);
  assert.equal(steps(info).plan, 'IN_PROGRESS');
  // 다시 가져오지 않아도 커밋을 더하면 다음 조회에 반영된다: 첫 범위부터 구현 중
  writeFileSync(path.join(wt, 'g'), 'y'); git(wt, 'add', '.'); git(wt, 'commit', '-qm', 'work');
  info = (await look());
  assert.equal(info.phase, '구현 중');
  assert.deepEqual(steps(info), { plan: 'DONE', r1: 'IN_PROGRESS', r2: 'PENDING', verify: 'PENDING', pr: 'PENDING', review: 'PENDING' });
  // 검증 스냅샷이 생기면 범위는 끝, 검증 중
  writeFileSync(path.join(wt, 'tmp/validation-snapshot.json'), '{}'); utimesSync(path.join(wt, 'tmp/validation-snapshot.json'), t(50), t(50));
  info = (await look());
  assert.equal(info.phase, '검증 중');
  assert.equal(steps(info).r2, 'DONE'); assert.equal(steps(info).verify, 'IN_PROGRESS');
  // PR 이 열리면 리뷰 반영 중, 병합되면 끝
  pr = () => ({ number: 12, state: 'OPEN', createdAt: t(60).toISOString() });
  info = (await look());
  assert.equal(info.phase, 'PR #12 리뷰 반영 중');
  assert.deepEqual(steps(info), { plan: 'DONE', r1: 'DONE', r2: 'DONE', verify: 'DONE', pr: 'DONE', review: 'IN_PROGRESS' });
  pr = () => ({ number: 12, state: 'MERGED', createdAt: t(60).toISOString(), mergedAt: t(90).toISOString() });
  info = (await look());
  assert.equal(info.phase, 'PR #12 병합됨');
  assert.equal(info.story, '장치 API 이전');
  assert.equal(info.task.issue_url, 'https://example.invalid/o/r/issues/7');
  assert.equal((await ps.listTasksAsync(store, { now: t(clock += 1), pullRequest: pr })).find((x) => x.key === 'import-repo/import-wt').lifecycle, '종료');
  assert.deepEqual(readdirSync(key).filter((n) => n !== 'seen.json').sort(), ['meta.json', 'pr-cache.json'], '조회는 PR 캐시·마지막 활동 시각 외에는 쓰지 않는다');
  assert.equal(existsSync(path.join(wt, 'tmp/plan-status')), false, 'worktree 에는 링크를 만들지 않는다');
  assert.equal(git(wt, 'status', '--porcelain'), '', 'worktree 파일을 바꾸지 않는다');
  // 병합 없이 닫힌 PR 은 리뷰 반영을 시작하지 않은 것으로 본다
  pr = () => ({ number: 12, state: 'CLOSED', createdAt: t(60).toISOString() });
  info = (await look());
  assert.equal(info.phase, 'PR #12 닫힘(병합 안 됨)');
  assert.equal(steps(info).pr, 'DONE'); assert.equal(steps(info).review, 'PENDING');
  // gh 가 실패하면 마지막으로 확인한 결과를 쓰고, 확인한 적이 없으면 PR 없음으로 본다
  pr = () => { throw new Error('gh 실패'); };
  assert.equal((await look()).phase, 'PR #12 닫힘(병합 안 됨)');
  rmSync(path.join(key, 'pr-cache.json'));
  assert.equal((await look()).phase, '검증 중');
  // Plan 문서를 PR 뒤에 고쳐도 시각 순서가 뒤집히지 않는다
  utimesSync(path.join(wt, 'tmp/current-plan.md'), t(150), t(150));
  pr = () => ({ number: 12, state: 'OPEN', createdAt: t(60).toISOString() });
  const ordered = (await look()).steps;
  const at = (id, f) => new Date(ordered.find((s) => s.id === id)[f]).getTime();
  assert.ok(at('plan', 'finished_at') <= at('r1', 'started_at') && at('r2', 'finished_at') <= at('verify', 'started_at') && at('verify', 'started_at') <= at('pr', 'finished_at'), '선행 Step 이 후행 Step 보다 늦게 끝나지 않는다');
  // PR 조회는 1분 캐시: 1분 안에는 다시 조회하지 않고, 지나면 다시 조회한다
  let calls = 0;
  const counting = () => { calls++; return { number: 12, state: 'OPEN', createdAt: t(60).toISOString() }; };
  const base0 = t(clock += 5).getTime();
  await ps.analyzeAsync(key, { now: new Date(base0), store, pullRequest: counting });
  await ps.analyzeAsync(key, { now: new Date(base0 + 30000), store, pullRequest: counting });
  assert.equal(calls, 1, '1분 안에는 캐시를 쓴다');
  await ps.analyzeAsync(key, { now: new Date(base0 + 61000), store, pullRequest: counting });
  assert.equal(calls, 2, '1분이 지나면 다시 조회한다');
  const cache = JSON.parse(readFileSync(path.join(key, 'pr-cache.json'), 'utf8'));
  assert.equal(cache.branch, '7-feature'); assert.equal(cache.pr.number, 12);
  writeFileSync(path.join(key, 'pr-cache.json'), '{');
  assert.equal((await ps.analyzeAsync(key, { now: new Date(base0 + 70000), store, pullRequest: counting })).phase, 'PR #12 리뷰 반영 중', '깨진 캐시는 무시한다');
  assert.equal(calls, 3);
  // CLI list: 가짜 gh 의 PR 상태가 바뀌면 캐시가 지난 다음 호출에 반영된다
  const fakeBin = path.join(temporary, 'fake-gh-bin');
  const prFile = path.join(temporary, 'fake-gh-pr.json');
  mkdirSync(fakeBin);
  writeFileSync(path.join(fakeBin, 'gh'), '#!/bin/sh\ncat "$FAKE_GH_PR"\n', { mode: 0o755 });
  const cliEnv = { ...process.env, PLAN_STATUS_STORE: store, FAKE_GH_PR: prFile, PATH: fakeBin + path.delimiter + path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' };
  const cliList = () => { const o = spawnSync(process.execPath, [cli, 'list'], { encoding: 'utf8', env: cliEnv }); assert.equal(o.status, 0, o.stderr); return o.stdout; };
  rmSync(path.join(key, 'pr-cache.json'), { force: true });
  writeFileSync(prFile, JSON.stringify([{ number: 31, state: 'OPEN', createdAt: t(60).toISOString() }]));
  assert.match(cliList(), /진행 {2}import-repo\/import-wt .*\[추정\] PR #31 리뷰 반영 중/);
  writeFileSync(prFile, JSON.stringify([{ number: 31, state: 'MERGED', createdAt: t(60).toISOString(), mergedAt: t(90).toISOString() }]));
  assert.match(cliList(), /PR #31 리뷰 반영 중/, '1분 안에는 캐시한 PR 상태를 쓴다');
  const stale = JSON.parse(readFileSync(path.join(key, 'pr-cache.json'), 'utf8'));
  writeFileSync(path.join(key, 'pr-cache.json'), JSON.stringify({ ...stale, at: new Date(Date.now() - 61000).toISOString() }));
  assert.match(cliList(), /종료 {2}import-repo\/import-wt .*\[추정\] PR #31 병합됨/);
  // 가져온 등록은 에이전트가 init 하면 정상 기록으로 바뀐다(등록 정보만 있으므로 source 표시만 지운다)
  writeFileSync(path.join(temporary, 'import-plan.json'), JSON.stringify(base));
  const replaced = spawnSync(process.execPath, [cli, 'init', '--file', path.join(temporary, 'import-plan.json'), '--dir', key, '--store', store], { encoding: 'utf8' });
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.deepEqual(ps.currentPlan(key).steps.map((s) => s.id), ['s1', 's2', 's3']);
  assert.deepEqual(Object.keys(ps.mergedSteps(key)), [], '추정한 상태는 남지 않는다');
  const kept = JSON.parse(readFileSync(path.join(key, 'meta.json'), 'utf8'));
  assert.equal(kept.source, undefined); assert.equal(kept.imported_at, undefined); assert.equal(kept.activity_source, 'files'); assert.equal(kept.branch, '7-feature');
  assert.equal(ps.analyze(key, { now: t(clock += 1), store }).source, undefined, '이후에는 저장된 상태를 읽는다');
  assert.match((await imp.importWorktree(wt, { store, pullRequest: noPr })).skipped, /직접 등록/, '바뀐 뒤에는 다시 가져오지 않는다');
  // 예전 형식(가져올 때 Plan·상태 파일을 쓰던 때)의 가져온 기록도 init 이 지우고 새로 등록한다
  const legacy = path.join(store, 'import-repo', 'legacy-wt');
  ps.initPlan(legacy, { intent: '예전', steps: [{ id: 'plan', title: 'Plan' }] });
  ps.transition(legacy, { stepId: 'plan', to: 'IN_PROGRESS' });
  writeFileSync(path.join(legacy, 'meta.json'), JSON.stringify({ schema_version: 1, source: 'imported', worktree_path: path.join(temporary, 'legacy-gone') }));
  const prevStore = process.env.PLAN_STATUS_STORE; process.env.PLAN_STATUS_STORE = store;
  try { ps.initPlan(legacy, base); } finally { if (prevStore === undefined) delete process.env.PLAN_STATUS_STORE; else process.env.PLAN_STATUS_STORE = prevStore; }
  assert.deepEqual(ps.loadPlans(legacy).map((p) => p.revision), [1]);
  assert.deepEqual(Object.keys(ps.mergedSteps(legacy)), []);
  rmSync(legacy, { recursive: true, force: true });
  // meta.json 이 없어도 Plan 이 있으면 직접 등록한 기록으로 보고 쓰지 않는다
  const noMeta = path.join(store, 'import-repo', 'no-meta-wt');
  const noMetaWt = path.join(temporary, 'no-meta-wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'nm', noMetaWt);
  mkdirSync(path.join(noMetaWt, 'tmp')); writeFileSync(path.join(noMetaWt, 'tmp/current-plan.md'), doc);
  ps.initPlan(noMeta, base);
  assert.match((await imp.importWorktree(noMetaWt, { store, pullRequest: noPr })).skipped, /직접 등록/);
  assert.deepEqual(ps.currentPlan(noMeta).steps.map((s) => s.id), ['s1', 's2', 's3']);
  assert.equal(existsSync(path.join(noMeta, 'meta.json')), false);
  // 기록 위치가 중앙 저장소 밖을 가리키면 쓰지 않는다
  const outWt = path.join(temporary, 'out-wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'out', outWt);
  mkdirSync(path.join(outWt, 'tmp')); writeFileSync(path.join(outWt, 'tmp/current-plan.md'), doc);
  const outside = path.join(temporary, 'outside-record');
  mkdirSync(path.join(outside, 'status'), { recursive: true });
  writeFileSync(path.join(outside, 'meta.json'), JSON.stringify({ source: 'imported' }));
  symlinkSync(outside, path.join(store, 'import-repo', 'out-wt'));
  assert.match((await imp.importWorktree(outWt, { store, pullRequest: noPr })).skipped, /중앙 저장소 밖/);
  assert.deepEqual(readdirSync(outside).sort(), ['meta.json', 'status']);
  rmSync(path.join(store, 'import-repo', 'out-wt'));
  // base_branch 가 옵션처럼 보여도 git 옵션으로 넘기지 않는다
  const optWt = path.join(temporary, 'opt-wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'opt', optWt);
  mkdirSync(path.join(optWt, 'tmp')); writeFileSync(path.join(optWt, 'tmp/current-plan.md'), doc);
  const injected = path.join(temporary, 'git-output-injected');
  writeFileSync(path.join(optWt, 'tmp/story-handoff.json'), JSON.stringify({ tasks: [{ branch: 'opt', base_branch: '--output=' + injected }] }));
  writeFileSync(path.join(optWt, 'h'), 'z'); git(optWt, 'add', '.'); git(optWt, 'commit', '-qm', 'w');
  assert.equal((await imp.importWorktree(optWt, { store, pullRequest: noPr })).phase, 'Plan 작성 중', 'base 를 쓰지 못하면 커밋 수로 판정하지 않는다');
  assert.equal(readdirSync(temporary).some((n) => n.startsWith('git-output-injected')), false, '옵션으로 해석돼 파일이 생기지 않는다');
  // handoff 의 자료형이 틀려도(숫자 Story 제목·Issue URL) 조회가 실패하지 않는다
  writeFileSync(path.join(optWt, 'tmp/story-handoff.json'), JSON.stringify({ story: { title: 3 }, tasks: [{ branch: 'opt', issue_url: 4, name: 5 }] }));
  const odd = await ps.analyzeAsync(path.join(store, 'import-repo', 'opt-wt'), { now: t(clock += 1), store, pullRequest: noPr });
  assert.equal(odd.story, null); assert.deepEqual(odd.task, {});
  // 에이전트가 직접 등록한 기록은 덮어쓰지 않는다
  const own = path.join(temporary, 'import-wt2');
  git(repo, 'worktree', 'add', '-q', '-b', 'own', own);
  mkdirSync(path.join(own, 'tmp')); writeFileSync(path.join(own, 'tmp/current-plan.md'), doc);
  ps.link(own, { store }); ps.initPlan(path.join(own, 'tmp/plan-status'), base);
  assert.match((await imp.importWorktree(own, { store, pullRequest: noPr })).skipped, /직접 등록/);
  assert.deepEqual(ps.currentPlan(path.join(store, 'import-repo', 'import-wt2')).steps.map((s) => s.id), ['s1', 's2', 's3']);
  // CLI: 여러 경로, 건너뜀 표시. gh 가 없는 PATH 에서도 동작한다
  rmSync(key, { recursive: true, force: true });
  const out = spawnSync(process.execPath, [cli, 'import', wt, own, repo], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store, PATH: path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /가져옴 {2}import-repo\/import-wt {2}검증 중/);
  assert.match(out.stdout, /건너뜀 {2}.*import-wt2 {2}\(에이전트가 직접 등록한 기록이 있음\)/);
  assert.match(out.stdout, /건너뜀 {2}.*import-repo {2}\(메인 체크아웃/);
  const missing = spawnSync(process.execPath, [cli, 'import', path.join(temporary, 'no-such-dir')], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /오류: /);
  // worktree 를 지우면 목록에서 중단(PR 이 병합됐으면 종료)으로 보인다
  const goneWt = path.join(temporary, 'gone-wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'gone', goneWt);
  mkdirSync(path.join(goneWt, 'tmp')); writeFileSync(path.join(goneWt, 'tmp/current-plan.md'), doc);
  await imp.importWorktree(goneWt, { store, pullRequest: noPr });
  git(repo, 'worktree', 'remove', '--force', goneWt);
  const lifecycleOf = async (prFn) => (await ps.listTasksAsync(store, { now: t(clock += 1), pullRequest: prFn })).find((x) => x.key === 'import-repo/gone-wt');
  const stopped = await lifecycleOf(noPr);
  assert.equal(stopped.alive, false); assert.equal(stopped.lifecycle, '중단');
  const queried = [];
  const merged = await lifecycleOf((cwd, branch) => { queried.push([cwd, branch]); return { number: 5, state: 'MERGED', createdAt: t(60).toISOString(), mergedAt: t(70).toISOString() }; });
  assert.equal(merged.lifecycle, '종료');
  assert.deepEqual(queried.filter(([, b]) => b === 'gone'), [[realpathSync(repo), 'gone']], 'worktree 가 없으면 메인 체크아웃에서 기록된 브랜치로 PR 을 조회한다');
}

// 리뷰 지적 회귀: 검증·전이·담당 파일·연결·가져오기·TUI 정리
{
  // Plan 검증: 자료형 오류는 예외 대신 오류 목록으로 돌려준다
  assert.doesNotThrow(() => ps.validatePlanInput({ intent: 'x', steps: [{ id: 'a', title: 't', depends_on: 1 }] }));
  assert.match(ps.validatePlanInput({ intent: 'x', steps: [{ id: 'a', title: 't', depends_on: 1 }] }).join(), /depends_on/);
  assert.match(ps.validatePlanInput({ intent: 'x', steps: [{ id: 'a', title: 't', agent: 1 }] }).join(), /agent/);
  assert.match(ps.validatePlanInput({ intent: 'x', task: 'x', steps: [{ id: 'a', title: 't' }] }).join(), /task/);
  assert.match(ps.validatePlanInput({ intent: 'x', task: { title: 1 }, steps: [{ id: 'a', title: 't' }] }).join(), /task\.title/);
  assert.match(ps.validatePlanInput({ intent: 'x', task: { issue_url: 1 }, steps: [{ id: 'a', title: 't' }] }).join(), /task\.issue_url/);
  raises(() => ps.initPlan(fresh(), { intent: 'x', steps: [{ id: 'a', title: 't', agent: 1 }] }), /Plan 검증 실패/);

  // 시작 전에 막힌 Step 은 재개할 때 시작 시각을 채운다
  const d1 = fresh();
  ps.initPlan(d1, base, at(0));
  ps.transition(d1, { stepId: 's1', to: 'BLOCKED', type: 'decision', reason: 'r', now: at(1) });
  ps.transition(d1, { stepId: 's1', to: 'IN_PROGRESS', now: at(2) });
  assert.equal(ps.mergedSteps(d1).s1.started_at, at(2).toISOString());

  // 같은 밀리초에 다른 담당이 남긴 후속 상태가 이긴다
  ps.transition(d1, { stepId: 's1', to: 'DONE', now: at(2), agent: 'a-first' });
  assert.equal(ps.mergedSteps(d1).s1.state, 'DONE');
  const d1b = fresh();
  ps.initPlan(d1b, base, at(0));
  ps.transition(d1b, { stepId: 's1', to: 'IN_PROGRESS', now: at(3), agent: 'zz' });
  ps.transition(d1b, { stepId: 's1', to: 'DONE', now: at(3), agent: 'aa' });
  assert.equal(ps.mergedSteps(d1b).s1.state, 'DONE');
  assert.equal(ps.analyze(d1b, { now: at(4) }).progress.done, 1);

  // Object 의 내장 이름과 같은 Step id 도 데이터 키로 저장한다
  const d2 = fresh();
  ps.initPlan(d2, { intent: 'x', steps: [{ id: '__proto__', title: 'p' }, { id: 'constructor', title: 'c' }] }, at(0));
  ps.transition(d2, { stepId: '__proto__', to: 'IN_PROGRESS', now: at(1) });
  ps.noteStep(d2, { stepId: '__proto__', note: '메모', now: at(2) });
  ps.transition(d2, { stepId: 'constructor', to: 'IN_PROGRESS', now: at(1) });
  const saved = JSON.parse(readFileSync(path.join(d2, 'status/main.json'), 'utf8'));
  assert.equal(Object.getOwnPropertyDescriptor(saved.steps, '__proto__')?.value.state, 'IN_PROGRESS');
  assert.equal(Object.getOwnPropertyDescriptor(saved.steps, '__proto__')?.value.note, '메모');
  assert.deepEqual(ps.analyze(d2, { now: at(3) }).steps.map((s) => s.state), ['IN_PROGRESS', 'IN_PROGRESS']);

  // 서로 다른 담당 이름은 서로 다른 상태 파일에 남는다
  const d3 = fresh();
  ps.initPlan(d3, { intent: 'x', steps: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id })) }, at(0));
  const names = ['review/api', 'review_api', '백엔드', '프론트'];
  names.forEach((agent, i) => ps.transition(d3, { stepId: ['a', 'b', 'c', 'd'][i], to: 'IN_PROGRESS', agent, now: at(1) }));
  assert.equal(readdirSync(path.join(d3, 'status')).length, 4);
  assert.deepEqual(ps.analyze(d3, { now: at(2) }).steps.map((s) => s.agent), names);
  assert.deepEqual(ps.readStatuses(d3).map((s) => s.agent_id).sort(), [...names].sort());

  // 개정 파일은 완성된 뒤에만 보인다(임시 파일이 남지 않는다)
  ps.revisePlan(d3, { intent: 'x', steps: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id, agent: 'm' })) }, { reason: '담당' });
  assert.deepEqual(readdirSync(d3).filter((n) => n.includes('.tmp')), []);
  assert.equal(ps.planFiles(d3).length, 2);

  // 연결: 상대 경로 저장소, 끊어진 링크 교체, 저장소 경계, Git 제외
  const store = path.join(temporary, 'review-store');
  const repo = path.join(temporary, 'review-repo');
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'review-wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'rv', wt);
  const linked = spawnSync(process.execPath, [cli, 'link', '--worktree', wt, '--store', 'rel-store'], { cwd: temporary, encoding: 'utf8' });
  assert.equal(linked.status, 0, linked.stderr);
  assert.ok(existsSync(path.join(wt, 'tmp/plan-status/meta.json')), '상대 경로 저장소로 연결해도 링크가 살아 있다');
  assert.equal(git(wt, 'status', '--porcelain'), '', '자동으로 만든 링크는 미추적 파일로 남지 않는다');
  rmSync(path.join(temporary, 'rel-store'), { recursive: true, force: true });
  const relinked = ps.link(wt, { store });
  assert.equal(relinked.created, true, '끊어진 링크는 새 대상으로 바꾼다');
  assert.equal(realpathSync(path.join(wt, 'tmp/plan-status')), realpathSync(relinked.dir));
  ps.link(wt, { store });
  assert.equal(readFileSync(path.join(repo, '.git/info/exclude'), 'utf8').split('\n').filter((l) => l === '/tmp/plan-status').length, 1, '제외 규칙을 한 번만 넣는다');
  // 저장소별 디렉터리가 저장소 밖을 가리키면 만들지 않는다
  const store2 = path.join(temporary, 'review-store2');
  const outside = path.join(temporary, 'review-outside');
  mkdirSync(store2); mkdirSync(outside);
  symlinkSync(outside, path.join(store2, 'review-repo'));
  raises(() => ps.link(wt, { store: store2 }), /중앙 저장소 밖/);
  assert.deepEqual(readdirSync(outside), []);
  const imp = await import('./lib/plan-status-import.mjs');
  mkdirSync(path.join(wt, 'tmp'), { recursive: true });
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n가져오기\n\n## 범위\n\n1. 하나\n');
  const noPr = () => null;
  assert.match((await imp.importWorktree(wt, { store: store2, pullRequest: noPr })).skipped, /중앙 저장소 밖/);
  assert.deepEqual(readdirSync(outside), []);

  // 가져오기: 등록과 직접 등록(init)은 같은 잠금을 쓰고, 직접 등록한 뒤에는 가져오지 않는다
  const recordDir = relinked.dir;
  assert.ok((await imp.importWorktree(wt, { store, pullRequest: noPr })).phase);
  assert.equal(JSON.parse(readFileSync(path.join(recordDir, 'meta.json'), 'utf8')).source, 'imported');
  const savedStore = process.env.PLAN_STATUS_STORE; process.env.PLAN_STATUS_STORE = store;
  try { ps.initPlan(recordDir, base, new Date(), { worktree: realpathSync(wt), branch: 'rv' }); }
  finally { if (savedStore === undefined) delete process.env.PLAN_STATUS_STORE; else process.env.PLAN_STATUS_STORE = savedStore; }
  assert.match((await imp.importWorktree(wt, { store, pullRequest: noPr })).skipped, /직접 등록/);
  assert.deepEqual(ps.currentPlan(recordDir).steps.map((s) => s.id), ['s1', 's2', 's3']);
  assert.equal(JSON.parse(readFileSync(path.join(recordDir, 'meta.json'), 'utf8')).source, undefined);
  assert.deepEqual(readdirSync(path.dirname(recordDir)).filter((n) => n.startsWith('.')), [], '잠금이 남지 않는다');
  assert.deepEqual(ps.listTasks(store).map((t) => t.key), ['review-repo/review-wt']);
  git(repo, 'worktree', 'remove', '--force', wt);

  // TUI: 기록을 읽지 못해도 터미널을 복구한다
  const tui = await import('./lib/plan-status-tui.mjs');
  const brokenStore = path.join(temporary, 'broken-store');
  mkdirSync(path.join(brokenStore, 'r', 'w'), { recursive: true });
  writeFileSync(path.join(brokenStore, 'r', 'w', 'plan.r1.json'), '{');
  const written = []; const modes = [];
  const fakeIn = { isTTY: true, setRawMode: (v) => modes.push(v), resume() {}, pause() {}, setEncoding() {}, on() {}, off() {}, removeAllListeners() {} };
  const fakeOut = { isTTY: true, columns: 80, rows: 24, write: (s) => written.push(s), on() {}, off() {}, removeListener() {} };
  const previousStore = process.env.PLAN_STATUS_STORE;
  process.env.PLAN_STATUS_STORE = brokenStore;
  try { await assert.rejects(() => tui.runTui({ stdin: fakeIn, stdout: fakeOut }), ps.PlanStatusError); }
  finally { if (previousStore === undefined) delete process.env.PLAN_STATUS_STORE; else process.env.PLAN_STATUS_STORE = previousStore; }
  assert.equal(modes[modes.length - 1], false, 'raw 모드를 끈다');
  assert.match(written.join(''), /\x1b\[\?25h\x1b\[\?1049l$/, '커서와 화면을 복구한다');
}

// 2·3라운드 리뷰: 같은 경로의 다른 브랜치·같은 이름의 다른 worktree 는 옮기지 않고 멈춘다, 가져오기의 변경 집계
{
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const store = path.join(temporary, 'r2-store');
  const repo = path.join(temporary, 'r2-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  mkdirSync(path.join(repo, 'tmp'));
  writeFileSync(path.join(repo, 'f'), 'x'); writeFileSync(path.join(repo, 'tmp/fixture.json'), '{}');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'r2-42');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/42-first', wt);
  const first = ps.link(wt, { store });
  ps.initPlan(path.join(wt, 'tmp/plan-status'), base);
  ps.transition(path.join(wt, 'tmp/plan-status'), { stepId: 's1', to: 'IN_PROGRESS' });
  assert.equal(JSON.parse(readFileSync(path.join(first.dir, 'meta.json'), 'utf8')).branch, 'feature/42-first', 'link 는 브랜치를 기록한다');
  const before = readdirSync(first.dir).sort();
  git(repo, 'worktree', 'remove', '--force', wt);
  // 같은 경로에 다른 브랜치로 새 worktree: link·import·init 모두 기존 기록을 옮기지 않고 멈춘다
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/42-second', wt);
  raises(() => ps.link(wt, { store }), /다른 브랜치\(feature\/42-first\).*옮기거나 지운 뒤/);
  const imp = await import('./lib/plan-status-import.mjs');
  const noPr = () => null;
  mkdirSync(path.join(wt, 'tmp'), { recursive: true });
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n둘째\n\n## 범위\n\n1. 하나\n');
  await rejects(imp.importWorktree(wt, { store, pullRequest: noPr }), /다른 브랜치/);
  const cliImport = spawnSync(process.execPath, [cli, 'import', wt], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
  assert.equal(cliImport.status, 1); assert.match(cliImport.stderr, /다른 브랜치/);
  symlinkSync(first.dir, path.join(wt, 'tmp/plan-status'));
  writeFileSync(path.join(temporary, 'r2-plan.json'), JSON.stringify(base));
  const cliInit = spawnSync(process.execPath, [cli, 'init', '--file', path.join(temporary, 'r2-plan.json')], { cwd: wt, encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
  assert.equal(cliInit.status, 1); assert.match(cliInit.stderr, /다른 브랜치/);
  rmSync(path.join(wt, 'tmp/plan-status'));
  assert.deepEqual(readdirSync(first.dir).sort(), before, '기존 기록은 그대로다');
  assert.equal(ps.mergedSteps(first.dir).s1.state, 'IN_PROGRESS');
  assert.deepEqual(readdirSync(path.dirname(first.dir)).filter((n) => n.includes('.archived-')), [], '보관 디렉터리를 만들지 않는다');
  // 안내대로 기록을 옮기면 새로 연결한다
  const moved = path.join(temporary, 'r2-moved-record');
  spawnSync('mv', [first.dir, moved]);
  const second = ps.link(wt, { store });
  assert.equal(ps.currentPlan(second.dir), null, '새 작업은 이전 Plan 을 이어 쓰지 않는다');
  assert.equal(JSON.parse(readFileSync(path.join(second.dir, 'meta.json'), 'utf8')).branch, 'feature/42-second');
  // 같은 브랜치로 다시 link 하면 그대로 쓴다. branch 가 없는 기존 기록도 그대로 쓴다
  ps.initPlan(path.join(wt, 'tmp/plan-status'), base, new Date(), { worktree: realpathSync(wt), branch: 'feature/42-second' });
  assert.equal(ps.link(wt, { store }).created, false);
  const metaFile = path.join(second.dir, 'meta.json');
  const { branch: _b, ...legacy } = JSON.parse(readFileSync(metaFile, 'utf8'));
  writeFileSync(metaFile, JSON.stringify(legacy));
  ps.link(wt, { store });
  assert.ok(ps.currentPlan(second.dir), 'branch 가 없는 기존 기록은 그대로 쓴다');

  // 같은 저장소에 같은 이름의 worktree 가 둘 있으면 두 번째는 첫 번째 기록을 쓰지 않고 멈춘다
  const twinA = path.join(temporary, 'twin-a', 'task'); const twinB = path.join(temporary, 'twin-b', 'task');
  mkdirSync(path.dirname(twinA)); mkdirSync(path.dirname(twinB));
  git(repo, 'worktree', 'add', '-q', '-b', 'twin-a', twinA);
  git(repo, 'worktree', 'add', '-q', '-b', 'twin-b', twinB);
  const twin = ps.link(twinA, { store });
  ps.initPlan(path.join(twinA, 'tmp/plan-status'), base);
  raises(() => ps.link(twinB, { store }), /다른 worktree.*twin-a/);
  writeFileSync(path.join(twinB, 'tmp/current-plan.md'), '## 의도\n\n쌍\n');
  await rejects(imp.importWorktree(twinB, { store, pullRequest: noPr }), /다른 worktree/);
  assert.equal(existsSync(path.join(twinB, 'tmp/plan-status')), false);
  assert.equal(JSON.parse(readFileSync(path.join(twin.dir, 'meta.json'), 'utf8')).worktree_path, realpathSync(twinA));
  // 첫 번째 worktree 가 사라진 뒤(경로 이동 등)에는 같은 브랜치면 이어 쓴다
  git(repo, 'worktree', 'remove', '--force', twinB);
  git(repo, 'worktree', 'move', twinA, twinB);
  assert.equal(ps.link(twinB, { store }).dir, twin.dir);
  assert.equal(JSON.parse(readFileSync(path.join(twin.dir, 'meta.json'), 'utf8')).worktree_path, realpathSync(twinB));
  git(repo, 'worktree', 'remove', '--force', twinB);

  // 가져오기의 변경 집계: tmp/ 아래 미추적 워크플로 산출물은 세지 않고, 추적 파일 변경은 경로와 관계없이 센다
  const third = path.join(temporary, 'r2-third');
  git(repo, 'worktree', 'add', '-q', '-b', 'third', third);
  writeFileSync(path.join(third, 'tmp/current-plan.md'), '## 의도\n\n셋째\n\n## 범위\n\n1. 하나\n');
  writeFileSync(path.join(third, 'tmp/validation-notes.txt'), 'x');
  assert.equal((await imp.importWorktree(third, { store, pullRequest: noPr })).phase, 'Plan 작성 중', 'tmp/ 를 무시하지 않는 저장소에서 Plan 문서만 있으면 구현 전이다');
  const thirdDir = path.join(store, 'r2-repo', 'r2-third');
  writeFileSync(path.join(third, 'tmp/fixture.json'), '{"a":1}');
  assert.equal((await ps.analyzeAsync(thirdDir, { now: new Date(Date.now() + 60000), store, pullRequest: noPr })).phase, '구현 중', 'tmp/ 아래 추적 파일 수정은 구현 변경이다');
  git(repo, 'worktree', 'remove', '--force', third);
  git(repo, 'worktree', 'remove', '--force', wt);

  // 분할 판정: 한 Step 만 대신하는 서로 다른 새 Step 만 센다
  const prev = { steps: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] };
  const dup = ps.classifyRevision(prev, [{ id: 'a', title: 'A' }, { id: 'x', title: 'X', replaces: ['b', 'b'] }]);
  assert.ok(dup.reasons.some((m) => /삭제.*\bb\b/.test(m)), '중복 참조는 분할이 아니다: ' + dup.reasons);
  const merge = ps.classifyRevision(prev, [{ id: 'x', title: 'X', replaces: ['a', 'b'] }, { id: 'y', title: 'Y', replaces: ['a'] }]);
  assert.ok(merge.reasons.some((m) => /삭제.*\ba\b/.test(m)), '병합 항목은 분할 근거가 아니다: ' + merge.reasons);
}

// 4라운드 Spec: 가져온 기록의 경로를 다른 브랜치 worktree 가 다시 쓰면 새 worktree 상태로 추정하지 않는다
{
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const imp = await import('./lib/plan-status-import.mjs');
  const store = path.join(temporary, 'r4-store');
  const repo = path.join(temporary, 'r4-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'r4-wt');
  git(repo, 'worktree', 'add', '-q', '-b', '7-feat', wt);
  mkdirSync(path.join(wt, 'tmp'), { recursive: true });
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n첫 작업\n\n## 범위\n\n1. 하나\n');
  assert.ok((await imp.importWorktree(wt, { store, pullRequest: () => null })).phase, '가져온다');
  git(repo, 'worktree', 'remove', '--force', wt);
  git(repo, 'worktree', 'add', '-q', '-b', '8-other', wt);
  mkdirSync(path.join(wt, 'tmp'), { recursive: true });
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n둘째 작업\n\n## 범위\n\n1. 가\n2. 나\n3. 다\n');
  const seen = [];
  const task = (await ps.listTasksAsync(store, { now: new Date(Date.now() + 10000), pullRequest: (_w, b) => { seen.push(b); return null; } })).find((x) => x.key === 'r4-repo/r4-wt'); // 같은 프로세스의 5초 추정 메모를 지난 시각
  assert.ok(task, '목록에 있다');
  assert.equal(task.alive, false, '다른 브랜치 worktree 는 이 기록의 작업이 아니다');
  assert.notEqual(task.intent, '둘째 작업', '새 worktree 의 Plan 문서를 읽지 않는다');
  assert.ok(seen.every((b) => b === '7-feat'), '기록된 브랜치의 PR 만 조회한다: ' + seen.join(','));
}

// 5라운드 리뷰: 오래전 등록·최근 병합 기록 보존, 잘못된 base_branch, detached HEAD, mergedAt 누락, 예전 형식 기록
{
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const imp = await import('./lib/plan-status-import.mjs');
  const PR_CACHE_MS_T = imp.PR_CACHE_MS;
  const store = path.join(temporary, 'r5-store');
  const repo = path.join(temporary, 'r5-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const mk = (name, branch) => {
    const wt = path.join(temporary, name);
    git(repo, 'worktree', 'add', '-q', '-b', branch, wt);
    mkdirSync(path.join(wt, 'tmp'), { recursive: true });
    writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n' + name + '\n\n## 범위\n\n1. 하나\n');
    return wt;
  };
  const keyOf = (wt) => 'r5-repo/' + path.basename(wt);
  const find = (opts = {}) => async (k) => (await ps.listTasksAsync(store, opts)).find((x) => x.key === k);
  const now = new Date();
  const longAgo = new Date(now.getTime() - 40 * 86400000);

  // 40일 전에 등록한 작업을 오늘 병합하고 worktree 를 지워도 prune 이 바로 고르지 않는다
  const old = mk('r5-old', '9-old');
  await imp.importWorktree(old, { store, pullRequest: () => null, now: longAgo });
  git(repo, 'worktree', 'remove', '--force', old);
  const merged = () => ({ number: 9, state: 'MERGED', createdAt: new Date(now.getTime() - 3600000).toISOString(), mergedAt: new Date(now.getTime() - 600000).toISOString() });
  rmSync(path.join(store, keyOf(old), 'pr-cache.json'), { force: true });
  const oldTask = (await find({ pullRequest: merged, now })(keyOf(old)));
  assert.equal(oldTask.lifecycle, '종료');
  assert.ok(oldTask.last_activity && new Date(oldTask.last_activity) > new Date(now.getTime() - 86400000), '병합 시각을 활동으로 본다: ' + oldTask.last_activity);
  // 같은 날 등록하고 40일 전에 병합한 기록과 나란히, 캐시 없이 prune 자체의 PR 조회로 고른다
  const older = mk('r5-older', '9-older');
  await imp.importWorktree(older, { store, pullRequest: () => null, now: longAgo });
  git(repo, 'worktree', 'remove', '--force', older);
  for (const k of [keyOf(old), keyOf(older)]) for (const f of ['pr-cache.json', 'seen.json']) rmSync(path.join(store, k, f), { force: true });
  const byBranch = (_cwd, branch) => (branch === '9-older' ? { number: 8, state: 'MERGED', createdAt: new Date(longAgo.getTime() + 3600000).toISOString(), mergedAt: new Date(longAgo.getTime() + 7200000).toISOString() } : merged());
  const pickedKeys = (await ps.prune(store, { days: 30, now: new Date(now.getTime() + 1000), pullRequest: byBranch })).map((x) => x.key);
  assert.ok(pickedKeys.includes(keyOf(older)), '오래전에 병합한 기록은 고른다: ' + pickedKeys);
  assert.ok(!pickedKeys.includes(keyOf(old)), '최근 병합 기록은 고르지 않는다: ' + pickedKeys);
  // PR 을 한 번도 확인하지 못한 기록은 --include-stopped 여도 고르지 않는다
  for (const f of ['pr-cache.json', 'seen.json']) rmSync(path.join(store, keyOf(older), f), { force: true });
  const failing = () => undefined;
  const unknown = (await ps.prune(store, { days: 30, includeStopped: true, now: new Date(now.getTime() + 2000), pullRequest: failing })).map((x) => x.key);
  assert.ok(!unknown.includes(keyOf(older)), 'PR 조회 실패 기록은 고르지 않는다: ' + unknown);
  // 조회에 실패해도 마지막으로 확인한 결과(캐시)를 쓴다
  // (실패는 1분 기억하므로 1분이 지난 뒤에 다시 조회해 성공한다)
  const afterFail = 2000 + PR_CACHE_MS_T + 1000;
  await ps.prune(store, { days: 30, now: new Date(now.getTime() + afterFail), pullRequest: byBranch });
  const kept = (await find({ pullRequest: failing, now: new Date(now.getTime() + afterFail + PR_CACHE_MS_T + 1000) })(keyOf(older)));
  assert.equal(kept.lifecycle, '종료', '실패하면 마지막 확인 결과'); assert.equal(kept.pr_known, true);
  // 2라운드 리뷰: prune 은 만료된 캐시(이번 조회 실패·시간 상한)로는 지우지 않는다. 같은 브랜치에 새 PR 이 생겼을 수 있다
  const staleKeys = (await ps.prune(store, { days: 30, now: new Date(now.getTime() + afterFail + 3 * PR_CACHE_MS_T), pullRequest: failing })).map((x) => x.key);
  assert.ok(!staleKeys.includes(keyOf(older)), '만료된 병합 캐시로는 고르지 않는다: ' + staleKeys);
  const freshKeys = (await ps.prune(store, { days: 30, now: new Date(now.getTime() + afterFail + 5 * PR_CACHE_MS_T), pullRequest: byBranch })).map((x) => x.key);
  assert.ok(freshKeys.includes(keyOf(older)), '조회에 성공하면 고른다: ' + freshKeys);
  // 리뷰 지적: 만료 직전에 본 PR 상태(추정 메모 5초)를 prune 이 재사용하지 않는다. 메모가 만료를 넘으면 캐시를 다시 판정한다
  const edge = now.getTime() + afterFail + 7 * PR_CACHE_MS_T;
  writeFileSync(path.join(store, keyOf(older), 'pr-cache.json'), JSON.stringify({ branch: '9-older', at: new Date(edge - PR_CACHE_MS_T + 1000).toISOString(), pr: byBranch(null, '9-older') }));
  assert.equal(ps.listTasks(store, { now: new Date(edge), pullRequest: failing }).find((x) => x.key === keyOf(older)).lifecycle, '종료', '만료 1초 전에는 병합 캐시로 종료');
  const edgeKeys = (await ps.prune(store, { days: 30, now: new Date(edge + 2000), pullRequest: failing })).map((x) => x.key);
  assert.ok(!edgeKeys.includes(keyOf(older)), '만료된 캐시는 메모가 있어도 쓰지 않는다: ' + edgeKeys);

  // mergedAt 이 null 이면 리뷰 종료는 PR 생성 시각
  const nul = mk('r5-null', '10-null');
  const prAt = new Date(now.getTime() - 7200000).toISOString();
  const nullMerged = () => ({ number: 10, state: 'MERGED', createdAt: prAt, mergedAt: null });
  await imp.importWorktree(nul, { store, pullRequest: nullMerged, now });
  const review = (await find({ pullRequest: nullMerged, now: new Date(now.getTime() + 10000) })(keyOf(nul))).steps.find((s) => s.id === 'review');
  assert.equal(review.state, 'DONE'); assert.equal(review.finished_at, prAt, '1970 년이 아니다');

  // handoff 의 base_branch 가 문자열이 아니어도 목록은 멈추지 않는다
  const bad = mk('r5-bad', '11-bad');
  await imp.importWorktree(bad, { store, pullRequest: () => null, now });
  writeFileSync(path.join(bad, 'tmp/story-handoff.json'), JSON.stringify({ story: { base_branch: { toString: null } }, tasks: [{ branch: '11-bad', base_branch: { toString: null } }] }));
  assert.ok((await find({ pullRequest: () => null, now: new Date(now.getTime() + 20000) })(keyOf(bad))), '목록에 보인다');

  // 같은 경로를 detached HEAD 로 다시 쓰면 이 기록의 worktree 가 아니다
  const det = mk('r5-det', '12-det');
  await imp.importWorktree(det, { store, pullRequest: () => null, now });
  git(repo, 'worktree', 'remove', '--force', det);
  git(repo, 'worktree', 'add', '-q', '--detach', det, 'main');
  mkdirSync(path.join(det, 'tmp'), { recursive: true });
  writeFileSync(path.join(det, 'tmp/current-plan.md'), '## 의도\n\n분리됨\n\n## 범위\n\n1. 가\n');
  const detTask = (await find({ pullRequest: () => null, now: new Date(now.getTime() + 30000) })(keyOf(det)));
  assert.equal(detTask.alive, false); assert.notEqual(detTask.intent, '분리됨');

  // 추적 파일 변경은 미추적 tmp/ 산출물이 많아도 센다
  const dirty = mk('r5-dirty', '13-dirty');
  await imp.importWorktree(dirty, { store, pullRequest: () => null, now });
  writeFileSync(path.join(dirty, 'f'), 'changed');
  for (let i = 0; i < 50; i++) writeFileSync(path.join(dirty, 'tmp', 'out-' + i + '.txt'), 'x');
  assert.match((await find({ pullRequest: () => null, now: new Date(now.getTime() + 40000) })(keyOf(dirty))).phase, /구현 중/);
  // 스테이징한 뒤 작업 파일만 HEAD 내용으로 되돌려도 스테이징된 변경을 센다
  const staged = mk('r5-staged', '13-staged');
  await imp.importWorktree(staged, { store, pullRequest: () => null, now });
  writeFileSync(path.join(staged, 'f'), 'staged'); git(staged, 'add', 'f'); writeFileSync(path.join(staged, 'f'), 'x');
  assert.match((await find({ pullRequest: () => null, now: new Date(now.getTime() + 45000) })(keyOf(staged))).phase, /구현 중/, '스테이징된 변경');
  // 링크 없이 가져온 worktree 에서 show 는 중앙 저장소의 이 worktree 기록을 읽는다(쓰기 명령은 링크가 필요)
  const shown = spawnSync(process.execPath, [cli, 'show', '--json'], { cwd: staged, encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
  assert.equal(shown.status, 0, shown.stderr); assert.equal(JSON.parse(shown.stdout).source, 'imported');
  const wrote = spawnSync(process.execPath, [cli, 'step', 'start', 'r1'], { cwd: staged, encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store } });
  assert.equal(wrote.status, 1, '쓰기 명령은 링크 없이 멈춘다');

  // 예전 형식 기록(Plan·상태 저장)은 worktree 가 사라지면 저장된 Plan 을 보여 준다
  const legacy = mk('r5-legacy', '14-legacy');
  await imp.importWorktree(legacy, { store, pullRequest: () => null, now });
  const ldir = path.join(store, keyOf(legacy));
  const lmeta = JSON.parse(readFileSync(path.join(ldir, 'meta.json'), 'utf8'));
  rmSync(path.join(ldir, 'meta.json'));
  ps.initPlan(ldir, { ...base, intent: '저장된 의도' });
  writeFileSync(path.join(ldir, 'meta.json'), JSON.stringify(lmeta));
  git(repo, 'worktree', 'remove', '--force', legacy);
  const lt = (await find({ pullRequest: () => null, now: new Date(now.getTime() + 50000) })(keyOf(legacy)));
  assert.equal(lt.intent, '저장된 의도'); assert.equal(lt.source, 'imported'); assert.equal(lt.alive, false);
  assert.equal(lt.phase, '저장된 상태(worktree 없음)', '파일 추정 단계와 섞지 않는다');
  // 같은 기록의 PR 이 병합되면 저장된 상태가 아니라 추정 결과로 종료가 된다
  rmSync(path.join(ldir, 'pr-cache.json'), { force: true });
  const lMerged = () => ({ number: 14, state: 'MERGED', createdAt: new Date(now.getTime() - 3600000).toISOString(), mergedAt: new Date(now.getTime() - 60000).toISOString() });
  const lm = (await find({ pullRequest: lMerged, now: new Date(now.getTime() + 60000) })(keyOf(legacy)));
  assert.equal(lm.lifecycle, '종료', '병합된 예전 형식 기록은 종료'); assert.equal(lm.progress.done, lm.progress.total);
}

// gh 가 응답하지 않으면 5초에 끊고 PR 없음으로 본다. 내용이 같고 수정 시각만 바뀐 파일은 변경으로 세지 않는다
if (process.platform !== 'win32') {
  const imp = await import('./lib/plan-status-import.mjs');
  const bin = path.join(temporary, 'slow-gh-bin');
  mkdirSync(bin);
  // SIGTERM 을 무시하는 gh 래퍼도 끊는다
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\ntrap "" TERM\nsleep 30\n', { mode: 0o755 });
  const savedPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + savedPath;
  const started = Date.now();
  let second;
  try {
    assert.equal(await imp.ghPullRequest(temporary, 'x'), undefined, '조회하지 못함');
    const took = Date.now() - started;
    assert.ok(took >= imp.GH_TIMEOUT_MS - 500 && took < imp.GH_TIMEOUT_MS + 5000, 'gh 를 5초에 끊는다: ' + took + 'ms');
    const again = Date.now();
    assert.equal(await imp.ghPullRequest(temporary, 'y'), imp.PR_SKIPPED, '대기 중에는 실패가 아니라 조회 생략');
    second = Date.now() - again;
  } finally { process.env.PATH = savedPath; }
  assert.ok(second < 1000, '시간 초과 뒤 1분 동안은 gh 를 부르지 않는다: ' + second + 'ms');

  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const store = path.join(temporary, 'r6-store');
  const repo = path.join(temporary, 'r6-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'r6-wt');
  git(repo, 'worktree', 'add', '-q', '-b', '15-touch', wt);
  mkdirSync(path.join(wt, 'tmp'), { recursive: true });
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n터치\n\n## 범위\n\n1. 하나\n');
  await imp.importWorktree(wt, { store, pullRequest: () => null });
  const future = new Date(Date.now() + 60000);
  utimesSync(path.join(wt, 'f'), future, future);
  assert.match((await ps.listTasksAsync(store, { pullRequest: () => null, now: new Date(Date.now() + 10000) })).find((x) => x.key === 'r6-repo/r6-wt').phase, /Plan 작성 중/, '수정 시각만 바뀐 파일은 변경이 아니다');
}

// 메인 체크아웃까지 사라져도 마지막으로 확인한 PR 결과를 쓴다
{
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const imp = await import('./lib/plan-status-import.mjs');
  const store = path.join(temporary, 'r7-store');
  const repo = path.join(temporary, 'r7-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const wt = path.join(temporary, 'r7-wt');
  git(repo, 'worktree', 'add', '-q', '-b', '16-gone', wt);
  mkdirSync(path.join(wt, 'tmp'), { recursive: true });
  writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n사라짐\n\n## 범위\n\n1. 하나\n');
  const now = new Date();
  const mergedPr = () => ({ number: 16, state: 'MERGED', createdAt: new Date(now.getTime() - 3600000).toISOString(), mergedAt: new Date(now.getTime() - 60000).toISOString() });
  await imp.importWorktree(wt, { store, pullRequest: mergedPr, now });
  git(repo, 'worktree', 'remove', '--force', wt);
  renameSync(repo, repo + '-moved');
  let called = 0;
  const later = new Date(now.getTime() + 10 * 60000);
  const task = (await ps.listTasksAsync(store, { now: later, pullRequest: () => { called++; return null; } })).find((x) => x.key === 'r7-repo/r7-wt');
  assert.equal(called, 0, '조회할 곳이 없으면 gh 를 부르지 않는다');
  assert.equal(task.lifecycle, '종료'); assert.equal(task.pr_known, true); assert.match(task.phase, /병합됨/);
}

// Task 별 pull_request: 가져온 기록·hook 기록 모두 { number, state, url } 또는 null
{
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const imp = await import('./lib/plan-status-import.mjs');
  const store = path.join(temporary, 'pr-store');
  const repo = path.join(temporary, 'pr-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  const mkWt = (name, branch) => {
    const wt = path.join(temporary, name);
    git(repo, 'worktree', 'add', '-q', '-b', branch, wt);
    mkdirSync(path.join(wt, 'tmp'), { recursive: true });
    writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n' + name + '\n\n## 범위\n\n1. 하나\n');
    return wt;
  };
  const nowT = new Date();
  const prInfo = () => ({ number: 21, state: 'OPEN', url: 'https://example.invalid/o/r/pull/21', createdAt: new Date(nowT.getTime() - 3600000).toISOString(), mergedAt: null });
  const expected = { number: 21, state: 'OPEN', url: 'https://example.invalid/o/r/pull/21' };
  // 가져온 기록
  const w = mkWt('pr-imp-wt', '21-imp');
  await imp.importWorktree(w, { store, pullRequest: () => null, now: nowT });
  const key = 'pr-repo/pr-imp-wt';
  rmSync(path.join(store, key, 'pr-cache.json'), { force: true });
  const hit = (await ps.listTasksAsync(store, { now: new Date(nowT.getTime() + 1000), pullRequest: prInfo })).find((x) => x.key === key);
  assert.deepEqual(hit.pull_request, expected);
  rmSync(path.join(store, key, 'pr-cache.json'), { force: true });
  const none = (await ps.listTasksAsync(store, { now: new Date(nowT.getTime() + 2000), pullRequest: () => undefined })).find((x) => x.key === key);
  assert.equal(none.pull_request, null, 'gh 를 못 쓰면 null');
  // hook 으로 기록한 Task: meta 에 branch·worktree 가 있으면 같은 조회와 캐시를 쓴다
  const nw = mkWt('pr-native-wt', '22-native');
  const nativeDir = path.join(store, 'pr-repo', 'pr-native-wt');
  ps.initPlan(nativeDir, { intent: '네이티브', steps: [{ id: 'a', title: 'a' }] }, nowT);
  const metaFile = path.join(nativeDir, 'meta.json');
  writeFileSync(metaFile, JSON.stringify({ schema_version: 1, branch: '22-native', worktree_path: nw, repo_path: repo }));
  const seenB = [];
  assert.deepEqual((await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: (_c, b) => { seenB.push(b); return prInfo(); } })).pull_request, expected);
  assert.deepEqual(seenB, ['22-native']);
  assert.deepEqual((await ps.analyzeAsync(nativeDir, { now: new Date(nowT.getTime() + 1000), store, pullRequest: () => { throw new Error('캐시를 써야 한다'); } })).pull_request, expected, '1분 안에는 캐시');
  const { branch: _b, ...noBranch } = JSON.parse(readFileSync(metaFile, 'utf8'));
  writeFileSync(metaFile, JSON.stringify(noBranch));
  assert.equal((await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: () => { throw new Error('조회하면 안 된다'); } })).pull_request, null, 'branch 가 없으면 조회하지 않고 null');
  // 조회 실패(gh 비정상 종료)도 1분 기억한다: 5번 분석해도 조회는 1번, 마지막 성공 값은 유지, 1분 뒤에 다시 시도
  const metaOf = (extra) => writeFileSync(metaFile, JSON.stringify({ schema_version: 1, branch: '22-native', worktree_path: nw, repo_path: repo, ...extra }));
  metaOf({});
  rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
  let okCalls = 0;
  await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: () => { okCalls++; return prInfo(); } });
  let failCalls = 0;
  const failing = () => { failCalls++; return undefined; };
  const later = (ms) => new Date(nowT.getTime() + ms);
  let kept = null;
  for (const ms of [61000, 62000, 63000, 64000, 65000]) kept = (await ps.analyzeAsync(nativeDir, { now: later(ms), store, pullRequest: failing })).pull_request;
  assert.equal(failCalls, 1, '실패한 조회는 1분 동안 다시 하지 않는다');
  assert.deepEqual(kept, expected, '실패해도 마지막 성공 값을 유지한다');
  await ps.analyzeAsync(nativeDir, { now: later(61000 + 59000), store, pullRequest: failing });
  assert.equal(failCalls, 1);
  await ps.analyzeAsync(nativeDir, { now: later(61000 + 61000), store, pullRequest: failing });
  assert.equal(failCalls, 2, '1분이 지나면 다시 조회한다');
  // 한 번도 성공하지 못한 기록도 같다(null, pr_known 아님)
  rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
  failCalls = 0;
  for (let i = 0; i < 5; i++) assert.equal((await ps.analyzeAsync(nativeDir, { now: later(200000 + i * 1000), store, pullRequest: failing })).pull_request, null);
  assert.equal(failCalls, 1);
  // 조회 위치가 바뀌면(worktree 가 사라짐) 실패 기억을 쓰지 않는다
  failCalls = 0;
  metaOf({ worktree_path: path.join(temporary, 'pr-gone') });
  await ps.analyzeAsync(nativeDir, { now: later(205000), store, pullRequest: failing });
  assert.equal(failCalls, 1, '다른 조회 위치는 다시 조회한다');
  metaOf({});

  // state 가 OPEN·CLOSED·MERGED 가 아니거나 createdAt 이 없는 응답은 PR 없음(null)
  for (const bad of [{ number: 5, state: 'DRAFT', createdAt: nowT.toISOString() }, { number: 5, state: 'OPEN' }]) {
    rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
    assert.equal((await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: () => bad })).pull_request, null);
  }
  // 쓸 수 없는 응답은 조회 실패로 본다: 직전 성공 값을 지우지 않는다
  rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
  await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: prInfo });
  const badResp = await ps.analyzeAsync(nativeDir, { now: later(61000), store, pullRequest: () => ({ number: 5, state: 'DRAFT', createdAt: nowT.toISOString() }) });
  assert.deepEqual(badResp.pull_request, expected, '잘못된 응답이어도 마지막 성공 값');
  assert.equal(JSON.parse(readFileSync(path.join(nativeDir, 'pr-cache.json'), 'utf8')).pr.number, 21, '캐시의 성공 값을 덮어쓰지 않는다');
  // TUI 의 이슈 번호는 /issues/N 만(pull 주소는 이슈가 아니다)
  {
    const tuiMod = await import('./lib/plan-status-tui.mjs');
    const rowBase = (await ps.listTasksAsync(store, { now: later(400000), pullRequest: () => undefined })).find((x) => x.key === key);
    const mkRow = (url) => ({ ...rowBase, task: { issue_url: url }, pull_request: null });
    const draw = (url) => tuiMod.render([mkRow(url)], tuiMod.initState({ mode: 'table' }), { width: 140, height: 20, color: false, now: later(400000) }).join('\n');
    assert.match(draw('https://example.invalid/o/r/issues/12'), /pr-imp-wt\s+#12/);
    assert.doesNotMatch(draw('https://example.invalid/o/r/pull/12'), /#12/);
    assert.doesNotMatch(draw('https://www.notion.so/ws/Task-abc123def456'), /pr-imp-wt\s+#/);
    // 2라운드 리뷰: 80열에서도 이름을 먼저 줄이고 '#이슈 PR #N' 은 남긴다
    const narrow = tuiMod.render([{ ...mkRow('https://example.invalid/o/r/issues/12'), pull_request: { number: 21, state: 'OPEN', url: null } }], tuiMod.initState({ mode: 'table' }), { width: 80, height: 20, color: false, now: later(400000) }).join('\n');
    assert.match(narrow, /▾ pr-i… PR #21 /, narrow);
    const wider = tuiMod.render([{ ...mkRow('https://example.invalid/o/r/issues/12'), pull_request: { number: 21, state: 'OPEN', url: null } }], tuiMod.initState({ mode: 'table' }), { width: 100, height: 20, color: false, now: later(400000) }).join('\n');
    assert.match(wider, /▾ pr-imp…  #12 PR #21 /, wider);
  }
  // url 이 없는 예전 캐시는 url: null
  writeFileSync(path.join(nativeDir, 'pr-cache.json'), JSON.stringify({ branch: '22-native', at: nowT.toISOString(), pr: { number: 9, state: 'MERGED', createdAt: nowT.toISOString() } }));
  assert.deepEqual((await ps.analyzeAsync(nativeDir, { now: later(1000), store, pullRequest: () => { throw new Error('캐시를 써야 한다'); } })).pull_request, { number: 9, state: 'MERGED', url: null });

  // 리뷰 지적: 같은 경로를 다른 저장소가 다시 쓰면 그 저장소에서 조회하지 않고 기록된 메인 체크아웃에서 조회한다
  {
    const other = path.join(temporary, 'pr-other-repo');
    mkdirSync(other);
    git(other, 'init', '-q', '-b', '22-native');
    git(other, 'config', 'user.email', 't@example.invalid'); git(other, 'config', 'user.name', 't'); git(other, 'config', 'commit.gpgsign', 'false');
    writeFileSync(path.join(other, 'f'), 'x'); git(other, 'add', '.'); git(other, 'commit', '-qm', 'init');
    metaOf({ worktree_path: other });
    rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
    const cwds = [];
    await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: (c) => { cwds.push(c); return prInfo(); } });
    assert.deepEqual(cwds, [repo], '다른 저장소의 worktree 가 아니라 메인 체크아웃에서 조회한다');
    // 메인 체크아웃도 없으면 조회하지 않는다
    metaOf({ worktree_path: other, repo_path: path.join(temporary, 'pr-no-repo') });
    rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
    assert.equal((await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: () => { throw new Error('조회하면 안 된다'); } })).pull_request, null);
    // 가져온 기록도 같다: 같은 브랜치 이름이어도 다른 저장소의 worktree 는 이 기록의 것이 아니다
    git(other, 'checkout', '-q', '-b', '21-imp');
    const impMetaFile = path.join(store, key, 'meta.json');
    const impMeta = JSON.parse(readFileSync(impMetaFile, 'utf8'));
    writeFileSync(impMetaFile, JSON.stringify({ ...impMeta, worktree_path: other }));
    rmSync(path.join(store, key, 'pr-cache.json'), { force: true });
    const impCwds = [];
    const impInfo = await ps.analyzeAsync(path.join(store, key), { now: later(1), store, pullRequest: (c) => { impCwds.push(c); return prInfo(); } });
    assert.equal(impInfo.alive, false);
    assert.deepEqual(impCwds, [impMeta.repo_path]);
    writeFileSync(impMetaFile, JSON.stringify(impMeta));
    metaOf({});
  }
  // 리뷰 지적: 조회 실패를 쓰기 직전에 다시 읽어, 그 사이 다른 프로세스가 쓴 새 성공 값을 덮지 않는다
  {
    const cacheFile = path.join(nativeDir, 'pr-cache.json');
    rmSync(cacheFile, { force: true });
    await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: prInfo });
    const newer = { number: 23, state: 'OPEN', url: 'https://example.invalid/o/r/pull/23', createdAt: nowT.toISOString() };
    const racing = () => { writeFileSync(cacheFile, JSON.stringify({ branch: '22-native', at: later(61000).toISOString(), pr: newer })); return undefined; };
    assert.equal((await ps.analyzeAsync(nativeDir, { now: later(61000), store, pullRequest: racing })).pull_request.number, 23, '다른 프로세스의 새 성공 값을 쓴다');
    const saved = JSON.parse(readFileSync(cacheFile, 'utf8'));
    assert.equal(saved.pr.number, 23); assert.equal(saved.at, later(61000).toISOString()); assert.ok(saved.failed_at, '실패도 기록한다');
    assert.equal((await ps.analyzeAsync(nativeDir, { now: later(62000), store, pullRequest: () => { throw new Error('캐시를 써야 한다'); } })).pull_request.number, 23);
  }
  // 리뷰 지적: 번호·생성 시각이 잘못된 응답은 조회 실패로 보고 직전 성공 값을 지우지 않는다
  for (const bad of [{ state: 'OPEN', createdAt: nowT.toISOString() }, { number: 0, state: 'OPEN', createdAt: nowT.toISOString() }, { number: '5', state: 'OPEN', createdAt: nowT.toISOString() }, { number: 5, state: 'OPEN', createdAt: null }, { number: 5, state: 'OPEN', createdAt: 'x' }, 'PR', 5]) {
    rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
    await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: prInfo });
    assert.deepEqual((await ps.analyzeAsync(nativeDir, { now: later(61000), store, pullRequest: () => bad })).pull_request, expected, JSON.stringify(bad));
    assert.equal(JSON.parse(readFileSync(path.join(nativeDir, 'pr-cache.json'), 'utf8')).pr.number, 21, '성공 캐시를 바꾸지 않는다: ' + JSON.stringify(bad));
  }
  // 리뷰 지적: 조회를 실행하지 않은 Task(전역 대기·시간 상한)는 실패로 기억하지 않아 다음 조회(다른 프로세스 포함)가 바로 조회한다
  {
    const cacheFile = path.join(nativeDir, 'pr-cache.json');
    rmSync(cacheFile, { force: true });
    await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: prInfo });
    assert.deepEqual((await ps.analyzeAsync(nativeDir, { now: later(61000), store, pullRequest: () => imp.PR_SKIPPED })).pull_request, expected);
    assert.equal(JSON.parse(readFileSync(cacheFile, 'utf8')).failed_at, undefined, '생략한 조회는 failed_at 을 남기지 않는다');
    let calls = 0;
    const counting = () => { calls++; return prInfo(); };
    await ps.analyzeAsync(nativeDir, { now: later(62000), store, pullRequest: counting });
    assert.equal(calls, 1, '생략 뒤에는 바로 조회한다');
    // 캐시만 읽는 분석·목록은 조회 함수를 받아도 gh 를 부르지 않는다
    rmSync(cacheFile, { force: true });
    assert.equal(ps.analyze(nativeDir, { now: later(63000), store, pullRequest: counting }).pull_request, null);
    ps.listTasks(store, { now: later(63000), pullRequest: counting });
    assert.equal(calls, 1, 'analyze·listTasks 는 조회하지 않는다');
    // prune 은 hook 으로 기록한 Task 의 PR 을 조회하지 않는다
    rmSync(cacheFile, { force: true });
    const branches = [];
    await ps.prune(store, { now: later(500000), pullRequest: (_c, b) => { branches.push(b); return null; } });
    assert.equal(branches.includes('22-native'), false, 'prune 은 hook Task 의 PR 을 조회하지 않는다');
  }

  // 2라운드 리뷰: 오래된 성공 기록이 더 새로운 성공 기록을 덮지 않는다(다른 프로세스가 방금 쓴 값)
  {
    const cacheFile = path.join(nativeDir, 'pr-cache.json');
    const newer = { number: 23, state: 'OPEN', url: 'https://example.invalid/o/r/pull/23', createdAt: nowT.toISOString() };
    writeFileSync(cacheFile, JSON.stringify({ branch: '22-native', at: later(70000).toISOString(), pr: newer }));
    assert.equal((await ps.analyzeAsync(nativeDir, { now: later(61000), store, pullRequest: prInfo })).pull_request.number, 23, '더 새로운 성공 값을 쓴다');
    assert.equal(JSON.parse(readFileSync(cacheFile, 'utf8')).at, later(70000).toISOString(), '더 새로운 성공 기록을 덮지 않는다');
    assert.deepEqual(readdirSync(nativeDir).filter((n) => n.startsWith('pr-cache') && n !== 'pr-cache.json'), [], '잠금·임시 파일이 남지 않는다');
  }
  // 2라운드 리뷰: worktree 경로가 다른 저장소로 바뀌면 Git 공용 디렉터리 메모(5초)가 남아 있어도 그 경로에서 조회하지 않는다
  {
    const cacheFile = path.join(nativeDir, 'pr-cache.json');
    rmSync(cacheFile, { force: true });
    const cwds = [];
    const recording = (c) => { cwds.push(c); return prInfo(); };
    await ps.analyzeAsync(nativeDir, { now: nowT, store, pullRequest: recording });
    assert.deepEqual(cwds, [nw], '같은 저장소의 worktree 에서 조회한다');
    const moved = nw + '-moved';
    renameSync(nw, moved);
    try {
      mkdirSync(nw);
      git(nw, 'init', '-q', '-b', '22-native');
      cwds.length = 0;
      ps.listTasks(store, { now: later(61000) }); // 추정용 Git 공용 디렉터리 메모(5초)를 남긴다
      const r = await ps.analyzeAsync(nativeDir, { now: later(61000), store, pullRequest: recording });
      assert.deepEqual(cwds, [repo], '조회 직전에 메모 없이 다시 확인해 다른 저장소가 아니라 메인 체크아웃에서 조회한다');
      assert.deepEqual(r.pull_request, expected);
    } finally {
      rmSync(nw, { recursive: true, force: true });
      renameSync(moved, nw);
    }
  }
  // 2라운드 리뷰: PR 을 가장 오래전에 확인한 기록부터 조회해 뒤쪽 기록도 차례가 온다
  {
    const base1 = later(1000000);
    const impDir = path.join(store, key);
    writeFileSync(path.join(impDir, 'pr-cache.json'), JSON.stringify({ branch: '21-imp', at: new Date(base1.getTime() - 120000).toISOString(), pr: null }));
    writeFileSync(path.join(nativeDir, 'pr-cache.json'), JSON.stringify({ branch: '22-native', at: new Date(base1.getTime() - 180000).toISOString(), pr: null }));
    const branches = [];
    const lookups = imp.createPrLookups({ store, concurrency: 1, pullRequest: (_c, b) => { branches.push(b); return prInfo(); } });
    lookups.schedule(ps.prTargets(store, { now: base1 }), base1);
    await lookups.idle();
    assert.deepEqual(branches, ['22-native', '21-imp'], '가장 오래전에 확인한 기록부터');
  }
  // CLI: list --json·show --json 에 pull_request. 가짜 gh 가 셸 스크립트라 Windows 에서는 건너뛴다(조회 함수를 주입하는 검증은 위에서 모든 플랫폼에서 한다)
  if (process.platform !== 'win32') {
    const fakeBin = path.join(temporary, 'pr-fake-gh-bin');
    const prFile = path.join(temporary, 'pr-fake-gh.json');
    mkdirSync(fakeBin);
    writeFileSync(path.join(fakeBin, 'gh'), '#!/bin/sh\ncat "$FAKE_GH_PR"\n', { mode: 0o755 });
    writeFileSync(prFile, JSON.stringify([{ number: 41, state: 'OPEN', url: 'https://example.invalid/o/r/pull/41', createdAt: new Date().toISOString() }]));
    const cliEnv = { ...process.env, PLAN_STATUS_STORE: store, FAKE_GH_PR: prFile, PATH: fakeBin + path.delimiter + path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' };
    const cliJson = (...args) => { const o = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: cliEnv }); assert.equal(o.status, 0, o.stderr); return JSON.parse(o.stdout); };
    rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
    rmSync(path.join(store, key, 'pr-cache.json'), { force: true });
    const cliPr = { number: 41, state: 'OPEN', url: 'https://example.invalid/o/r/pull/41' };
    const listed = cliJson('list', '--json');
    assert.deepEqual(listed.find((x) => x.key === 'pr-repo/pr-native-wt').pull_request, cliPr);
    assert.deepEqual(listed.find((x) => x.key === key).pull_request, cliPr);
    assert.deepEqual(cliJson('show', '--json', '--dir', nativeDir, '--store', store).pull_request, cliPr);
    // 리뷰 지적: 배열이 아닌 응답({})은 조회 실패로 보고 직전 성공 값을 지키고, 빈 배열만 PR 없음이다
    const expire = () => { const c = JSON.parse(readFileSync(path.join(nativeDir, 'pr-cache.json'), 'utf8')); writeFileSync(path.join(nativeDir, 'pr-cache.json'), JSON.stringify({ branch: c.branch, at: new Date(Date.now() - 61000).toISOString(), pr: c.pr })); };
    expire();
    writeFileSync(prFile, '{}');
    assert.deepEqual(cliJson('show', '--json', '--dir', nativeDir, '--store', store).pull_request, cliPr, '{} 는 PR 없음이 아니다');
    assert.equal(JSON.parse(readFileSync(path.join(nativeDir, 'pr-cache.json'), 'utf8')).pr.number, 41);
    expire();
    writeFileSync(prFile, '[]');
    assert.equal(cliJson('show', '--json', '--dir', nativeDir, '--store', store).pull_request, null, '[] 는 PR 없음');
    assert.equal(JSON.parse(readFileSync(path.join(nativeDir, 'pr-cache.json'), 'utf8')).pr, null);
    // 2라운드 리뷰: [null] 처럼 첫 항목이 PR 이 아니면 조회 실패로 보고 직전 성공 값을 지키고, 실패로 1분 기억한다
    writeFileSync(prFile, JSON.stringify([{ number: 41, state: 'OPEN', url: 'https://example.invalid/o/r/pull/41', createdAt: new Date().toISOString() }]));
    expire();
    assert.deepEqual(cliJson('show', '--json', '--dir', nativeDir, '--store', store).pull_request, cliPr);
    expire();
    writeFileSync(prFile, '[null]');
    assert.deepEqual(cliJson('show', '--json', '--dir', nativeDir, '--store', store).pull_request, cliPr, '[null] 은 PR 없음이 아니다');
    assert.deepEqual(cliJson('list', '--json').find((x) => x.key === 'pr-repo/pr-native-wt').pull_request, cliPr);
    const afterNull = JSON.parse(readFileSync(path.join(nativeDir, 'pr-cache.json'), 'utf8'));
    assert.equal(afterNull.pr.number, 41); assert.ok(afterNull.failed_at);
  }

  // 비동기 전환 검증 지적 반영: CLI 상한, prune 의 hook 기록, 실행하지 않은 조회의 30초 기억
  {
    const limStore = path.join(temporary, 'limit-store');
    const lim = Array.from({ length: 3 }, (_, i) => { const dir = path.join(limStore, 'repo', 'wt' + i); mkdirSync(dir, { recursive: true }); return { dir, branch: 'lim' + i, worktree: null, repo, fallback: true }; });
    const startedLim = []; let aborted = 0;
    const hanging = (_c, b, { signal }) => new Promise((resolve) => { startedLim.push(b); signal.addEventListener('abort', () => { aborted++; resolve(imp.PR_SKIPPED); }); });
    const t0 = Date.now();
    await imp.refreshPullRequests(lim, { store: limStore, pullRequest: hanging, now: nowT, concurrency: 1, limitMs: 100 });
    assert.ok(Date.now() - t0 < 3000, '상한이 지나면 돌아온다');
    assert.deepEqual(startedLim, ['lim0'], '상한 뒤 남은 조회는 시작하지 않는다');
    assert.equal(aborted, 1, '진행 중 조회는 중단한다');
    lim.forEach((x) => assert.equal(existsSync(path.join(x.dir, 'pr-cache.json')), false, '중단한 조회는 실패로 기억하지 않는다'));
    // prune 은 hook 기록의 PR 을 조회하지 않는다(조회 함수 호출 기록)
    rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true });
    const pruneCalls = [];
    await ps.prune(store, { now: later(700000), pullRequest: (_c, b) => { pruneCalls.push(b); return null; } });
    assert.equal(pruneCalls.includes('22-native'), false, 'prune 은 hook 기록을 조회하지 않는다');
    // 조회를 실행하지 않은 Task 는 30초 동안 다시 조회하지 않고, 다시 그리게 하지도 않는다(done=false)
    const skipStore = path.join(temporary, 'skip-store');
    const sdir = path.join(skipStore, 'repo', 'wt');
    mkdirSync(sdir, { recursive: true });
    const starget = { dir: sdir, branch: 'skip', worktree: null, repo, fallback: true };
    let skipCalls = 0; const dones = [];
    const skipping = () => { skipCalls++; return imp.PR_SKIPPED; };
    const sl = imp.createPrLookups({ store: skipStore, pullRequest: skipping, concurrency: 1, onSettled: (_t, done) => dones.push(done) });
    assert.equal(sl.schedule([starget], nowT), 1);
    await sl.idle();
    assert.equal(sl.schedule([starget], new Date(nowT.getTime() + 10000)), 0, '30초 안에는 다시 넣지 않는다');
    assert.equal(sl.schedule([starget], new Date(nowT.getTime() + 31000)), 1, '30초 뒤에는 다시 넣는다');
    await sl.idle();
    assert.equal(skipCalls, 2);
    assert.deepEqual(dones, [false, false], '실행하지 않은 조회는 done=false 로 알린다(TUI 가 다시 그리지 않음)');
    assert.equal(existsSync(path.join(sdir, 'pr-cache.json')), false, '파일에 기억하지 않는다');
    // 조회가 끝난 시각을 기록한다
    const slowDir = path.join(skipStore, 'repo', 'slow'); mkdirSync(slowDir, { recursive: true });
    await imp.lookupPullRequest({ dir: slowDir, branch: 'slow', worktree: null, repo, fallback: true }, { now: nowT, store: skipStore, pullRequest: async () => { await new Promise((r) => setTimeout(r, 120)); return prInfo(); } });
    assert.ok(new Date(JSON.parse(readFileSync(path.join(slowDir, 'pr-cache.json'), 'utf8')).at) - nowT >= 100, 'at 은 조회가 끝난 시각');
  }
  // 조회 위치(worktree·메인 체크아웃)가 없는 Task 는 조회 차례가 오지 않는다(조회기가 줄에 넣지 않음)
  {
    const noLocDir = path.join(store, 'pr-repo', 'pr-noloc-wt');
    ps.initPlan(noLocDir, { intent: '조회 위치 없음', steps: [{ id: 'a', title: 'a' }] }, nowT);
    writeFileSync(path.join(noLocDir, 'meta.json'), JSON.stringify({ schema_version: 1, branch: '23-noloc', worktree_path: path.join(temporary, 'pr-gone-wt'), repo_path: path.join(temporary, 'pr-gone-repo') }));
    try {
      const branches = [];
      await ps.listTasksAsync(store, { now: later(2000000), pullRequest: (_c, b) => { branches.push(b); return prInfo(); } });
      assert.equal(branches.includes('23-noloc'), false, '조회 위치가 없으면 조회하지 않는다');
      assert.equal(existsSync(path.join(noLocDir, 'pr-cache.json')), false, '실패로도 기억하지 않는다');
    } finally { rmSync(noLocDir, { recursive: true, force: true }); }
  }
  // 백그라운드 조회기: 동시 실행 상한, 같은 Task 는 진행 중 조회 1건(중복 제거), 끝나면 다음 대상을 시작하고 알린다
  {
    const poolStore = path.join(temporary, 'pool-store');
    const targets = Array.from({ length: 5 }, (_, i) => {
      const dir = path.join(poolStore, 'repo', 'wt' + i);
      mkdirSync(dir, { recursive: true });
      return { dir, branch: 'b' + i, worktree: null, repo, fallback: true };
    });
    const pending = []; const started = []; const settled = [];
    const deferred = (_c, b) => new Promise((resolve) => { started.push(b); pending.push(() => resolve({ number: 100 + Number(b.slice(1)), state: 'OPEN', createdAt: nowT.toISOString() })); });
    const lookups = imp.createPrLookups({ store: poolStore, pullRequest: deferred, concurrency: 2, onSettled: (t) => settled.push(t.branch) });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(lookups.schedule(targets, nowT), 5);
    await tick();
    assert.deepEqual(started, ['b0', 'b1'], '동시 실행은 2건');
    assert.equal(lookups.schedule(targets, nowT), 0, '진행 중·대기 중인 Task 는 다시 넣지 않는다');
    pending.shift()();
    await tick();
    assert.deepEqual(settled, ['b0'], '끝나면 알린다');
    assert.deepEqual(started, ['b0', 'b1', 'b2'], '하나가 끝나면 다음을 시작한다');
    assert.equal(lookups.schedule(targets, nowT), 0, '끝난 Task 는 캐시가 만료 전이라 다시 넣지 않는다');
    while (pending.length || lookups.running) { pending.shift()?.(); await tick(); }
    await lookups.idle();
    assert.deepEqual([...started].sort(), ['b0', 'b1', 'b2', 'b3', 'b4'], 'Task 마다 한 번씩만 조회한다');
    assert.equal(JSON.parse(readFileSync(path.join(targets[4].dir, 'pr-cache.json'), 'utf8')).pr.number, 104);
    // close 는 진행 중 조회를 중단하고 실패로 기억하지 않는다
    const hang = imp.createPrLookups({ store: poolStore, pullRequest: (_c, _b, { signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(imp.PR_SKIPPED))) });
    rmSync(path.join(targets[0].dir, 'pr-cache.json'));
    hang.schedule([targets[0]], nowT);
    await tick();
    hang.close();
    await tick();
    assert.equal(existsSync(path.join(targets[0].dir, 'pr-cache.json')), false, '중단한 조회는 캐시에 쓰지 않는다');
  }
  // 캐시 병합 경쟁: 두 프로세스가 같은 Task 의 pr-cache.json 에 동시에 써도 파일은 항상 완전한 JSON 이고 임시 파일이 남지 않는다(잠금 없이 임시 파일 + rename)
  {
    const { spawn } = await import('node:child_process');
    const raceDir = path.join(store, 'pr-repo', 'race-wt');
    mkdirSync(raceDir, { recursive: true });
    const script = "import * as imp from '" + path.join(root, 'scripts/lib/plan-status-import.mjs').replace(/\\/g, '/') + "'; const [dir, store, repo, parity] = process.argv.slice(1); const base = Date.UTC(2030, 0, 1); for (let i = Number(parity); i < 60; i += 2) { const now = new Date(base + i * 61000); await imp.lookupPullRequest({ dir, branch: 'race', worktree: null, repo, fallback: true }, { now, store, pullRequest: () => (i % 5 === 0 ? undefined : { number: i + 1, state: 'OPEN', createdAt: now.toISOString() }) }); }";
    const runRace = (parity) => new Promise((resolve) => { const child = spawn(process.execPath, ['--input-type=module', '-e', script, raceDir, store, repo, String(parity)]); let err = ''; child.stderr.on('data', (d) => (err += d)); child.on('close', (code) => resolve({ code, err })); });
    let broken = 0; let reading = true;
    const reader = (async () => { while (reading) { try { const text = readFileSync(path.join(raceDir, 'pr-cache.json'), 'utf8'); JSON.parse(text); } catch (e) { if (e.code !== 'ENOENT') broken++; } await new Promise((r) => setImmediate(r)); } })();
    const results = await Promise.all([runRace(0), runRace(1)]);
    reading = false; await reader;
    results.forEach((r) => assert.equal(r.code, 0, r.err));
    assert.equal(broken, 0, '읽는 쪽이 반쯤 쓴 파일을 보지 않는다');
    const final = JSON.parse(readFileSync(path.join(raceDir, 'pr-cache.json'), 'utf8'));
    assert.equal(final.branch, 'race'); assert.ok(Number.isInteger(final.pr.number), '마지막 성공 값이 남는다');
    assert.deepEqual(readdirSync(raceDir).filter((n) => n !== 'pr-cache.json'), [], '임시·잠금 파일이 남지 않는다');
    rmSync(raceDir, { recursive: true, force: true });
  }
  // TUI: --once·파이프 출력은 조회를 기다린 뒤 그리고, 대화형 TUI 의 그리기·키 처리는 조회(지연 Promise)를 기다리지 않고 끝나면 다시 그린다
  {
    const tuiMod = await import('./lib/plan-status-tui.mjs');
    const impDir = path.join(store, key);
    const clear = () => { rmSync(path.join(impDir, 'pr-cache.json'), { force: true }); rmSync(path.join(nativeDir, 'pr-cache.json'), { force: true }); };
    let calls = 0;
    const counting = () => { calls++; return prInfo(); };
    const out = [];
    const pipeOut = { isTTY: false, columns: 120, rows: 30, write: (s) => out.push(s) };
    clear();
    await tuiMod.runTui({ once: true, stdin: { isTTY: false }, stdout: pipeOut, store, pullRequest: counting, now: () => later(4000000) });
    assert.equal(calls, 2, '--once 는 캐시가 빈 Task 를 모두 조회한다');
    assert.match(out.join(''), /PR #21/, '조회 결과로 그린다');
    clear();
    const started = []; const release = [];
    const slow = (_c, b) => new Promise((resolve) => { started.push(b); release.push(() => resolve(prInfo())); });
    const handlers = {}; const frames = [];
    const ttyIn = { isTTY: true, setRawMode() {}, resume() {}, pause() {}, setEncoding() {}, on: (e, f) => { handlers[e] = f; }, removeListener() {} };
    const ttyOut = { isTTY: true, columns: 120, rows: 30, write: (s) => frames.push(s), on() {}, removeListener() {} };
    tuiMod.runTui({ stdin: ttyIn, stdout: ttyOut, store, pullRequest: slow, now: () => later(5000000) });
    try {
      await waitFor(() => started.length >= 2);
      assert.deepEqual([...started].sort(), ['21-imp', '22-native'], '첫 화면을 그린 뒤 백그라운드로 조회를 시작한다');
      assert.doesNotMatch(frames.join(''), /PR #21/, '조회가 끝나기 전에는 캐시로 그린다');
      const drawn = frames.length;
      handlers.data('\x1b[B\x1b[B\x1b[A\x1b[B');
      assert.equal(frames.length, drawn + 1, '키 입력은 조회를 기다리지 않고 바로 다시 그린다');
      await new Promise((resolve) => setTimeout(resolve, 1200));
      assert.equal(started.length, 2, '진행 중인 Task 는 갱신 주기에 다시 조회하지 않는다');
      const before = frames.length;
      release.forEach((f) => f());
      await waitFor(() => /PR #21/.test(frames[frames.length - 1]));
      assert.ok(frames.length > before, '조회가 끝나면 다시 그린다');
      assert.match(frames[frames.length - 1], /PR #21/);
    } finally { handlers.data('q'); }
  }
  // TUI·CLI 를 실제 프로세스로: 느린 gh(3초)가 있어도 대화형 TUI 의 첫 화면·키 처리는 기다리지 않고, CLI list --json 은 결과를 기다려 출력한다.
  // 가짜 gh 가 셸 스크립트라 Windows 에서는 건너뛴다
  if (process.platform !== 'win32') {
    const slowBin = path.join(temporary, 'slow-pr-gh-bin');
    const prFile = path.join(temporary, 'slow-pr-gh.json');
    mkdirSync(slowBin);
    writeFileSync(path.join(slowBin, 'gh'), '#!/bin/sh\nsleep "$FAKE_GH_SLEEP"\ncat "$FAKE_GH_PR"\n', { mode: 0o755 });
    writeFileSync(prFile, JSON.stringify([{ number: 51, state: 'OPEN', url: 'https://example.invalid/o/r/pull/51', createdAt: new Date().toISOString() }]));
    const env = { ...process.env, PLAN_STATUS_STORE: store, FAKE_GH_PR: prFile, FAKE_GH_SLEEP: '3', PATH: slowBin + path.delimiter + path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin' };
    const clear = () => { for (const d of [path.join(store, key), nativeDir]) rmSync(path.join(d, 'pr-cache.json'), { force: true }); };
    clear();
    const script = "import * as tui from '" + path.join(root, 'scripts/lib/plan-status-tui.mjs') + "'; const handlers = {}; const frames = []; const stdin = { isTTY: true, setRawMode() {}, resume() {}, pause() {}, setEncoding() {}, on: (e, f) => { handlers[e] = f; }, removeListener() {} }; const stdout = { isTTY: true, columns: 120, rows: 30, write: (s) => frames.push(s), on() {}, removeListener() {} };"
      + " const t0 = Date.now(); tui.runTui({ stdin, stdout }); const first = Date.now() - t0; const t1 = Date.now(); handlers.data('\\x1b[B'); const key = Date.now() - t1;"
      + " const until = Date.now() + 9000; while (Date.now() < until && !/PR #51/.test(frames[frames.length - 1] || '')) await new Promise((r) => setTimeout(r, 100));"
      + " const redrawn = /PR #51/.test(frames[frames.length - 1] || ''); handlers.data('q'); console.log(JSON.stringify({ first, key, redrawn })); process.exit(0);";
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    const r = JSON.parse(run.stdout.trim().split('\n').pop());
    assert.ok(r.first < 1000, '첫 화면은 gh 를 기다리지 않는다: ' + r.first + 'ms');
    assert.ok(r.key < 1000, '키 처리는 gh 를 기다리지 않는다: ' + r.key + 'ms');
    assert.ok(r.redrawn, '조회가 끝나면 다시 그린다');
    clear();
    const started = Date.now();
    const listed = spawnSync(process.execPath, [cli, 'list', '--json'], { encoding: 'utf8', env: { ...env, FAKE_GH_SLEEP: '1' }, timeout: 30000 });
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(JSON.parse(listed.stdout).find((x) => x.key === 'pr-repo/pr-native-wt').pull_request.number, 51, 'CLI 는 조회 결과를 기다려 출력한다');
    assert.ok(Date.now() - started < 1000 + 4000, 'Task 조회는 병렬로 한다: ' + (Date.now() - started) + 'ms');
  }


  // TUI 의 Task 플랜 화면
  {
    const tuiMod = await import('./lib/plan-status-tui.mjs');
    const plan = await ps.listTasksAsync(store, { now: later(300000), pullRequest: prInfo });
    const st = tuiMod.initState({ mode: 'table' });
    st.pages = [{ kind: 'task', key, cursor: 0, scroll: 0, follow: true }];
    const screen = tuiMod.render(plan, st, { width: 140, height: 40, color: false, now: later(300000) }).join('\n');
    assert.match(screen, /PR {5}#21 OPEN {2}https:\/\/example\.invalid\/o\/r\/pull\/21/);
  }

  // TUI 의 Task 줄
  const tui = await import('./lib/plan-status-tui.mjs');
  const rows = await ps.listTasksAsync(store, { now: new Date(nowT.getTime() + 120000), pullRequest: prInfo });
  assert.match(tui.render(rows, tui.initState({ mode: 'table' }), { width: 140, height: 30, color: false, now: nowT }).join('\n'), /pr-imp-wt\s+PR #21/);
}

// 비동기 전환 AI 리뷰 1라운드 지적 반영
{
  const fsx = await import('node:fs');
  const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  const imp = await import('./lib/plan-status-import.mjs');
  const repo = path.join(temporary, 'ar1-repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid'); git(repo, 'config', 'user.name', 't'); git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(path.join(repo, 'f'), 'x'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'init');
  writeFileSync(path.join(repo, '.git/info/exclude'), 'tmp/\n'); // Plan 산출물이 Git 상태(파일 활동)에 나타나지 않게
  const mk = (name, branch) => {
    const wt = path.join(temporary, name);
    git(repo, 'worktree', 'add', '-q', '-b', branch, wt);
    mkdirSync(path.join(wt, 'tmp'), { recursive: true });
    writeFileSync(path.join(wt, 'tmp/current-plan.md'), '## 의도\n\n' + name + '\n\n## 범위\n\n1. 하나\n');
    return wt;
  };
  const real = new Date();
  const mergedAt = (base) => ({ number: 7, state: 'MERGED', createdAt: new Date(base.getTime() - 7200000).toISOString(), mergedAt: new Date(base.getTime() - 3600000).toISOString() });

  // finding-958280706f35b177: 조회를 기다리는 동안 Plan 산출물이 갱신되면 prune 은 추정 메모를 재사용하지 않고 새 활동으로 판정한다
  {
    const store = path.join(temporary, 'ar1-store-activity');
    const wt = mk('ar1-act', '31-act');
    await imp.importWorktree(wt, { store, pullRequest: () => null, now: real });
    const later = new Date(real.getTime() + 40 * 86400000);
    const plan = path.join(wt, 'tmp/current-plan.md');
    fsx.utimesSync(plan, real, real);
    for (const f of ['pr-cache.json', 'seen.json']) rmSync(path.join(store, 'ar1-repo', 'ar1-act', f), { force: true });
    const touching = () => { const t = new Date(later.getTime() - 86400000); fsx.utimesSync(plan, t, t); return mergedAt(real); };
    const picked = (await ps.prune(store, { days: 30, now: later, pullRequest: touching })).map((x) => x.key);
    assert.deepEqual(picked, [], '조회 중 갱신된 활동으로 판정해 고르지 않는다: ' + picked);
    const again = (await ps.prune(store, { days: 30, now: new Date(later.getTime() + 31 * 86400000), pullRequest: () => mergedAt(real) })).map((x) => x.key);
    assert.deepEqual(again, ['ar1-repo/ar1-act'], '활동이 30일을 넘으면 고른다');
  }
  // finding-8dbb543b871f0ecf: 조회를 기다리는 동안 만료된 병합 캐시로는 고르지 않는다(판정 시각을 조회 뒤에 다시 잡는다)
  {
    const store = path.join(temporary, 'ar1-store-stale');
    const oldWt = mk('ar1-stale', '32-stale');
    const slowWt = mk('ar1-slow', '33-slow');
    const longAgo = new Date(real.getTime() - 40 * 86400000);
    await imp.importWorktree(oldWt, { store, pullRequest: () => null, now: longAgo });
    await imp.importWorktree(slowWt, { store, pullRequest: () => null, now: longAgo });
    git(repo, 'worktree', 'remove', '--force', oldWt);
    const oldDir = path.join(store, 'ar1-repo', 'ar1-stale');
    for (const f of ['seen.json']) rmSync(path.join(oldDir, f), { force: true });
    writeFileSync(path.join(oldDir, 'pr-cache.json'), JSON.stringify({ branch: '32-stale', at: new Date(Date.now() - imp.PR_CACHE_MS + 3000).toISOString(), pr: mergedAt(longAgo) }));
    rmSync(path.join(store, 'ar1-repo', 'ar1-slow', 'pr-cache.json'), { force: true });
    const branches = [];
    const slow = async (_c, b) => { branches.push(b); await new Promise((r) => setTimeout(r, 4000)); return null; };
    const picked = (await ps.prune(store, { days: 30, pullRequest: slow })).map((x) => x.key);
    assert.deepEqual(branches, ['33-slow'], '시작 시점에 만료 전인 캐시는 조회하지 않는다');
    assert.ok(!picked.includes('ar1-repo/ar1-stale'), '조회 대기 중 만료된 캐시로는 고르지 않는다: ' + picked);
  }
  // finding-c0ac5b45f3ddafed: 줄에서 기다린 시간은 성공 기록 시각과 30초 기억에 들어간다(주입 시계)
  {
    const store = path.join(temporary, 'ar1-store-queue');
    const dirs = ['a', 'b', 'c'].map((n) => { const d = path.join(store, 'repo', n); mkdirSync(d, { recursive: true }); return d; });
    const t = (d, b) => ({ dir: d, branch: b, worktree: null, repo, fallback: true });
    let c = 0;
    const base = new Date(Date.UTC(2031, 0, 1));
    const pr = { number: 1, state: 'OPEN', createdAt: base.toISOString() };
    const answers = { qa: () => { c += 50000; return pr; }, qb: () => pr, qc: () => imp.PR_SKIPPED };
    const lookups = imp.createPrLookups({ store, concurrency: 1, clock: () => c, pullRequest: (_c, b) => answers[b]() });
    lookups.schedule([t(dirs[0], 'qa'), t(dirs[1], 'qb'), t(dirs[2], 'qc')].map((x, i) => ({ ...x, i })).sort((x, y) => x.i - y.i), base);
    await lookups.idle();
    const at = (d) => new Date(JSON.parse(readFileSync(path.join(d, 'pr-cache.json'), 'utf8')).at).getTime() - base.getTime();
    assert.equal(at(dirs[0]), 50000, '실행 시간만큼 뒤');
    assert.equal(at(dirs[1]), 50000, '줄에서 기다린 시간도 넣는다');
    assert.equal(lookups.schedule([t(dirs[2], 'qc')], new Date(base.getTime() + 60000)), 0, '30초 기억은 실제로 끝난 시각(50초)부터 센다');
    assert.equal(lookups.schedule([t(dirs[2], 'qc')], new Date(base.getTime() + 81000)), 1);
    await lookups.idle();
  }
  // finding-c898052a2bcbf959: 중앙 저장소 밖 기록은 기존 파일보다 새로운 메모리 결과를 읽는다
  {
    const store = path.join(temporary, 'ar1-store-in');
    const outDir = path.join(temporary, 'ar1-outside', 'repo', 'wt');
    mkdirSync(outDir, { recursive: true }); mkdirSync(store, { recursive: true });
    const base = new Date(Date.UTC(2031, 1, 1));
    writeFileSync(path.join(outDir, 'pr-cache.json'), JSON.stringify({ branch: 'out', at: new Date(base.getTime() - 120000).toISOString(), pr: { number: 3, state: 'OPEN', createdAt: base.toISOString() } }));
    const target = { dir: outDir, branch: 'out', worktree: null, repo, fallback: true };
    await imp.lookupPullRequest(target, { now: base, store, clock: () => 0, pullRequest: () => ({ number: 3, state: 'MERGED', createdAt: base.toISOString(), mergedAt: base.toISOString() }) });
    assert.equal(imp.prState(outDir, 'out', base).pr.state, 'MERGED', '방금 받은 결과가 만료된 파일을 이긴다');
    assert.equal(JSON.parse(readFileSync(path.join(outDir, 'pr-cache.json'), 'utf8')).pr.state, 'OPEN', '밖의 파일은 쓰지 않는다');
    // 새 실패 기억도 재조회 판정에 반영된다
    const later = new Date(base.getTime() + 61000);
    await imp.lookupPullRequest(target, { now: later, store, clock: () => 0, pullRequest: () => undefined });
    assert.equal(imp.prDue(target, new Date(later.getTime() + 1000)), false, '1분 안의 실패 기억');
  }
  // finding-2214e5f45c0cf5c3: 중앙 저장소 안에서 캐시 파일 쓰기에 실패해도 이번 결과를 같은 프로세스의 출력에 쓴다
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const store = path.join(temporary, 'ar1-store-ro');
    const dir = path.join(store, 'repo', 'wt');
    mkdirSync(dir, { recursive: true });
    const base = new Date(Date.UTC(2031, 2, 1));
    writeFileSync(path.join(dir, 'pr-cache.json'), JSON.stringify({ branch: 'ro', at: new Date(base.getTime() - 120000).toISOString(), pr: { number: 4, state: 'OPEN', createdAt: base.toISOString() } }));
    fsx.chmodSync(dir, 0o555);
    try {
      await imp.lookupPullRequest({ dir, branch: 'ro', worktree: null, repo, fallback: true }, { now: base, store, clock: () => 0, pullRequest: () => ({ number: 5, state: 'OPEN', createdAt: base.toISOString() }) });
      assert.equal(imp.prState(dir, 'ro', base).pr.number, 5, '쓰지 못한 결과도 메모리에서 읽는다');
      assert.equal(readdirSync(dir).filter((n) => n !== 'pr-cache.json').length, 0, '임시 파일이 남지 않는다');
    } finally { fsx.chmodSync(dir, 0o755); }
  }
  // finding-95c9d3bef666c24b: 여러 경로의 import 는 PR 을 한 번에 병렬로 조회한다
  {
    const store = path.join(temporary, 'ar1-store-multi');
    const wts = [1, 2, 3, 4].map((i) => mk('ar1-multi' + i, '4' + i + '-multi'));
    let inFlight = 0; let peak = 0;
    const slow = async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 400)); inFlight--; return null; };
    const t0 = Date.now();
    const results = await imp.importWorktrees([...wts, path.join(temporary, 'ar1-none')], { store, pullRequest: slow });
    assert.equal(peak, 4, '동시에 4건 조회한다');
    assert.ok(Date.now() - t0 < 4 * 400, '직렬이 아니다: ' + (Date.now() - t0) + 'ms');
    assert.deepEqual(results.map((r) => !!r.phase), [true, true, true, true, false]);
    assert.ok(results[4].error, '실패한 경로는 error 로 돌려준다');
  }
  // finding-cce4fc596aec0791: 저장소 확인용 git 이 SIGTERM 을 무시해도 중단하면 남지 않는다(SIGKILL)
  if (process.platform !== 'win32') {
    const fakeBin = path.join(temporary, 'ar1-fake-git');
    const pidFile = path.join(temporary, 'ar1-git.pid');
    mkdirSync(fakeBin);
    writeFileSync(path.join(fakeBin, 'git'), '#!/bin/sh\ntrap "" TERM\necho $$ >> "' + pidFile + '"\nwhile :; do sleep 0.1; done\n', { mode: 0o755 });
    const store = path.join(temporary, 'ar1-store-kill');
    const dir = path.join(store, 'repo', 'wt'); mkdirSync(dir, { recursive: true });
    const wt = mk('ar1-kill', '50-kill');
    const savedPath = process.env.PATH;
    process.env.PATH = fakeBin + path.delimiter + savedPath;
    let called = 0;
    try {
      await imp.refreshPullRequests([{ dir, branch: '50-kill', worktree: wt, repo, fallback: true }], { store, limitMs: 500, pullRequest: () => { called++; return null; } });
    } finally { process.env.PATH = savedPath; }
    await new Promise((r) => setTimeout(r, 300));
    const pids = readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
    assert.equal(pids.length, 2);
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/, '중단한 git 이 남지 않는다: ' + pid);
    assert.equal(called, 0);
  }
  // finding-7522fb2053b09c9a: Plan 이 없는 hook 기록(link 만 함)은 PR 조회 대상이 아니다
  {
    const store = path.join(temporary, 'ar1-store-linked');
    const linked = path.join(store, 'repo', 'linked'); mkdirSync(linked, { recursive: true });
    writeFileSync(path.join(linked, 'meta.json'), JSON.stringify({ schema_version: 1, branch: '60-linked', repo_path: repo }));
    const planned = path.join(store, 'repo', 'planned');
    ps.initPlan(planned, { intent: 'p', steps: [{ id: 'a', title: 'a' }] }, real);
    writeFileSync(path.join(planned, 'meta.json'), JSON.stringify({ schema_version: 1, branch: '61-planned', repo_path: repo }));
    assert.deepEqual(ps.prTargets(store).map((t) => t.branch), ['61-planned']);
  }
  // ---- AI 리뷰 2라운드 ----
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
  const cacheOf = (d) => JSON.parse(readFileSync(path.join(d, 'pr-cache.json'), 'utf8'));
  // finding-17c02699999deb4e: 늦게 끝난 조회가 더 늦게 시작한 조회의 결과를 덮지 않는다(시작 시각 기준 병합)
  {
    const store = path.join(temporary, 'ar2-store-order');
    const dir = path.join(store, 'repo', 'wt'); mkdirSync(dir, { recursive: true });
    const target = { dir, branch: 'ord', worktree: null, repo, fallback: true };
    const base = new Date(Date.UTC(2032, 0, 1));
    let c = 0;
    const slow = deferred();
    const a = imp.lookupPullRequest(target, { now: base, store, clock: () => c, pullRequest: () => slow.promise });
    await imp.lookupPullRequest(target, { now: new Date(base.getTime() + 1000), store, clock: () => c, pullRequest: () => ({ number: 2, state: 'OPEN', createdAt: base.toISOString() }) });
    c = 5000; // 먼저 시작한 조회가 나중에 끝난다
    slow.resolve({ number: 1, state: 'MERGED', createdAt: base.toISOString(), mergedAt: base.toISOString() });
    await a;
    assert.equal(cacheOf(dir).pr.number, 2, '더 늦게 시작한 조회의 결과가 남는다');
    assert.equal(cacheOf(dir).started_at, new Date(base.getTime() + 1000).toISOString());
  }
  // finding-e94c5ab0d686fdb4: 한 번의 예약에 같은 기록이 두 번 들어와도 조회는 하나
  {
    const store = path.join(temporary, 'ar2-store-dup');
    const dir = path.join(store, 'repo', 'wt'); mkdirSync(dir, { recursive: true });
    let calls = 0;
    const lookups = imp.createPrLookups({ store, concurrency: 2, pullRequest: () => { calls++; return null; } });
    const t1 = { dir, branch: 'dup', worktree: null, repo, fallback: true };
    assert.equal(lookups.schedule([t1, { ...t1 }]), 1, '같은 dir 은 하나만 넣는다');
    await lookups.idle();
    assert.equal(calls, 1);
  }
  // finding-3d3683a6897edbe6: 메인 체크아웃에서 실패한 기억은 같은 경로에 복구된 worktree 의 조회를 막지 않는다
  {
    const store = path.join(temporary, 'ar2-store-scope');
    const dir = path.join(store, 'repo', 'wt'); mkdirSync(dir, { recursive: true });
    const wtPath = path.join(temporary, 'ar2-scope-wt');
    mkdirSync(wtPath); git(wtPath, 'init', '-q', '-b', 'other'); // 같은 경로를 다른 저장소가 쓴다
    const target = { dir, branch: '70-scope', worktree: wtPath, repo, fallback: true };
    const base = new Date();
    const cwds = [];
    await imp.lookupPullRequest(target, { now: base, store, pullRequest: (cwd) => { cwds.push(cwd); return undefined; } });
    assert.deepEqual(cwds, [repo], '다른 저장소면 메인 체크아웃에서 조회한다');
    assert.equal(cacheOf(dir).failed_cwd, repo, '실제로 gh 를 실행한 위치를 기억한다');
    assert.equal(await imp.lookupPullRequest(target, { now: new Date(base.getTime() + 1000), store, pullRequest: (cwd) => { cwds.push(cwd); return undefined; } }), false, '같은 위치의 1분 안 실패는 다시 조회하지 않는다');
    assert.equal(cwds.length, 1);
    rmSync(wtPath, { recursive: true, force: true });
    git(repo, 'worktree', 'add', '-q', '-b', '70-scope', wtPath); // 원래 worktree 가 같은 경로로 복구된다
    assert.equal(await imp.lookupPullRequest(target, { now: new Date(base.getTime() + 2000), store, pullRequest: (cwd) => { cwds.push(cwd); return null; } }), true, '복구된 worktree 에서 바로 조회한다');
    assert.equal(cwds[1], wtPath);
  }
  // finding-d219c95946a1f970: 저장소 확인 git 을 중단하면 하위 프로세스가 출력 파이프를 물려받아도 바로 끝난다
  if (process.platform !== 'win32') {
    const fakeBin = path.join(temporary, 'ar2-fake-git');
    mkdirSync(fakeBin);
    writeFileSync(path.join(fakeBin, 'git'), '#!/bin/sh\nsleep 3 &\nwhile :; do sleep 0.1; done\n', { mode: 0o755 });
    const store = path.join(temporary, 'ar2-store-pipe');
    const dir = path.join(store, 'repo', 'wt'); mkdirSync(dir, { recursive: true });
    const wt = mk('ar2-pipe', '71-pipe');
    const savedPath = process.env.PATH;
    process.env.PATH = fakeBin + path.delimiter + savedPath;
    const controller = new AbortController();
    const t0 = Date.now();
    let done;
    try {
      const p = imp.lookupPullRequest({ dir, branch: '71-pipe', worktree: wt, repo, fallback: true }, { store, signal: controller.signal, pullRequest: () => null });
      setTimeout(() => controller.abort(), 200);
      done = await p;
    } finally { process.env.PATH = savedPath; }
    assert.equal(done, false);
    assert.ok(Date.now() - t0 < 1500, '파이프 EOF 를 기다리지 않는다: ' + (Date.now() - t0) + 'ms');
  }
  // finding-1df2841992d9cbef: 조회 중에 기록이 교체되면(init 이 source 를 지움) 이전 기록의 결과를 캐시에 쓰지 않는다
  {
    const store = path.join(temporary, 'ar2-store-replace');
    const dir = path.join(store, 'repo', 'wt'); mkdirSync(dir, { recursive: true });
    const meta = { schema_version: 1, source: 'imported', imported_at: real.toISOString(), branch: '72-rep', repo_path: repo };
    writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
    const slow = deferred();
    const p = imp.lookupPullRequest({ dir, branch: '72-rep', worktree: null, repo, fallback: false }, { store, pullRequest: () => slow.promise });
    await new Promise((r) => setTimeout(r, 20));
    const { source: _s, imported_at: _i, ...rest } = meta;
    writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(rest));
    slow.resolve({ number: 3, state: 'MERGED', createdAt: real.toISOString(), mergedAt: real.toISOString() });
    assert.equal(await p, false);
    assert.equal(existsSync(path.join(dir, 'pr-cache.json')), false, '교체된 기록에 이전 조회 결과를 쓰지 않는다');
  }
  // finding-06ccd461aae6ad42: 시계가 뒤로 보정돼 미래 시각이 된 병합 캐시로 prune 이 기록을 고르지 않는다
  {
    const store = path.join(temporary, 'ar2-store-future');
    const longAgo = new Date(real.getTime() - 40 * 86400000);
    const wt = mk('ar2-future', '73-future');
    await imp.importWorktree(wt, { store, pullRequest: () => null, now: longAgo });
    git(repo, 'worktree', 'remove', '--force', wt);
    const kdir = path.join(store, 'ar1-repo', 'ar2-future');
    rmSync(path.join(kdir, 'seen.json'), { force: true });
    writeFileSync(path.join(kdir, 'pr-cache.json'), JSON.stringify({ branch: '73-future', at: new Date(real.getTime() + 30000).toISOString(), pr: mergedAt(longAgo) }));
    const picked = (await ps.prune(store, { days: 30, now: real, pullRequest: () => undefined })).map((x) => x.key);
    assert.deepEqual(picked, [], '미래 시각 캐시는 만료로 본다: ' + picked);
    writeFileSync(path.join(kdir, 'pr-cache.json'), JSON.stringify({ branch: '73-future', at: new Date(real.getTime() - 1000).toISOString(), pr: mergedAt(longAgo) }));
    assert.deepEqual((await ps.prune(store, { days: 30, now: real, pullRequest: () => undefined })).map((x) => x.key), ['ar1-repo/ar2-future'], '만료 전 과거 캐시는 고른다');
  }
}

rmSync(temporary, { recursive: true, force: true });
console.log('plan-status 테스트 통과');
