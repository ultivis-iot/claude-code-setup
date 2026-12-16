// Plan 진행 상태 규약의 핵심 로직. 외부 의존성 없음(Node 20+).
// 저장 구조: <store>/<저장소>/<worktree>/{meta.json, plan.rN.json, status/<agent>.json, activity.json}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deriveImported, nativePullRequest, pullRequestRef, prTargetOf, refreshPullRequests } from './plan-status-import.mjs';

export const BLOCK_TYPES = ['decision', 'dependency', 'external', 'error'];
export const DEFAULT_THRESHOLDS = { stallMinutes: 10, longMinutes: 30 };
export const STATE_SYMBOL = { PENDING: '·', IN_PROGRESS: '▶', DONE: '✔', BLOCKED: '■', FAILED: '✖' };
export const FLAG_LABEL = { 'needs-decision': '판단 필요', stalled: '정체', failed: '실패', blocked: '막힘', long: '장시간' };
// 사람 조치가 필요한 플래그(빨간색). 나머지 플래그(정체·장시간)는 주의(노란색).
export const CRITICAL_FLAGS = ['needs-decision', 'failed', 'blocked'];
// Step 한 줄 뒤에 붙는 표시: 경과 분, 시도 횟수, 플래그 라벨
export function stepExtras(step) {
  const extra = [];
  if (step.elapsed_minutes !== null) extra.push(step.elapsed_minutes + '분');
  if (step.attempts) extra.push('시도 ' + step.attempts);
  for (const flag of step.flags) extra.push(FLAG_LABEL[flag]);
  return extra;
}
// 터미널 출력용: Plan·메모·사유에 들어온 C0/C1 제어 문자(터미널 제어 시퀀스)를 공백으로 바꾼다.
export function clean(text) { return String(text).replace(/[\x00-\x1f\x7f-\x9f]/g, ' '); }
// hook 의 touch 가 쓸 수 있는 위치인지: 실제 경로가 중앙 저장소 아래여야 한다(저장소에 커밋된 다른 곳을 가리키는 링크를 따라가지 않음).
export function isInsideStore(dir, store = storeRoot()) {
  try { const root = fs.realpathSync(store); const real = fs.realpathSync(dir); return real.startsWith(root + path.sep); } catch { return false; }
}
const ALLOWED = {
  PENDING: ['IN_PROGRESS', 'BLOCKED'],
  IN_PROGRESS: ['DONE', 'BLOCKED', 'FAILED'],
  BLOCKED: ['IN_PROGRESS'],
  FAILED: ['IN_PROGRESS'],
  DONE: [],
};
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export class PlanStatusError extends Error {}
const fail = (message) => { throw new PlanStatusError(message); };

export function storeRoot(env = process.env) {
  // 상대 경로(--store ./records)는 명령을 실행한 디렉터리 기준 절대 경로로 바꾼다. 링크 대상이 worktree 의 tmp 기준으로 풀리지 않게 한다.
  return path.resolve(env.PLAN_STATUS_STORE || path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'plan-status'));
}

// ---- 파일 입출력 ----
function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(temp, file);
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; fail(file + ' 을(를) 읽을 수 없습니다: ' + error.message); }
}

// 같은 worktree 안의 상태 변경(read-modify-write)을 직렬화한다. 오래된 잠금(10초)은 지운다.
function withLock(dir, fn) {
  fs.mkdirSync(dir, { recursive: true });
  return withLockFile(path.join(dir, '.lock'), fn);
}
function withLockFile(lock, fn) {
  acquireLock(lock);
  try { return fn(); } finally { releaseLock(lock); }
}
function releaseLock(lock) { try { fs.unlinkSync(lock); } catch { /* 이미 없음 */ } }
function acquireLock(lock) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) { fs.unlinkSync(lock); continue; } } catch { /* 다른 프로세스가 방금 풀었음 */ }
      if (Date.now() > deadline) fail(lock + ' 잠금을 5초 안에 얻지 못했습니다');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
}

// ---- 검증 ----
export function validatePlanInput(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ['Plan 은 객체여야 합니다'];
  if (typeof input.intent !== 'string' || !input.intent.trim()) errors.push('intent(의도) 가 비어 있습니다');
  if (input.story !== undefined && typeof input.story !== 'string') errors.push('story 는 문자열이어야 합니다');
  if (input.task !== undefined) {
    if (!input.task || typeof input.task !== 'object' || Array.isArray(input.task)) errors.push('task 는 객체여야 합니다');
    else for (const key of ['title', 'issue_url']) if (input.task[key] !== undefined && typeof input.task[key] !== 'string') errors.push('task.' + key + ' 는 문자열이어야 합니다');
  }
  if (!Array.isArray(input.steps) || input.steps.length === 0) { errors.push('steps 가 비어 있습니다'); return errors; }
  const ids = new Set();
  for (const [index, step] of input.steps.entries()) {
    const label = 'steps[' + index + ']';
    if (!step || typeof step !== 'object') { errors.push(label + ' 은(는) 객체여야 합니다'); continue; }
    if (typeof step.id !== 'string' || !ID_PATTERN.test(step.id)) errors.push(label + '.id 는 영문·숫자·_-만 허용합니다');
    else if (ids.has(step.id)) errors.push(label + '.id 중복: ' + step.id);
    else ids.add(step.id);
    if (typeof step.title !== 'string' || !step.title.trim()) errors.push(label + '.title 이 비어 있습니다');
    if (step.agent !== undefined && !(typeof step.agent === 'string' && step.agent.trim())) errors.push(label + '.agent 는 비어 있지 않은 문자열이어야 합니다');
    if (step.depends_on !== undefined && !(Array.isArray(step.depends_on) && step.depends_on.every((x) => typeof x === 'string'))) errors.push(label + '.depends_on 은 문자열 배열이어야 합니다');
    if (step.replaces !== undefined && !(Array.isArray(step.replaces) && step.replaces.every((x) => typeof x === 'string'))) errors.push(label + '.replaces 는 문자열 배열이어야 합니다');
    for (const key of ['detail', 'verify']) if (step[key] !== undefined && typeof step[key] !== 'string') errors.push(label + '.' + key + ' 는 문자열이어야 합니다');
  }
  for (const step of input.steps) {
    // 자료형이 틀린 depends_on 은 위에서 오류로 모았으니 참조 검사에서는 건너뛴다
    if (!Array.isArray(step?.depends_on)) continue;
    for (const dep of step.depends_on) if (typeof dep === 'string' && !ids.has(dep)) errors.push(step.id + ' 의 depends_on 에 없는 Step: ' + dep);
  }
  if (!errors.length) {
    const visiting = new Set(); const done = new Set();
    const byId = new Map(input.steps.map((s) => [s.id, s]));
    const visit = (id) => {
      if (done.has(id)) return false;
      if (visiting.has(id)) return true;
      visiting.add(id);
      for (const dep of byId.get(id).depends_on || []) if (visit(dep)) return true;
      visiting.delete(id); done.add(id); return false;
    };
    for (const id of ids) if (visit(id)) { errors.push('depends_on 순환 참조가 있습니다'); break; }
  }
  return errors;
}

