#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync, realpathSync, rmSync, existsSync } from 'node:fs';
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
  { id: 's2', title: '구현', agent: 'backend', depends_on: ['s1'], est_minutes: 20 },
  { id: 's3', title: '테스트', agent: 'qa', depends_on: ['s2'] },
] };
const copy = (v) => JSON.parse(JSON.stringify(v));
const raises = (fn, pattern) => assert.throws(fn, (e) => e instanceof ps.PlanStatusError && pattern.test(e.message), String(pattern));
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
  assert.deepEqual(ps.analyze(dir, { now: at(60), thresholds: { stallMinutes: 100, longMinutes: 100 } }).attention, [{ step: 's2', flag: 'long' }], 'est_minutes 가 임계값보다 우선한다');
}

// 개정
{
  const dir = fresh();
  ps.initPlan(dir, base, at(0));
  const reorder = copy(base); reorder.steps[2].est_minutes = 45;
  let result = ps.revisePlan(dir, reorder, { reason: '예상 시간 조정', now: at(1) });
  assert.equal(result.plan.approval, 'approved');
  assert.equal(result.plan.revision_info.approved_by, 'auto');
  const added = copy(base); added.steps.push({ id: 's4', title: '마무리', depends_on: ['s3'] });
  result = ps.revisePlan(dir, added, { reason: '마무리 Step 추가', now: at(2) });
  assert.equal(result.plan.approval, 'proposed');
  assert.match(result.change.reasons.join(), /Step 추가: s4/);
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
}

// 동시 갱신: 서로 다른 에이전트 파일은 충돌하지 않고, 같은 개정 번호는 덮어쓰지 않는다
{
  const dir = fresh();
  const two = { intent: 'x', steps: [{ id: 'a', title: 'A', agent: 'one' }, { id: 'b', title: 'B', agent: 'two' }] };
  ps.initPlan(dir, two);
  const script = (id) => "import * as ps from '" + path.join(root, 'scripts/lib/plan-status.mjs') + "'; for (let i=0;i<30;i++) ps.touch(process.argv[1]); ps.transition(process.argv[1], {stepId:'" + id + "', to:'IN_PROGRESS'});";
  const runs = ['a', 'b'].map((id) => spawnSync(process.execPath, ['--input-type=module', '-e', script(id), dir], { encoding: 'utf8' }));
  runs.forEach((r) => assert.equal(r.status, 0, r.stderr));
  assert.equal(ps.mergedSteps(dir).a.state, 'IN_PROGRESS');
  assert.equal(ps.mergedSteps(dir).b.state, 'IN_PROGRESS');
  assert.doesNotThrow(() => JSON.parse(readFileSync(path.join(dir, 'activity.json'))));
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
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
  const first = ps.link(wt, { store });
  assert.equal(first.created, true);
  assert.equal(path.basename(path.dirname(first.dir)), 'repo');
  assert.ok(lstatSync(path.join(wt, 'tmp/plan-status')).isSymbolicLink());
  assert.equal(realpathSync(path.join(wt, 'tmp/plan-status')), realpathSync(first.dir));
  assert.equal(ps.link(wt, { store }).created, false, '다시 실행해도 같은 링크를 유지한다');
  ps.initPlan(path.join(wt, 'tmp/plan-status'), base);
  ps.transition(path.join(wt, 'tmp/plan-status'), { stepId: 's1', to: 'IN_PROGRESS' });
  let listed = ps.listTasks(store);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].lifecycle, '진행');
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
  assert.match(okRun('init', '--file', file), /Plan 등록: r1/);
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
}

