// Plan 진행 상태 규약의 핵심 로직. 외부 의존성 없음(Node 20+).
// 저장 구조: <store>/<저장소>/<worktree>/{meta.json, plan.rN.json, status/<agent>.json, activity.json}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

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
  return env.PLAN_STATUS_STORE || path.join(env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'plan-status');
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
  const lock = path.join(dir, '.lock');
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
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* 이미 없음 */ } }
}

// ---- 검증 ----
export function validatePlanInput(input) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return ['Plan 은 객체여야 합니다'];
  if (typeof input.intent !== 'string' || !input.intent.trim()) errors.push('intent(의도) 가 비어 있습니다');
  if (input.story !== undefined && typeof input.story !== 'string') errors.push('story 는 문자열이어야 합니다');
  if (!Array.isArray(input.steps) || input.steps.length === 0) { errors.push('steps 가 비어 있습니다'); return errors; }
  const ids = new Set();
  for (const [index, step] of input.steps.entries()) {
    const label = 'steps[' + index + ']';
    if (!step || typeof step !== 'object') { errors.push(label + ' 은(는) 객체여야 합니다'); continue; }
    if (typeof step.id !== 'string' || !ID_PATTERN.test(step.id)) errors.push(label + '.id 는 영문·숫자·_-만 허용합니다');
    else if (ids.has(step.id)) errors.push(label + '.id 중복: ' + step.id);
    else ids.add(step.id);
    if (typeof step.title !== 'string' || !step.title.trim()) errors.push(label + '.title 이 비어 있습니다');
    if (step.depends_on !== undefined && !(Array.isArray(step.depends_on) && step.depends_on.every((x) => typeof x === 'string'))) errors.push(label + '.depends_on 은 문자열 배열이어야 합니다');
    if (step.replaces !== undefined && !(Array.isArray(step.replaces) && step.replaces.every((x) => typeof x === 'string'))) errors.push(label + '.replaces 는 문자열 배열이어야 합니다');
    for (const key of ['detail', 'verify']) if (step[key] !== undefined && typeof step[key] !== 'string') errors.push(label + '.' + key + ' 는 문자열이어야 합니다');
    if (step.est_minutes !== undefined && !(typeof step.est_minutes === 'number' && step.est_minutes > 0)) errors.push(label + '.est_minutes 는 양수여야 합니다');
  }
  for (const step of input.steps) {
    for (const dep of step?.depends_on || []) if (!ids.has(dep)) errors.push(step.id + ' 의 depends_on 에 없는 Step: ' + dep);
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
export function link(worktree, { store = storeRoot() } = {}) {
  worktree = fs.realpathSync(worktree);
  const { repoPath, key } = resolveKey(worktree);
  if (fs.realpathSync(repoPath) === worktree) fail('메인 체크아웃(또는 git worktree 가 아닌 곳)에는 연결하지 않습니다. 작업 worktree 에서 실행하세요: ' + worktree);
  const dir = path.join(store, key);
  fs.mkdirSync(dir, { recursive: true });
  const metaFile = path.join(dir, 'meta.json');
  const previousMeta = readJson(metaFile) || {};
  atomicWrite(metaFile, { ...previousMeta, schema_version: 1, repo_path: repoPath, worktree_path: worktree, created_at: previousMeta.created_at || new Date().toISOString() });
  const linkPath = path.join(worktree, 'tmp', 'plan-status');
  // tmp 자체가 심볼릭 링크(저장소에 커밋된 것일 수 있음)면 그 대상 아래에 쓰지 않는다
  try { if (fs.lstatSync(path.dirname(linkPath)).isSymbolicLink()) fail(path.dirname(linkPath) + ' 이(가) 심볼릭 링크라 연결하지 않았습니다'); } catch (error) { if (error instanceof PlanStatusError) throw error; }
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  let existing = null;
  try { existing = fs.lstatSync(linkPath); } catch { /* 없음 */ }
  if (existing) {
    if (existing.isSymbolicLink() && fs.realpathSync(linkPath) === fs.realpathSync(dir)) return { dir, linkPath, created: false };
    if (existing.isSymbolicLink()) fs.unlinkSync(linkPath);
    else if (existing.isDirectory() && fs.readdirSync(linkPath).length === 0) fs.rmdirSync(linkPath);
    else fail(linkPath + ' 에 이미 다른 내용이 있어 연결하지 않았습니다');
  }
  fs.symlinkSync(dir, linkPath, 'dir');
  return { dir, linkPath, created: true };
}

// ---- Plan 개정 ----
export function planFiles(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.map((n) => /^plan\.r(\d+)\.json$/.exec(n)).filter(Boolean).map((m) => ({ revision: Number(m[1]), file: path.join(dir, m[0]) })).sort((a, b) => a.revision - b.revision);
}
export function loadPlans(dir) { return planFiles(dir).map((p) => readJson(p.file)); }
export function currentPlan(dir) {
  const plans = loadPlans(dir).filter((p) => p.approval === 'approved');
  return plans.length ? plans[plans.length - 1] : null;
}
export function supersededIds(dir, current = currentPlan(dir)) {
  if (!current) return new Set();
  const active = new Set(current.steps.map((s) => s.id));
  const old = new Set();
  for (const plan of loadPlans(dir)) if (plan.approval === 'approved' && plan.revision < current.revision) for (const s of plan.steps) if (!active.has(s.id)) old.add(s.id);
  return old;
}
function normalizeSteps(steps) {
  return steps.map((s) => ({ id: s.id, title: s.title, ...(s.agent ? { agent: s.agent } : {}), depends_on: s.depends_on || [], ...(s.est_minutes ? { est_minutes: s.est_minutes } : {}), ...(s.detail ? { detail: s.detail } : {}), ...(s.verify ? { verify: s.verify } : {}), ...(s.replaces?.length ? { replaces: s.replaces } : {}) }));
}
function writeNewRevision(dir, plan) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'plan.r' + plan.revision + '.json');
  try { fs.writeFileSync(file, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' }); }
  catch (error) { if (error.code === 'EEXIST') fail('개정 ' + plan.revision + ' 이(가) 이미 있습니다. 다시 시도하세요'); throw error; }
}
export function initPlan(dir, input, now = new Date()) {
  const errors = validatePlanInput(input);
  if (errors.length) fail('Plan 검증 실패:\n- ' + errors.join('\n- '));
  if (planFiles(dir).length) fail('이미 Plan 이 있습니다. 변경은 revise 를 사용하세요');
  const plan = { schema_version: 1, revision: 1, approval: 'approved', created_at: now.toISOString(), intent: input.intent.trim(), ...(input.story?.trim() ? { story: input.story.trim() } : {}), task: input.task || {}, steps: normalizeSteps(input.steps) };
  writeNewRevision(dir, plan);
  return plan;
}
// 순서·의존성·예상시간 변경이거나 replaces 로 완전히 대응되는 분할만 자동 승인한다. 그 밖(Step 추가·삭제·문구 변경)은 사용자 승인이 필요하다.
export function classifyRevision(previous, nextSteps) {
  const before = new Map(previous.steps.map((s) => [s.id, s]));
  const after = new Map(nextSteps.map((s) => [s.id, s]));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  const added = [...after.keys()].filter((id) => !before.has(id));
  const reasons = [];
  for (const [id, step] of after) if (before.has(id) && (before.get(id).title !== step.title || (before.get(id).detail || '') !== (step.detail || '') || (before.get(id).verify || '') !== (step.verify || ''))) reasons.push('문구 변경: ' + id);
  // 분할: 삭제한 Step 하나를 새 Step 2개 이상이 각각 replaces 로 대신한다. 1:1 대체는 문구 변경과 같아서, 병합은 삭제와 같아서 승인이 필요하다.
  const replacers = new Map();
  for (const id of added) for (const r of after.get(id).replaces || []) replacers.set(r, [...(replacers.get(r) || []), id]);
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
function statusFile(dir, agent) { return path.join(dir, 'status', agent.replace(/[^A-Za-z0-9_.-]/g, '_') + '.json'); }
export function readStatuses(dir) {
  const folder = path.join(dir, 'status');
  let names = [];
  try { names = fs.readdirSync(folder).filter((n) => n.endsWith('.json')); } catch { return []; }
  return names.map((n) => readJson(path.join(folder, n))).filter(Boolean);
}
export function mergedSteps(dir) {
  const merged = {};
  for (const status of readStatuses(dir)) for (const [id, entry] of Object.entries(status.steps || {})) {
    if (!merged[id] || entry.updated_at > merged[id].updated_at) merged[id] = { ...entry, agent: status.agent_id };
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
  const status = readJson(file) || { schema_version: 1, agent_id: owner, steps: {}, events: [] };
  const at = now.toISOString();
  const previous = merged[stepId];
  const entry = { state: to, started_at: previous?.started_at || null, updated_at: at, attempts: previous?.attempts || 0 };
  if (to === 'IN_PROGRESS') {
    if (from === 'PENDING' || from === 'FAILED') entry.started_at = at;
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
  const previous = mergedSteps(dir)[stepId];
  const owner = previous?.agent || step.agent || 'main';
  const file = statusFile(dir, owner);
  const status = readJson(file) || { schema_version: 1, agent_id: owner, steps: {}, events: [] };
  const at = now.toISOString();
  const state = previous?.state || 'PENDING';
  const { agent: _ignored, ...kept } = previous || {};
  status.steps[stepId] = { ...(previous ? kept : { state, started_at: null, attempts: 0, updated_at: at }), note: String(note).trim() };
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
// (실제 ÷ 예상) 소요 시간 비율의 중앙값. 예상을 적고 끝난 Step 이 2개 미만이면 1, 0.1~10 으로 제한한다.
export function estimateRatio(steps) {
  const r = steps.filter((s) => s.state === 'DONE' && s.est_minutes && s.started_at && s.finished_at).map((s) => (new Date(s.finished_at) - new Date(s.started_at)) / 60000 / s.est_minutes).sort((a, b) => a - b);
  if (r.length < 2) return 1;
  const mid = Math.floor(r.length / 2);
  return Math.min(10, Math.max(0.1, r.length % 2 ? r[mid] : (r[mid - 1] + r[mid]) / 2));
}
export function analyze(dir, { now = new Date(), thresholds = loadThresholds(dir) } = {}) {
  const plan = currentPlan(dir);
  if (!plan) return null;
  const merged = mergedSteps(dir);
  const meta = readJson(path.join(dir, 'meta.json')) || {};
  const source = meta.activity_source || 'hook';
  const touched = readJson(path.join(dir, 'activity.json'))?.last_activity || null;
  const fromFiles = source === 'files' && meta.worktree_path && fs.existsSync(meta.worktree_path) ? fileActivity(meta.worktree_path, now.getTime()) : null;
  const activity = [touched, fromFiles].filter(Boolean).sort().pop() || null;
  const minutes = (iso) => (iso ? (now - new Date(iso)) / 60000 : null);
  // 에이전트는 예상을 길게 잡는 경향이 있어, 예상을 적고 끝난 Step 이 2개 이상이면 (실제 ÷ 예상) 중앙값으로 장시간 기준을 보정한다
  const ratio = estimateRatio(plan.steps.map((s) => { const e = merged[s.id] || {}; return { state: e.state, est_minutes: s.est_minutes, started_at: e.started_at, finished_at: e.finished_at || e.updated_at }; }));
  const steps = plan.steps.map((s) => {
    const state = merged[s.id]?.state || 'PENDING';
    const entry = merged[s.id] || {};
    const flags = [];
    const elapsed = state === 'IN_PROGRESS' ? minutes(entry.started_at) : null;
    if (state === 'IN_PROGRESS') {
      const idle = minutes([activity, entry.updated_at].filter(Boolean).sort().pop());
      if (idle !== null && idle > thresholds.stallMinutes) flags.push('stalled');
      if (elapsed !== null && elapsed > (s.est_minutes ? s.est_minutes * ratio : thresholds.longMinutes)) flags.push('long');
    }
    if (state === 'BLOCKED') flags.push(entry.blocker?.type === 'decision' ? 'needs-decision' : 'blocked');
    if (state === 'FAILED') flags.push('failed');
    const took = entry.started_at ? ((state === 'DONE' ? new Date(entry.finished_at || entry.updated_at) : now) - new Date(entry.started_at)) / 60000 : null;
    return { id: s.id, title: s.title, detail: s.detail || null, verify: s.verify || null, took_minutes: took === null ? null : Math.max(0, Math.round(took)), started_at: entry.started_at || null, finished_at: state === 'DONE' ? entry.finished_at || entry.updated_at : null, failed_at: state === 'FAILED' ? entry.updated_at : null, agent: entry.agent || s.agent || 'main', state, depends_on: s.depends_on, est_minutes: s.est_minutes || null, elapsed_minutes: elapsed === null ? null : Math.round(elapsed), attempts: entry.attempts || 0, blocker: entry.blocker || null, note: entry.note || null, flags };
  });
  const done = steps.filter((s) => s.state === 'DONE').length;
  const byAgent = {};
  for (const s of steps) { const a = (byAgent[s.agent] ||= { agent: s.agent, done: 0, total: 0 }); a.total++; if (s.state === 'DONE') a.done++; }
  const rank = { 'needs-decision': 0, stalled: 1, failed: 2, blocked: 3, long: 4 };
  const attention = steps.flatMap((s) => s.flags.map((flag) => ({ step: s.id, flag }))).sort((a, b) => rank[a.flag] - rank[b.flag]);
  const plans = loadPlans(dir);
  return { revision: plan.revision, story: plan.story || null, revisions: plans.length, pending_revisions: plans.filter((p) => p.approval === 'proposed').map((p) => p.revision), intent: plan.intent, task: plan.task, progress: { done, total: steps.length, percent: Math.round((done / steps.length) * 100) }, agents: Object.values(byAgent), steps, superseded: [...supersededIds(dir, plan)], attention, last_activity: activity, activity_source: source };
}

// ---- 정리 ----
// 끝난(또는 worktree 가 지워진 채 멈춘) Task 기록 중 마지막 활동이 days 일보다 오래된 것을 고른다. apply 일 때만 지운다.
export function prune(store = storeRoot(), { days = 30, includeStopped = false, apply = false, now = new Date() } = {}) {
  if (!(typeof days === 'number' && days >= 0)) fail('--days 는 0 이상의 숫자여야 합니다');
  const picked = listTasks(store, { now }).filter((t) => {
    if (!(t.lifecycle === '종료' || (includeStopped && t.lifecycle === '중단'))) return false;
    const last = t.last_activity || (readJson(path.join(t.dir, 'meta.json')) || {}).created_at;
    return last && (now - new Date(last)) / 86400000 > days;
  });
  if (apply) for (const t of picked) {
    if (!isInsideStore(t.dir, store)) fail(t.dir + ' 이(가) 중앙 저장소 밖이라 지우지 않았습니다');
    fs.rmSync(t.dir, { recursive: true, force: true });
    const parent = path.dirname(t.dir);
    try { if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent); } catch { /* 이미 없음 */ }
  }
  return picked.map((t) => ({ key: t.key, lifecycle: t.lifecycle, last_activity: t.last_activity, dir: t.dir }));
}

// ---- 목록 ----
export function listTasks(store = storeRoot(), options = {}) {
  const out = [];
  let repos = [];
  try { repos = fs.readdirSync(store, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return out; }
  for (const repo of repos) {
    for (const wt of fs.readdirSync(path.join(store, repo.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const dir = path.join(store, repo.name, wt.name);
      const info = analyze(dir, options);
      if (!info) continue;
      const meta = readJson(path.join(dir, 'meta.json')) || {};
      const alive = meta.worktree_path ? fs.existsSync(meta.worktree_path) : true;
      const complete = info.progress.done === info.progress.total;
      out.push({ key: repo.name + '/' + wt.name, dir, alive, lifecycle: complete ? '종료' : alive ? '진행' : '중단', ...info });
    }
  }
  return out;
}