// ---- 저장 위치 연결 ----
function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout || '').trim() };
}
export function resolveKey(worktree) {
  const list = git(['worktree', 'list', '--porcelain'], worktree);
  const main = list.ok ? list.out.split('\n').find((l) => l.startsWith('worktree '))?.slice(9) : null;
  return { repoPath: main || worktree, key: path.join(path.basename(main || worktree), path.basename(worktree)) };
}
// 중앙 저장소 아래 기록 디렉터리를 만든다. 경로의 각 단계가 이미 있으면 실제 위치가 저장소 아래인지 먼저 확인하고,
// 없으면 한 단계씩 만들어, 저장소 안의 심볼릭 링크를 따라 바깥에 디렉터리를 만들지 않는다.
export function ensureStoreDir(store, key) {
  const root = path.resolve(store);
  fs.mkdirSync(root, { recursive: true });
  const realRoot = fs.realpathSync(root);
  let cur = root;
  for (const part of key.split(/[\\/]/)) {
    if (!part || part === '.' || part === '..') fail('잘못된 기록 위치입니다: ' + key);
    cur = path.join(cur, part);
    try { fs.mkdirSync(cur); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!fs.realpathSync(cur).startsWith(realRoot + path.sep)) fail(cur + ' 이(가) 중앙 저장소 밖을 가리켜 연결하지 않았습니다');
  }
  return cur;
}
// tmp/ 를 무시하지 않는 저장소에서 링크가 미추적 파일로 남아 worktree 삭제(wr)를 막지 않게, 링크 경로만 로컬 제외(info/exclude)에 넣는다.
function excludeLink(worktree) {
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', 'tmp/plan-status'], { cwd: worktree });
  if (ignored.status !== 1) return;
  const where = git(['rev-parse', '--git-path', 'info/exclude'], worktree);
  if (!where.ok || !where.out) return;
  const file = path.resolve(worktree, where.out);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* 없음 */ }
  if (text.split(/\r?\n/).includes('/tmp/plan-status')) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, (text && !text.endsWith('\n') ? '\n' : '') + '/tmp/plan-status\n');
}
export function currentBranch(worktree) { const r = git(['branch', '--show-current'], worktree); return r.ok ? r.out : ''; }
// 기록이 지금 worktree·브랜치의 것인지 확인한다. 저장 키가 <저장소>/<worktree 이름> 이라
// 같은 이름의 다른 worktree 나 같은 경로에 다른 브랜치로 새로 만든 worktree 가 같은 디렉터리를 가리킬 수 있다. 그때는 옮기거나 지우지 않고 멈춘다.
// branch·worktree_path 가 없는 기존 기록, 기록된 worktree 가 사라진 경우(경로 이동)는 그대로 쓴다.
function assertSameWork(dir, meta, { branch, worktree } = {}) {
  if (!meta) return;
  if (worktree && typeof meta.worktree_path === 'string' && meta.worktree_path !== worktree && fs.existsSync(meta.worktree_path)) {
    let same = false;
    try { same = fs.realpathSync(meta.worktree_path) === worktree; } catch { /* 없음 */ }
    if (!same) fail(dir + ' 은(는) 다른 worktree(' + meta.worktree_path + ')의 기록이라 멈췄습니다. 같은 저장소의 같은 이름 worktree 는 기록을 함께 쓸 수 없으니 한쪽 worktree 이름을 바꾸세요');
  }
  if (branch && typeof meta.branch === 'string' && meta.branch && meta.branch !== branch) {
    fail(dir + ' 에 다른 브랜치(' + meta.branch + ')의 기록이 있어 멈췄습니다. 이전 작업의 기록이면 그 디렉터리를 다른 곳으로 옮기거나 지운 뒤 다시 실행하세요(끝난 기록은 wbs prune 으로 정리할 수 있습니다)');
  }
}
// wbs import 의 등록: meta.json 만 쓴다(진행 상태는 읽을 때 계산). 에이전트가 직접 등록한 기록이 있으면 쓰지 않고 false.
// init 과 같은 잠금 안에서 확인하고 써서, 그 사이 직접 등록한 기록을 가져온 기록으로 되돌리지 않는다.
export function registerImported(dir, { repoPath, worktree, branch, now = new Date() }) {
  return withLock(dir, () => {
    const file = path.join(dir, 'meta.json');
    const meta = readJson(file);
    assertSameWork(dir, meta, { branch, worktree });
    if (meta?.source !== 'imported' && currentPlan(dir)) return false;
    atomicWrite(file, { schema_version: 1, source: 'imported', imported_at: now.toISOString(), repo_path: repoPath, worktree_path: worktree, ...(branch ? { branch } : {}), activity_source: 'files', created_at: meta?.created_at || now.toISOString() });
    return true;
  });
}
export function link(worktree, { store = storeRoot() } = {}) {
  worktree = fs.realpathSync(worktree);
  const { repoPath, key } = resolveKey(worktree);
  if (fs.realpathSync(repoPath) === worktree) fail('메인 체크아웃(또는 git worktree 가 아닌 곳)에는 연결하지 않습니다. 작업 worktree 에서 실행하세요: ' + worktree);
  const linkPath = path.join(worktree, 'tmp', 'plan-status');
  // tmp 자체가 심볼릭 링크(저장소에 커밋된 것일 수 있음)면 그 대상 아래에 쓰지 않는다
  try { if (fs.lstatSync(path.dirname(linkPath)).isSymbolicLink()) fail(path.dirname(linkPath) + ' 이(가) 심볼릭 링크라 연결하지 않았습니다'); } catch (error) { if (error instanceof PlanStatusError) throw error; }
  const branch = currentBranch(worktree);
  const dir = ensureStoreDir(store, key);
  withLock(dir, () => {
    const metaFile = path.join(dir, 'meta.json');
    const previousMeta = readJson(metaFile);
    assertSameWork(dir, previousMeta, { branch, worktree });
    atomicWrite(metaFile, { ...(previousMeta || {}), schema_version: 1, repo_path: repoPath, worktree_path: worktree, ...(branch ? { branch } : {}), created_at: previousMeta?.created_at || new Date().toISOString() });
  });
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  excludeLink(worktree);
  const target = fs.realpathSync(dir);
  let existing = null;
  try { existing = fs.lstatSync(linkPath); } catch { /* 없음 */ }
  if (existing) {
    if (existing.isSymbolicLink()) {
      let current = null;
      try { current = fs.realpathSync(linkPath); } catch (error) { if (error.code !== 'ENOENT') throw error; /* 끊어진 링크: 새 대상으로 바꾼다 */ }
      if (current === target) return { dir, linkPath, created: false };
      fs.unlinkSync(linkPath);
    } else if (existing.isDirectory() && fs.readdirSync(linkPath).length === 0) fs.rmdirSync(linkPath);
    else fail(linkPath + ' 에 이미 다른 내용이 있어 연결하지 않았습니다');
  }
  fs.symlinkSync(target, linkPath, 'dir');
  return { dir, linkPath, created: true };
}