// TUI: 렌더·키 입력·전각 폭
{
  const tui = await import('./lib/plan-status-tui.mjs');
  const store = path.join(temporary, 'tui-store');
  const mk = (key, plan) => { const d = path.join(store, key); ps.initPlan(d, plan, at(0)); return d; };
  const a = mk('repo/wt-a', { intent: '의도 A', steps: [{ id: 's1', title: '한글 제목이 긴 분석 단계', agent: 'backend' }, { id: 's2', title: '구현', agent: 'backend', depends_on: ['s1'] }] });
  const b = mk('repo/wt-b', { intent: '의도 B', steps: [{ id: 'x1', title: '끝난 작업', agent: 'main' }] });
  ps.transition(a, { stepId: 's1', to: 'IN_PROGRESS', now: at(0) });
  ps.transition(a, { stepId: 's1', to: 'BLOCKED', type: 'decision', reason: '인증 방식 결정 필요', now: at(1) });
  ps.transition(b, { stepId: 'x1', to: 'IN_PROGRESS', now: at(0) });
  ps.transition(b, { stepId: 'x1', to: 'DONE', now: at(1) });
  const tasks = ps.listTasks(store, { now: at(2) });
  const state = tui.initState();
  let lines = tui.render(tasks, state, { width: 80, height: 24, color: false });
  assert.equal(lines.length, 24);
  for (const line of lines) assert.ok(tui.cellWidth(line) <= 80, '한 줄이 화면 폭을 넘는다: ' + line);
  const text = lines.join('\n');
  assert.match(text, /2개 Task · 주의 필요 1/);
  assert.match(text, /▾ repo\/wt-a {2}r1 .* 0\/2 {2}\[진행\] {2}! 판단 필요/);
  assert.match(text, /■ s1 한글 제목이 긴 분석 단계 {2}\[판단 필요\]/);
  assert.match(text, /▸ repo\/wt-b .* 1\/1 {2}\[종료\]/, '끝난 Task 는 접혀서 시작한다');
  assert.doesNotMatch(text, /x1 끝난 작업/);
  // 키 입력: 아래로 이동해 Step 선택 → 상세에 막힘 사유가 보인다
  let rows = tui.buildRows(tasks, state);
  for (const key of ['down', 'down']) tui.handleKey(state, key, rows);
  lines = tui.render(tasks, state, { width: 80, height: 24, color: false });
  assert.match(lines.join('\n'), /막힘\(decision\): 인증 방식 결정 필요/);
  // 종료된 Task 펼치기: 마지막 Task 로 이동 후 Enter
  tui.handleKey(state, 'G', rows);
  tui.handleKey(state, 'enter', rows);
  rows = tui.buildRows(tasks, state);
  tui.handleKey(state, 'down', rows);
  tui.handleKey(state, 'enter', rows);
  assert.match(tui.render(tasks, state, { width: 80, height: 24, color: false }).join('\n'), /✔ x1 끝난 작업/);
  // ← 는 접기 또는 부모로 이동
  rows = tui.buildRows(tasks, state);
  const stepIndex = rows.findIndex((r) => r.id === 's:repo/wt-a:s1');
  state.cursor = stepIndex;
  tui.handleKey(state, 'left', rows);
  assert.equal(rows[state.cursor].kind, 'agent');
  // 주의 항목만 보기
  tui.handleKey(state, 'a', rows);
  const filtered = tui.render(tasks, state, { width: 80, height: 24, color: false }).join('\n');
  assert.match(filtered, /주의 항목만/);
  assert.doesNotMatch(filtered, /wt-b/);
  assert.equal(tui.handleKey(state, 'q', rows).quit, true);
  assert.deepEqual(tui.parseKeys('\x1b[A\x1b[Bj q'), ['up', 'down', 'j', 'space', 'q']);
  // 색상 코드는 color 옵션일 때만 들어간다
  assert.match(tui.render(tasks, tui.initState(), { width: 80, height: 24, color: true }).join('\n'), /\x1b\[31m/);
  // CLI --once: 파이프로 한 화면 출력
  const once = spawnSync(process.execPath, [cli, 'tui', '--once'], { encoding: 'utf8', env: { ...process.env, PLAN_STATUS_STORE: store, NO_COLOR: '1' } });
  assert.equal(once.status, 0, once.stderr);
  assert.match(once.stdout, /repo\/wt-a/);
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
  ps.initPlan(dir, { ...base, steps: [...base.steps.slice(0, 2).map((s, i) => ({ ...s, verify: '확인', ...(i ? {} : { replaces: [] }) }))] }, at(0));
  ps.transition(dir, { stepId: 's1', to: 'IN_PROGRESS', now: at(0) });
  ps.transition(dir, { stepId: 's1', to: 'BLOCKED', type: 'external', reason: '권한', note: '메모', now: at(1) });
  const revised = copy(base); revised.steps = revised.steps.slice(0, 2); revised.steps.push({ id: 's9', title: '추가', depends_on: ['s2'] });
  ps.revisePlan(dir, revised, { reason: '추가', now: at(2) });
  ps.approveRevision(dir, 2, at(3));
  const planSchema = load('plan.schema.json'); const statusSchema = load('plan-status.schema.json');
  for (const p of ps.loadPlans(dir)) check(p, planSchema, 'plan.r' + p.revision, planSchema.$defs);
  for (const s of ps.readStatuses(dir)) check(s, statusSchema, 'status', statusSchema.$defs);
}

rmSync(temporary, { recursive: true, force: true });
console.log('plan-status 테스트 통과');