// ---- Plan 개정 ----
export function planFiles(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((n) => /^plan\.r(\d+)\.json$/.exec(n)).filter(Boolean).map((m) => ({ revision: Number(m[1]), file: path.join(dir, m[0]) })).sort((a, b) => a.revision - b.revision);
}
// 목록을 읽은 뒤 지워진 개정 파일(init 이 예전 형식의 가져온 기록을 지우는 경우 등)은 건너뛴다
export function loadPlans(dir) { return planFiles(dir).map((p) => readJson(p.file)).filter(Boolean); }
export function currentPlan(dir) {
  const plans = loadPlans(dir).filter((p) => p.approval === 'approved');
  return plans.length ? plans[plans.length - 1] : null;
}
export function supersededIds(dir, current = currentPlan(dir)) { return supersededFrom(loadPlans(dir), current); }
function supersededFrom(plans, current) {
  if (!current) return new Set();
  const active = new Set(current.steps.map((s) => s.id));
  const old = new Set();
  for (const plan of plans) if (plan.approval === 'approved' && plan.revision < current.revision) for (const s of plan.steps) if (!active.has(s.id)) old.add(s.id);
  return old;
}
function normalizeSteps(steps) {
  return steps.map((s) => ({ id: s.id, title: s.title, ...(s.agent ? { agent: s.agent } : {}), depends_on: s.depends_on || [], ...(s.detail ? { detail: s.detail } : {}), ...(s.verify ? { verify: s.verify } : {}), ...(s.replaces?.length ? { replaces: s.replaces } : {}) }));
}
// 임시 파일에 다 쓴 뒤 하드 링크로 공개한다. 하드 링크는 같은 이름이 있으면 실패하므로 기존 개정을 덮어쓰지 않고,
// 조회하는 쪽은 완성된 파일만 본다. 번호 할당과 공개는 호출하는 쪽의 잠금 안에서 한다.
function writeNewRevision(dir, plan) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'plan.r' + plan.revision + '.json');
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(plan, null, 2) + '\n');
  try { fs.linkSync(temp, file); }
  catch (error) { if (error.code === 'EEXIST') fail('개정 ' + plan.revision + ' 이(가) 이미 있습니다. 다시 시도하세요'); throw error; }
  finally { fs.rmSync(temp, { force: true }); }
}
// context { worktree, branch }: 현재 worktree 에서 실행할 때 넘기면 기록이 다른 worktree·브랜치의 것인지 확인한다(link 와 같은 기준)
export function initPlan(dir, input, now = new Date(), context = {}) {
  const errors = validatePlanInput(input);
  if (errors.length) fail('Plan 검증 실패:\n- ' + errors.join('\n- '));
  // import 의 등록(registerImported)과 같은 잠금 안에서 출처를 확인한다
  return withLock(dir, () => initPlanLocked(dir, input, now, context));
}
function initPlanLocked(dir, input, now, context) {
  const meta = readJson(path.join(dir, 'meta.json'));
  assertSameWork(dir, meta, context);
  // wbs import 로 등록한 기록은 등록 정보만 있으므로 source 표시만 지우고 정상 기록으로 시작한다(활동 기준 등 meta 는 남김).
  // 예전 형식(가져올 때 Plan·상태 파일을 쓰던 때)의 파일이 남아 있으면 함께 지운다.
  if (meta?.source === 'imported') {
    if (!isInsideStore(dir)) fail(dir + ' 은(는) 중앙 저장소 밖이라 가져온 기록을 대체하지 않습니다');
    for (const p of planFiles(dir)) fs.rmSync(p.file);
    fs.rmSync(path.join(dir, 'status'), { recursive: true, force: true });
    fs.rmSync(path.join(dir, 'pr-cache.json'), { force: true });
    fs.rmSync(path.join(dir, 'seen.json'), { force: true });
    const { source: _s, imported_at: _i, ...rest } = meta;
    atomicWrite(path.join(dir, 'meta.json'), rest);
  }
  if (planFiles(dir).length) fail('이미 Plan 이 있습니다. 변경은 revise 를 사용하세요');
  const plan = { schema_version: 1, revision: 1, approval: 'approved', created_at: now.toISOString(), intent: input.intent.trim(), ...(input.story?.trim() ? { story: input.story.trim() } : {}), task: input.task || {}, steps: normalizeSteps(input.steps) };
  writeNewRevision(dir, plan);
  return plan;
}
// 순서·의존성·담당 변경이거나 replaces 로 완전히 대응되는 분할만 자동 승인한다. 그 밖(Step 추가·삭제·문구 변경)은 사용자 승인이 필요하다.
export function classifyRevision(previous, nextSteps) {
  const before = new Map(previous.steps.map((s) => [s.id, s]));
  const after = new Map(nextSteps.map((s) => [s.id, s]));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const added = [...after.keys()].filter((id) => !before.has(id));
  const reasons = [];
  for (const [id, step] of after) if (before.has(id) && (before.get(id).title !== step.title || (before.get(id).detail || '') !== (step.detail || '') || (before.get(id).verify || '') !== (step.verify || ''))) reasons.push('문구 변경: ' + id);
  // 분할: 삭제한 Step 하나를 새 Step 2개 이상이 각각 replaces 로 대신한다. 1:1 대체는 문구 변경과 같아서, 병합은 삭제와 같아서 승인이 필요하다.
  const replacers = new Map();
  // 제거된 Step 하나만 대신하는 새 Step 만 센다(중복 참조·여러 Step 을 대신하는 병합 항목은 분할 근거가 아니다)
  for (const id of added) { const r = after.get(id).replaces || []; if (r.length === 1) replacers.set(r[0], [...(replacers.get(r[0]) || []), id]); }
  const isSplit = (id) => removed.includes(id) && (replacers.get(id) || []).length >= 2;
  const unmatchedRemoved = removed.filter((id) => !isSplit(id));
  const unmatchedAdded = added.filter((id) => { const r = after.get(id).replaces || []; return r.length !== 1 || !isSplit(r[0]); });
  if (unmatchedRemoved.length) reasons.push('Step 삭제 또는 1:1 대체: ' + unmatchedRemoved.join(', '));
  if (unmatchedAdded.length) reasons.push('Step 추가 또는 병합: ' + unmatchedAdded.join(', '));
  return { needsApproval: reasons.length > 0, reasons, removed, added };
}
export function revisePlan(dir, input, options = {}) { return withLock(dir, () => revisePlanLocked(dir, input, options)); }
function revisePlanLocked(dir, input, { reason, approved = false, now = new Date() } = {}) {
  if (!reason || !String(reason).trim()) fail('개정 사유(--reason) 가 필요합니다');
  const previous = currentPlan(dir);
  if (!previous) fail('승인된 Plan 이 없습니다. init 을 먼저 실행하세요');
  if (loadPlans(dir).some((p) => p.approval === 'proposed')) fail('승인 대기 중인 개정이 있습니다. approve 하거나 reject 하세요');
  const errors = validatePlanInput(input);
  if (errors.length) fail('Plan 검증 실패:\n- ' + errors.join('\n- '));
  if (input.intent.trim() !== previous.intent) fail('intent(의도) 는 개정할 수 없습니다. 의도가 바뀌면 새 Plan 입니다');
  const steps = normalizeSteps(input.steps);
  const all = loadPlans(dir);
  const retired = supersededIds(dir, previous);
  const clash = steps.find((s) => retired.has(s.id));
  if (clash) fail('폐기된 Step id 는 다시 쓸 수 없습니다: ' + clash.id);
  const change = classifyRevision(previous, steps);
  const auto = !change.needsApproval;
  const plan = { schema_version: 1, revision: all[all.length - 1].revision + 1, approval: auto || approved ? 'approved' : 'proposed', created_at: now.toISOString(), intent: previous.intent, ...(input.story?.trim() || previous.story ? { story: input.story?.trim() || previous.story } : {}), task: previous.task, steps, revision_info: { based_on: previous.revision, reason: String(reason).trim(), reasons: change.reasons, approved_by: auto ? 'auto' : approved ? 'user' : null } };
  writeNewRevision(dir, plan);
  return { plan, change };
}
export function approveRevision(dir, revision, now = new Date()) { return withLock(dir, () => decideRevision(dir, revision, 'approved', now)); }
export function rejectRevision(dir, revision, now = new Date()) { return withLock(dir, () => decideRevision(dir, revision, 'rejected', now)); }
function decideRevision(dir, revision, decision, now) {
  const entry = planFiles(dir).find((p) => p.revision === revision);
  if (!entry) fail('개정 ' + revision + ' 이(가) 없습니다');
  const plan = readJson(entry.file);
  if (plan.approval !== 'proposed') fail('개정 ' + revision + ' 은(는) 승인 대기 상태가 아닙니다');
  plan.approval = decision;
  if (decision === 'approved') { plan.revision_info.approved_by = 'user'; plan.revision_info.approved_at = now.toISOString(); }
  else plan.revision_info.rejected_at = now.toISOString();
  atomicWrite(entry.file, plan);
  return plan;
}

// ---- 상태 ----
// 담당 이름을 파일명으로 일대일 인코딩한다: 영문·숫자·- 는 그대로, 나머지 바이트(_ 포함)는 _XX(16진수).
export function agentFileName(agent) {
  let out = '';
  for (const byte of Buffer.from(String(agent), 'utf8')) {
    const ch = String.fromCharCode(byte);
    out += /[A-Za-z0-9-]/.test(ch) ? ch : '_' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out + '.json';
}
function statusFile(dir, agent) { return path.join(dir, 'status', agentFileName(agent)); }
// 담당 상태 파일을 읽는다. Step id 를 데이터 키로 다루도록 프로토타입 없는 객체로 바꾸고, 다른 담당의 파일이면 멈춘다.
function readOwnStatus(file, owner) {
  const status = readJson(file) || { schema_version: 1, agent_id: owner, steps: {}, events: [] };
  if (status.agent_id !== owner) fail(file + ' 은(는) 다른 담당(' + status.agent_id + ')의 파일입니다');
  status.steps = Object.assign(Object.create(null), status.steps);
  return status;
}
// 같은 Step 의 기록 중 최신을 고른다. 둘 다 순번(seq)이 있으면 순번, 아니면 시각(같으면 순번 있는 쪽).
function isNewer(a, b) {
  if (typeof a.seq === 'number' && typeof b.seq === 'number') return a.seq > b.seq;
  return a.updated_at > b.updated_at || (a.updated_at === b.updated_at && (a.seq || 0) > (b.seq || 0));
}
const nextSeq = (merged) => Object.values(merged).reduce((max, e) => Math.max(max, typeof e.seq === 'number' ? e.seq : 0), 0) + 1;
export function readStatuses(dir) {
  const folder = path.join(dir, 'status');
  let names = [];
  try { names = fs.readdirSync(folder).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => readJson(path.join(folder, n))).filter(Boolean);
}
export function mergedSteps(dir) {
  const merged = Object.create(null);
  for (const status of readStatuses(dir)) for (const [id, entry] of Object.entries(status.steps || {})) {
    if (!merged[id] || isNewer(entry, merged[id])) merged[id] = { ...entry, agent: status.agent_id };
  }
  return merged;
}
export function transition(dir, options) { return withLock(dir, () => transitionLocked(dir, options)); }
function transitionLocked(dir, { stepId, to, agent, type, reason, note, now = new Date() }) {
  const plan = currentPlan(dir);
  if (!plan) fail('승인된 Plan 이 없습니다');
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) fail('현재 개정(r' + plan.revision + ') 에 없는 Step 입니다: ' + stepId);
  const merged = mergedSteps(dir);
  const from = merged[stepId]?.state || 'PENDING';
  if (!ALLOWED[from].includes(to)) fail(stepId + ': ' + from + ' → ' + to + ' 전이는 허용되지 않습니다');
  if (to === 'IN_PROGRESS') {
    const waiting = (step.depends_on || []).filter((d) => (merged[d]?.state || 'PENDING') !== 'DONE');
    if (waiting.length) fail(stepId + ': 선행 Step 이 끝나지 않았습니다 (' + waiting.join(', ') + ')');
  }
  if (to === 'BLOCKED') {
    if (!BLOCK_TYPES.includes(type)) fail('막힘 유형(--type) 은 ' + BLOCK_TYPES.join('/') + ' 중 하나여야 합니다');
    if (!reason || !String(reason).trim()) fail('막힘 사유(--reason) 가 필요합니다');
  }
  const owner = agent || step.agent || 'main';
  const file = statusFile(dir, owner);
  const status = readOwnStatus(file, owner);
  const at = now.toISOString();
  const previous = merged[stepId];
  const entry = { state: to, started_at: previous?.started_at || null, updated_at: at, seq: nextSeq(merged), attempts: previous?.attempts || 0 };
  if (to === 'IN_PROGRESS') {
    // 시작 전에 막혔던 Step(PENDING → BLOCKED → IN_PROGRESS)도 처음 진행할 때 시작 시각을 채운다
    if (from === 'PENDING' || from === 'FAILED' || !entry.started_at) entry.started_at = at;
    if (from === 'FAILED') entry.attempts += 1;
  }
  if (to === 'FAILED') entry.attempts += 1;
  if (to === 'DONE') entry.finished_at = at;
  if (to === 'BLOCKED') entry.blocker = { type, reason: String(reason).trim(), since: at };
  if (note) entry.note = note;
  status.steps[stepId] = entry;
  status.events.push({ at, step: stepId, from, to, ...(to === 'BLOCKED' ? { type, reason: String(reason).trim() } : {}), ...(note ? { note } : {}) });
  atomicWrite(file, status);
  touch(dir, now);
  return entry;
}
// 상태·담당·시각을 바꾸지 않고 메모만 남긴다. 메모는 현재 담당의 파일에 쓰고, --agent 는 이벤트의 작성자(by)로만 남긴다.
// 이벤트는 from 과 to 가 같은 현재 상태로 기록한다.
export function noteStep(dir, options) { return withLock(dir, () => noteStepLocked(dir, options)); }
function noteStepLocked(dir, { stepId, agent, note, now = new Date() }) {
  const plan = currentPlan(dir);
  if (!plan) fail('승인된 Plan 이 없습니다');
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) fail('현재 개정(r' + plan.revision + ') 에 없는 Step 입니다: ' + stepId);
  if (!note || !String(note).trim()) fail('메모(--note) 가 필요합니다');
  const merged = mergedSteps(dir);
  const previous = merged[stepId];
  const owner = previous?.agent || step.agent || 'main';
  const file = statusFile(dir, owner);
  const status = readOwnStatus(file, owner);
  const at = now.toISOString();
  const state = previous?.state || 'PENDING';
  const { agent: _ignored, ...kept } = previous || {};
  status.steps[stepId] = { ...(previous ? kept : { state, started_at: null, attempts: 0, updated_at: at }), seq: nextSeq(merged), note: String(note).trim() };
  status.events.push({ at, step: stepId, from: state, to: state, note: String(note).trim(), ...(agent && agent !== owner ? { by: agent } : {}) });
  atomicWrite(file, status);
  touch(dir, now);
  return status.steps[stepId];
}
export function touch(dir, now = new Date()) { atomicWrite(path.join(dir, 'activity.json'), { last_activity: now.toISOString() }); }

// ---- 활동 기준 ----
// hook: Step 갱신과 touch(Claude Code PostToolUse hook)만 활동으로 본다.
// files: Hook 이 없는 에이전트용. worktree 의 바뀐 파일(추적·미추적, gitignore 제외) 수정 시각과 마지막 커밋 시각도 활동으로 본다.
export const ACTIVITY_SOURCES = ['hook', 'files'];
export function activitySource(dir) { return readJson(path.join(dir, 'meta.json'))?.activity_source || 'hook'; }
export function setActivitySource(dir, source) {
  if (!ACTIVITY_SOURCES.includes(source)) fail('활동 기준은 ' + ACTIVITY_SOURCES.join('/') + ' 중 하나여야 합니다');
  withLock(dir, () => { const file = path.join(dir, 'meta.json'); atomicWrite(file, { schema_version: 1, ...(readJson(file) || {}), activity_source: source }); });
}
const fileActivityCache = new Map();
export function fileActivity(worktree, now = Date.now()) {
  const cached = fileActivityCache.get(worktree);
  if (cached && now - cached.at < 5000) return cached.value;
  let latest = 0;
  const status = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: worktree, encoding: 'utf8' });
  if (status.status === 0) {
    const entries = status.stdout.split('\0');
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.length < 4) continue;
      if (entry[0] === 'R' || entry[0] === 'C') i++; // 이름 변경은 다음 항목이 원래 경로
      if (entry.slice(3).startsWith('tmp/plan-status')) continue; // 기록 자체는 작업 활동이 아니다
      try { latest = Math.max(latest, fs.statSync(path.join(worktree, entry.slice(3))).mtimeMs); } catch { /* 지운 파일 */ }
    }
  }
  const head = spawnSync('git', ['log', '-1', '--format=%ct'], { cwd: worktree, encoding: 'utf8' });
  if (head.status === 0 && head.stdout.trim()) latest = Math.max(latest, Number(head.stdout.trim()) * 1000);
  const value = latest ? new Date(latest).toISOString() : null;
  fileActivityCache.set(worktree, { at: now, value });
  return value;
}

// ---- 분석(진행률·주의 필요) ----
// 임계값: worktree(없으면 메인 체크아웃) 루트의 .plan-status.json { "stall_minutes": n, "long_minutes": n }
export function loadThresholds(dir) {
  const meta = readJson(path.join(dir, 'meta.json')) || {};
  for (const root of [meta.worktree_path, meta.repo_path].filter(Boolean)) {
    let config;
    try { config = JSON.parse(fs.readFileSync(path.join(root, '.plan-status.json'), 'utf8')); } catch { continue; }
    const pick = (v, d) => (typeof v === 'number' && v > 0 ? v : d);
    return { stallMinutes: pick(config?.stall_minutes, DEFAULT_THRESHOLDS.stallMinutes), longMinutes: pick(config?.long_minutes, DEFAULT_THRESHOLDS.longMinutes) };
  }
  return { ...DEFAULT_THRESHOLDS };
}
// 기록 하나의 진행률·주의 필요 항목. 가져온 기록(source: imported)은 저장된 상태 대신 worktree·git·PR 에서 그때그때 추정한다.
// PR 은 캐시(pr-cache.json)만 읽고 gh 를 부르지 않는다. 조회는 refreshPullRequests(CLI)·createPrLookups(TUI)가 따로 한다.
// (options.store: PR 캐시를 쓸 중앙 저장소, options.nativePr: false 면 hook 으로 기록한 Task 의 PR 은 보지 않는다(pull_request: null),
//  options.freshPrOnly: 가져온 기록의 pr_known 을 만료 전(1분) 성공 캐시일 때만 true 로 본다(prune). 캐시는 now 기준으로 매번 다시 판정하고, now 보다 미래 시각의 캐시(시계가 뒤로 보정됨)는 만료로 본다,
//  options.memo: false 면 가져온 기록의 추정 메모(5초)를 쓰지 않고 worktree·git 을 다시 읽는다(prune))
export function analyze(dir, { now = new Date(), thresholds = loadThresholds(dir), store = storeRoot(), nativePr = true, freshPrOnly = false, memo = true } = {}) {
  const meta = readJson(path.join(dir, 'meta.json')) || {};
  if (meta.source === 'imported') {
    const derived = deriveImported(dir, meta, { now, store, memo, ...(freshPrOnly ? { maxFutureMs: 0 } : {}) });
    // 기록된 작업의 worktree 가 아니면(사라졌거나 다른 브랜치가 같은 경로를 씀) 그 경로의 파일 활동을 이 기록의 활동으로 세지 않는다
    const seen = derived.alive ? meta : { ...meta, worktree_path: undefined };
    // 예전 형식(가져올 때 Plan·상태를 저장하던 때)의 기록은 worktree 를 더 읽을 수 없고 PR 도 병합되지 않았으면 저장된 Plan·상태를 보여 준다.
    // PR 이 병합됐으면 추정 결과(모든 Step 완료 = 종료)를 쓴다. 저장된 상태는 가져온 시점의 것이라 병합을 모른다
    const prMerged = derived.merged.review?.state === 'DONE';
    const stored = !derived.alive && !prMerged && currentPlan(dir);
    const storedTouched = stored ? readJson(path.join(dir, 'activity.json'))?.last_activity : null;
    // 저장된 상태를 보여 줄 때 단계 이름은 PR 이 있으면 PR 상태, 없으면 저장된 기록이라는 표시(파일에서 추정한 단계와 섞지 않는다)
    const storedPhase = derived.merged.pr ? derived.phase : '저장된 상태(worktree 없음)';
    const common = { source: 'imported', pr_known: freshPrOnly ? derived.prFresh : derived.prKnown };
    if (stored) return { ...summarize({ plan: stored, plans: loadPlans(dir), merged: mergedSteps(dir), meta: seen, touched: [storedTouched, derived.lastEvent].filter(Boolean).sort().pop() || null, now, thresholds }), ...common, phase: storedPhase, alive: false, pull_request: pullRequestRef(derived.pr) };
    return { ...summarize({ plan: derived.plan, plans: [derived.plan], merged: derived.merged, meta: seen, touched: derived.lastEvent, now, thresholds }), ...common, phase: derived.phase, alive: derived.alive, pull_request: pullRequestRef(derived.pr) };
  }
  const plan = currentPlan(dir);
  if (!plan) return null;
  return { ...summarize({ plan, plans: loadPlans(dir), merged: mergedSteps(dir), meta, touched: readJson(path.join(dir, 'activity.json'))?.last_activity || null, now, thresholds }), pull_request: nativePr ? nativePullRequest(dir, meta, { now }) : null };
}
function summarize({ plan, plans, merged, meta, touched, now, thresholds }) {
  const source = meta.activity_source || 'hook';
  const fromFiles = source === 'files' && meta.worktree_path && fs.existsSync(meta.worktree_path) ? fileActivity(meta.worktree_path, now.getTime()) : null;
  const activity = [touched, fromFiles].filter(Boolean).sort().pop() || null;
  const minutes = (iso) => (iso ? (now - new Date(iso)) / 60000 : null);
  const steps = plan.steps.map((s) => {
    const state = merged[s.id]?.state || 'PENDING';
    const entry = merged[s.id] || {};
    const flags = [];
    const elapsed = state === 'IN_PROGRESS' ? minutes(entry.started_at) : null;
    if (state === 'IN_PROGRESS') {
      const idle = minutes([activity, entry.updated_at].filter(Boolean).sort().pop());
      if (idle !== null && idle > thresholds.stallMinutes) flags.push('stalled');
      if (elapsed !== null && elapsed > thresholds.longMinutes) flags.push('long');
    }
    if (state === 'BLOCKED') flags.push(entry.blocker?.type === 'decision' ? 'needs-decision' : 'blocked');
    if (state === 'FAILED') flags.push('failed');
    const took = entry.started_at ? ((state === 'DONE' ? new Date(entry.finished_at || entry.updated_at) : now) - new Date(entry.started_at)) / 60000 : null;
    return { id: s.id, title: s.title, detail: s.detail || null, verify: s.verify || null, took_minutes: took === null ? null : Math.max(0, Math.round(took)), started_at: entry.started_at || null, finished_at: state === 'DONE' ? entry.finished_at || entry.updated_at : null, failed_at: state === 'FAILED' ? entry.updated_at : null, agent: entry.agent || s.agent || 'main', state, depends_on: s.depends_on, elapsed_minutes: elapsed === null ? null : Math.round(elapsed), attempts: entry.attempts || 0, blocker: entry.blocker || null, note: entry.note || null, flags };
  });
  const done = steps.filter((s) => s.state === 'DONE').length;
  const byAgent = Object.create(null);
  for (const s of steps) { const a = (byAgent[s.agent] ||= { agent: s.agent, done: 0, total: 0 }); a.total++; if (s.state === 'DONE') a.done++; }
  const rank = { 'needs-decision': 0, stalled: 1, failed: 2, blocked: 3, long: 4 };
  const attention = steps.flatMap((s) => s.flags.map((flag) => ({ step: s.id, flag }))).sort((a, b) => rank[a.flag] - rank[b.flag]);
  return { revision: plan.revision, story: plan.story || null, revisions: plans.length, pending_revisions: plans.filter((p) => p.approval === 'proposed').map((p) => p.revision), intent: plan.intent, task: plan.task, progress: { done, total: steps.length, percent: Math.round((done / steps.length) * 100) }, agents: Object.values(byAgent), steps, superseded: [...supersededFrom(plans, plan)], attention, last_activity: activity, activity_source: source };
}

// ---- 정리 ----
// 끝난(또는 worktree 가 지워진 채 멈춘) Task 기록 중 마지막 활동이 days 일보다 오래된 것을 고른다. apply 일 때만 지운다.
// hook 으로 기록한 Task 는 저장된 상태로만 고르므로 PR 을 조회하지 않는다. 가져온 기록은 종료 여부가 PR 병합에서 나오므로 그 PR 만 조회하고(상한 10초),
// 이번 조회 결과나 만료 전(판정 시각 기준 1분) 캐시가 있을 때만 고른다. 조회 실패·상한 때문에 만료된 캐시만 있으면 병합 여부가 바뀌었을 수 있어 고르지 않는다.
// 조회를 기다리는 동안 활동·캐시가 바뀔 수 있어, 조회가 끝난 뒤 판정 시각(now 를 주입하지 않았으면 그때의 현재 시각)을 다시 잡고 추정 메모 없이 다시 읽어 고른다.
// 인자 검사는 바로 던지고, 결과는 Promise 로 돌려준다.
export function prune(store = storeRoot(), { days = 30, includeStopped = false, apply = false, now, pullRequest } = {}) {
  if (!(typeof days === 'number' && days >= 0)) fail('--days 는 0 이상의 숫자여야 합니다');
  return pruneAfterRefresh(store, { days, includeStopped, apply, now, pullRequest });
}
// 기록 디렉터리 삭제(prune·remove 공용). 중앙 저장소 밖이면 지우지 않는다.
// 같은 저장소 안의 숨김 이름(.removing-<무작위>)으로 rename 한 뒤 지운다: rename 이 실패하면(예외) 기록이 그대로 남아 다시 시도할 수 있고,
// rename 뒤에는 기록이 이미 목록에서 빠졌으므로 정리 실패(숨김 잔여물)는 오류로 보지 않는다. 잔여물은 다음 삭제 때 같은 저장소 디렉터리에서 정리한다.
// 부모(저장소 이름) 디렉터리가 비면 함께 지운다
const REMOVING_PREFIX = '.removing-';
function deleteRecord(dir, store) {
  if (!isInsideStore(dir, store)) fail(dir + ' 이(가) 중앙 저장소 밖이라 지우지 않았습니다');
  const parent = path.dirname(dir);
  const hidden = path.join(parent, REMOVING_PREFIX + crypto.randomBytes(6).toString('hex'));
  fs.renameSync(dir, hidden);
  try { fs.rmSync(hidden, { recursive: true, force: true }); } catch { /* 숨김 잔여물: 다음 삭제 때 정리 */ }
  try { for (const e of fs.readdirSync(parent)) if (e.startsWith(REMOVING_PREFIX)) fs.rmSync(path.join(parent, e), { recursive: true, force: true }); } catch { /* 정리 실패는 무시 */ }
  try { if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent); } catch { /* 이미 없음 */ }
}
// 사용자가 고른 Task 기록 삭제. key 는 list 의 key(<저장소>/<worktree 이름>)와 정확히 일치해야 한다(경로 탈출·. 시작 이름은 not_found).
// 진행 중 Task 는 force 가 없으면 지우지 않는다(in_progress). 삭제 중 예외는 error. PR 은 캐시만 읽는다(gh 를 기다리지 않음).
// remove 가 거부한 사유의 표시 문구(CLI·TUI 공용)
export const REMOVE_REASON_LABEL = { not_found: '기록 없음', in_progress: '진행 중', error: '삭제 실패' };
// 요청한 key 의 기록만 찾아(저장소 전체를 분석하지 않음) 추정 메모 없이 삭제 직전 상태를 다시 읽는다. 분석·삭제 중 예외는 그 key 의 거부(error)로 기록하고 계속한다(앞서 지운 결과를 잃지 않음).
// force: 진행 중이어도 모두 지운다. forceKeys: 이 key 만 진행 중이어도 지운다(TUI 가 확인받은 집합. 확인 뒤 새로 진행이 된 Task 는 in_progress 로 거부)
export function removeTasks(store = storeRoot(), keys = [], { force = false, forceKeys = [] } = {}) {
  const removed = []; const refused = [];
  for (const key of keys) {
    try {
      const parts = typeof key === 'string' ? key.split('/') : [];
      const dir = parts.length === 2 && parts.every(isRecordName) ? exactRecordDir(store, parts[0], parts[1]) : null;
      const t = dir ? taskSummary(store, parts[0], parts[1], { nativePr: false, memo: false }, { strict: true }) : null;
      if (!t) { refused.push({ key, reason: 'not_found' }); continue; }
      if (t.lifecycle === '진행' && !force && !forceKeys.includes(key)) { refused.push({ key, reason: 'in_progress' }); continue; }
      deleteRecord(t.dir, store);
      removed.push({ key, lifecycle: t.lifecycle });
    } catch { refused.push({ key, reason: 'error' }); }
  }
  return { removed, refused };
}
async function pruneAfterRefresh(store, { days, includeStopped, apply, now, pullRequest }) {
  await refreshPullRequests(prTargets(store, { now: now || new Date(), nativePr: false }), refreshOptions(store, now, pullRequest));
  const at = now || new Date();
  // 읽지 못한 저장소가 있으면 일부 기록만 정리하지 않고 오류로 멈춘다(목록 표시와 달리 건너뛰지 않음)
  const skipped = [];
  const listed = listTasks(store, { now: at, nativePr: false, freshPrOnly: true, memo: false, onSkip: (p, e) => skipped.push(p + ' (' + (e?.code || e?.message) + ')') });
  if (skipped.length) throw new PlanStatusError('읽을 수 없는 저장소 디렉터리가 있어 정리하지 않았습니다: ' + skipped.join(', '));
  const picked = listed.filter((t) => {
    if (t.source === 'imported' && t.pr_known === false) return false;
    if (!(t.lifecycle === '종료' || (includeStopped && t.lifecycle === '중단'))) return false;
    const last = t.last_activity || (readJson(path.join(t.dir, 'meta.json')) || {}).created_at;
    return last && (at - new Date(last)) / 86400000 > days;
  });
  if (apply) for (const t of picked) deleteRecord(t.dir, store);
  return picked.map((t) => ({ key: t.key, lifecycle: t.lifecycle, last_activity: t.last_activity, dir: t.dir }));
}

// ---- 목록 ----
// 기록 디렉터리 목록(저장소/worktree). . 으로 시작하는 이름(잠금 파일 등)은 기록이 아니다
const isRecordName = (name) => !!name && !name.startsWith('.');
const missing = (error) => error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
// key 의 두 구성 요소를 실제 디렉터리 엔트리 이름과 문자열로 정확히 비교해 찾는다(대소문자를 구분하지 않는 볼륨에서 철자가 다른 key 를 같은 기록으로 보지 않음).
// 없으면(ENOENT·ENOTDIR) null, 그 밖의 오류(권한 등)는 던진다
function exactRecordDir(store, repoName, wtName) {
  const has = (parent, name) => { try { return fs.readdirSync(parent, { withFileTypes: true }).some((e) => e.name === name && e.isDirectory()); } catch (error) { if (missing(error)) return false; throw error; } };
  return has(store, repoName) && has(path.join(store, repoName), wtName) ? path.join(store, repoName, wtName) : null;
}
// onSkip: 읽지 못해 건너뛴 항목(ENOENT·ENOTDIR 이 아닌 오류)을 알린다. 목록은 건너뛰기만 하고, 지우는 쪽(prune)은 이를 드러낸다
function recordEntries(store, onSkip = () => {}) {
  const visible = (d) => d.isDirectory() && isRecordName(d.name);
  let repos = [];
  try { repos = fs.readdirSync(store, { withFileTypes: true }).filter(visible); } catch (error) { if (!missing(error)) onSkip(store, error); return []; }
  // 저장소 디렉터리를 읽는 사이 다른 프로세스가 지웠으면(ENOENT) 그 항목만 건너뛴다
  const children = (repo) => { try { return fs.readdirSync(path.join(store, repo.name), { withFileTypes: true }).filter(visible); } catch (error) { if (!missing(error)) onSkip(path.join(store, repo.name), error); return []; } }; // 사라졌거나(ENOENT) 읽을 수 없는(권한 등) 저장소 디렉터리는 그 항목만 건너뛴다(다른 기록은 정상 출력)
  return repos.flatMap((repo) => children(repo).map((wt) => ({ repo, wt, dir: path.join(store, repo.name, wt.name) })));
}
// 모든 Task 의 요약. PR 은 캐시만 읽는다(gh 를 기다리지 않음). 결과를 기다려 출력하는 CLI 는 listTasksAsync 를 쓴다
export function listTasks(store = storeRoot(), { onSkip, ...options } = {}) {
  const out = [];
  for (const { repo, wt } of recordEntries(store, onSkip)) {
    const t = taskSummary(store, repo.name, wt.name, options);
    if (t) out.push(t);
  }
  return out;
}
// 기록 하나의 요약(list 와 같은 lifecycle 계산). 기록 디렉터리가 아니거나(심볼릭 링크 포함) Plan 이 없으면 null
// strict(remove): ENOENT·ENOTDIR 이 아닌 오류(권한 등)는 던져 그 key 의 error 로 처리한다. 목록은 그 기록만 건너뛴다
function taskSummary(store, repoName, wtName, options = {}, { strict = false } = {}) {
  const dir = path.join(store, repoName, wtName);
  try { if (!fs.lstatSync(path.join(store, repoName)).isDirectory() || !fs.lstatSync(dir).isDirectory()) return null; } catch (error) { if (strict && !missing(error)) throw error; return null; }
  const info = analyze(dir, { store, ...options });
  if (!info) return null;
  const meta = readJson(path.join(dir, 'meta.json')) || {};
  const alive = typeof info.alive === 'boolean' ? info.alive : meta.worktree_path ? fs.existsSync(meta.worktree_path) : true;
  const complete = info.progress.done === info.progress.total;
  return { key: repoName + '/' + wtName, dir, alive, lifecycle: complete ? '종료' : alive ? '진행' : '중단', ...info };
}
// refreshPullRequests 옵션. now 를 주입했으면 경과 시간도 주입 시계 기준(0)으로 재서 기록 시각이 now 에 고정된다(테스트의 가짜 시계)
function refreshOptions(store, now, pullRequest) {
  return { store, ...(now ? { now, clock: () => 0 } : {}), ...(pullRequest ? { pullRequest } : {}) };
}
// PR 조회 대상 목록(gh 는 부르지 않음). 목록에 나오는 기록만 넣는다: 가져온 기록, Plan 이 있는 hook 기록(link 만 한 기록은 빠짐). options.nativePr: false 면 가져온 기록만
export function prTargets(store = storeRoot(), { now = new Date(), nativePr = true } = {}) {
  return recordEntries(store).map(({ dir }) => prTargetOf(dir, { now })).filter((t) => t && (t.fallback === false || (nativePr && !!currentPlan(t.dir))));
}
// CLI 용: PR 을 비동기로 병렬 조회해(전체 상한 10초) 캐시를 갱신한 뒤 목록·분석 결과를 돌려준다
export async function listTasksAsync(store = storeRoot(), { pullRequest, ...options } = {}) {
  await refreshPullRequests(prTargets(store, options), refreshOptions(store, options.now, pullRequest));
  return listTasks(store, options);
}
export async function analyzeAsync(dir, { pullRequest, ...options } = {}) {
  const store = options.store || storeRoot();
  const target = options.nativePr === false && readJson(path.join(dir, 'meta.json'))?.source !== 'imported' ? null : prTargetOf(dir, options.now ? { now: options.now } : {});
  await refreshPullRequests([target], refreshOptions(store, options.now, pullRequest));
  return analyze(dir, options);
}
