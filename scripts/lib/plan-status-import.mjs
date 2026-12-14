// plan-status 가져오기: wbs 기록 없이 이미 진행 중인 worktree 를 등록하고, 진행 상태는 읽을 때마다 파일·git·PR 로 추정한다.
// import 는 등록 정보(meta.json, source: 'imported')만 쓰고 Plan·상태 파일은 쓰지 않는다. 사람이 요청할 때만 실행한다(wbs import).
// 목록·show·TUI 는 가져온 기록을 만나면 deriveImported 로 Plan 문서·커밋·검증 스냅샷·PR 상태에서 Step 목록과 상태를 메모리에서 만든다.
// worktree 에는 아무것도 쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as ps from './plan-status.mjs';

const MAX_RANGE_STEPS = 8;
export const PR_CACHE_MS = 60000; // PR 조회(gh) 결과를 기록 디렉터리의 pr-cache.json 에 1분 둔다
const DERIVE_MEMO_MS = 5000; // 같은 프로세스(TUI 1초 갱신)에서 git 조회를 5초에 한 번으로 줄인다
export const GH_TIMEOUT_MS = 5000; // gh 가 응답하지 않아도 목록·TUI 가 오래 멈추지 않게 PR 조회를 5초에 끊는다
export const PR_LIST_BUDGET_MS = 10000; // 목록 한 번(listTasks)에서 PR 조회를 새로 시작하는 시간 상한. 넘으면 남은 Task 는 캐시만 쓴다
// 조회를 실행하지 않음(전역 대기·시간 상한·조회 위치 없음). 실패가 아니라서 실패 기억(failed_at)을 남기지 않는다
export const PR_SKIPPED = Symbol('pr-skipped');
const run = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); return r.status === 0 ? (r.stdout || '').trim() : null; };
const exitCode = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: 'ignore' }).status;
const validDate = (v) => { if (typeof v !== 'string' || !v) return null; const d = new Date(v); return Number.isFinite(d.getTime()) ? d : null; };
const mtime = (file) => { try { return fs.statSync(file).mtime; } catch { return null; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// Plan 문서의 "## 의도" 첫 문단과 "## 범위" 항목(번호 목록, 없으면 글머리표)
export function parsePlanDoc(doc) {
  const sections = doc.split(/^## /m);
  const section = (name) => { const s = sections.find((x) => x.startsWith(name)); return s ? s.split('\n').slice(1).join('\n').trim() : ''; };
  const intent = (section('의도').split(/\n\s*\n/)[0] || '').replace(/\s*\n\s*/g, ' ').trim();
  const lines = section('범위').split('\n');
  let items = lines.filter((l) => /^\d+\.\s/.test(l)).map((l) => l.replace(/^\d+\.\s*/, ''));
  if (!items.length) items = lines.filter((l) => /^[-*]\s/.test(l)).map((l) => l.replace(/^[-*]\s*/, ''));
  return { intent, ranges: items.slice(0, MAX_RANGE_STEPS) };
}

// 기본 PR 조회: 브랜치의 가장 최근 PR, PR 이 없으면(빈 배열) null, 조회하지 못했으면(gh 없음·실패·시간 초과·배열이 아닌 응답·첫 항목이 쓸 수 있는 PR 이 아님) undefined.
// 시간 초과는 SIGKILL 로 끊고(SIGTERM 을 무시하는 gh 래퍼 대비), 그 뒤 1분 동안은 gh 를 부르지 않고 PR_SKIPPED 를 돌려준다(기록이 많아도 한 번만 기다린다).
let ghDownUntil = 0;
export function ghPullRequest(cwd, branch) {
  if (Date.now() < ghDownUntil) return PR_SKIPPED;
  const r = spawnSync('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,state,url,createdAt,mergedAt'], { cwd, encoding: 'utf8', timeout: GH_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  if (r.error?.code === 'ETIMEDOUT' || r.signal) { ghDownUntil = Date.now() + PR_CACHE_MS; return undefined; }
  if (r.status !== 0) return undefined;
  let list;
  try { list = JSON.parse(r.stdout); } catch { return undefined; }
  if (!Array.isArray(list)) return undefined;
  if (!list.length) return null;
  return usablePullRequest(list[0]) ? list[0] : undefined; // [null] 등은 PR 없음이 아니라 조회 실패
}

// 등록: 기록 디렉터리에 meta.json 만 쓴다. 다시 실행하면 등록 정보만 갱신한다.
export function importWorktree(worktree, { store = ps.storeRoot(), now = new Date(), pullRequest = ghPullRequest } = {}) {
  worktree = fs.realpathSync(worktree);
  const { repoPath, key } = ps.resolveKey(worktree);
  if (fs.realpathSync(repoPath) === worktree) return { worktree, skipped: '메인 체크아웃(또는 git worktree 가 아닌 곳)' };
  if (!fs.existsSync(path.join(worktree, 'tmp', 'current-plan.md'))) return { worktree, skipped: 'tmp/current-plan.md 없음' };
  // 저장소별 디렉터리는 중앙 저장소 안에서만 만든다(밖을 가리키는 링크면 멈춘다)
  let parent;
  try { parent = ps.ensureStoreDir(store, path.dirname(key)); }
  catch (error) { if (error instanceof ps.PlanStatusError) return { worktree, key, skipped: '기록 위치가 중앙 저장소 밖을 가리킴' }; throw error; }
  const dir = path.join(parent, path.basename(key));
  if (fs.existsSync(dir) && !ps.isInsideStore(dir, store)) return { worktree, key, skipped: '기록 위치가 중앙 저장소 밖을 가리킴' };
  // 다른 브랜치·다른 worktree 의 기록이면 오류로 멈춘다(registerImported)
  if (!ps.registerImported(dir, { repoPath, worktree, branch: ps.currentBranch(worktree), now })) return { worktree, key, skipped: '에이전트가 직접 등록한 기록이 있음' };
  return { worktree, key, phase: ps.analyze(dir, { now, store, pullRequest }).phase };
}

// PR 조회 결과를 1분 캐시한다. 캐시 파일은 중앙 저장소 안일 때만 쓰고, 읽기·쓰기 실패는 무시한다.
// 조회하지 못하면(undefined·예외·쓸 수 없는 응답) 실패를 failed_at 으로 1분 기억하고 마지막으로 확인한 결과를 쓴다. 확인한 적도 없으면 known: false 다.
// 조회를 실행하지 않았으면(조회 위치 없음, PR_SKIPPED, deadline 을 넘김, budget 소진, confirm 이 false) 실패로 기억하지 않는다.
// budget 은 gh 를 실제로 부를 때만 줄인다(조회 위치 없음·confirm 실패·PR_SKIPPED 는 차감하지 않음). deadline 은 실제 시계(Date.now()) 기준이다.
// fresh: 이번에 조회에 성공했거나 만료 전 성공 캐시를 쓴 결과(prune 이 삭제 판단에 쓴다). skipped: 조회 차례가 오지 않아 생략했다(deadline·budget).
const PR_STATES = ['OPEN', 'CLOSED', 'MERGED'];
// 캐시에 둘 수 있는 PR: 양의 정수 번호, 알려진 상태, 유효한 생성 시각 문자열
function usablePullRequest(pr) {
  return !!pr && typeof pr === 'object' && Number.isInteger(pr.number) && pr.number > 0 && PR_STATES.includes(pr.state) && !!validDate(pr.createdAt);
}
function writeCache(file, value) {
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  try { fs.writeFileSync(temp, JSON.stringify(value) + '\n'); fs.renameSync(temp, file); }
  catch { try { fs.rmSync(temp, { force: true }); } catch { /* 무시 */ } }
}
// 캐시 파일 옆 잠금(O_EXCL 생성) 안에서 읽기-병합-쓰기를 해 다른 프로세스가 그사이 쓴 값을 덮지 않는다.
// 잠금은 짧게(최대 0.5초) 기다리고, 2초보다 오래된 잠금은 남은 것으로 보고 지운다. 잠금을 얻지 못하면 쓰지 않고 null.
const LOCK_WAIT_MS = 500;
const LOCK_STALE_MS = 2000;
function withCacheLock(file, fn) {
  const lock = file + '.lock';
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; }
    catch (error) {
      if (error.code !== 'EEXIST') return null;
      // 확인·삭제가 실패해도(방금 풀림, 디렉터리·끊어진 링크라 지울 수 없음, 권한 없음) 아래 시간 검사와 대기를 거쳐 0.5초 상한을 지킨다
      let removed = false;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) { fs.unlinkSync(lock); removed = true; } } catch { /* 시간 검사로 넘어간다 */ }
      if (Date.now() > until) return null;
      if (!removed) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* 이미 없음 */ } }
}
const time = (iso) => validDate(iso)?.getTime() ?? -Infinity;
// 다른 프로세스가 방금 쓴 기록인지: at 보다 늦지만 1분 이상 미래는 아님(시계가 되돌려졌거나 깨진 미래 시각은 새 기록으로 보지 않는다)
const newerThan = (iso, at) => time(iso) >= time(at) && time(iso) - time(at) < PR_CACHE_MS;
// 이 브랜치의 마지막 성공 기록: { at, pr }(pr 은 쓸 수 있는 PR 또는 null)
const successOf = (cached, branch) => (cached && cached.branch === branch && validDate(cached.at) && (cached.pr === null || cached.pr === undefined || usablePullRequest(cached.pr)) ? { at: cached.at, pr: cached.pr || null } : null);
// 성공 기록 병합: 더 새로운 성공(at)이 이미 있으면 쓰지 않는다. 더 새로운 실패 기억은 남긴다
function mergeSuccess(latest, { branch, at, pr }) {
  const prev = successOf(latest, branch);
  if (prev && newerThan(prev.at, at)) return null;
  const sameBranch = latest && latest.branch === branch;
  const failed = sameBranch && newerThan(latest.failed_at, at) && latest.failed_at !== at ? { failed_at: latest.failed_at, failed_cwd: latest.failed_cwd } : {};
  return { branch, at, pr, ...failed };
}
// 실패 기록 병합: 이 브랜치의 성공 기록은 그대로 두고, 더 새로운 실패 기억이 있으면 쓰지 않는다
function mergeFailure(latest, { branch, failedAt, cwd }) {
  const sameBranch = latest && latest.branch === branch;
  if (sameBranch && newerThan(latest.failed_at, failedAt)) return null;
  return { branch, ...(successOf(latest, branch) || {}), failed_at: failedAt, failed_cwd: cwd };
}
// 기록의 마지막 PR 확인 시각(성공·실패 중 늦은 것, ms). 없으면 0. listTasks 가 오래된 Task 부터 조회하는 데 쓴다
export function prCheckedAt(dir) {
  const c = readJson(path.join(dir, 'pr-cache.json'));
  return c && typeof c === 'object' ? Math.max(0, time(c.at), time(c.failed_at)) : 0;
}
function cachedPullRequest(dir, { cwd, confirm, branch, now, store, pullRequest, deadline, budget }) {
  const file = path.join(dir, 'pr-cache.json');
  const cached = readJson(file);
  const last = successOf(cached, branch);
  const lastOf = (s, extra = {}) => ({ ...(s ? { pr: s.pr, known: true } : { pr: null, known: false }), fresh: false, ...extra });
  const age = last ? now - new Date(last.at) : NaN;
  if (age >= 0 && age < PR_CACHE_MS) return { pr: last.pr, known: true, fresh: true };
  // 조회 실패도 브랜치·조회 위치별로 1분 기억해 gh 가 계속 실패해도(remote 없음·인증 만료) TUI 갱신마다 다시 부르지 않는다
  const failedAge = cached && cached.branch === branch && cached.failed_cwd === cwd && validDate(cached.failed_at) ? now - new Date(cached.failed_at) : NaN;
  if (failedAge >= 0 && failedAge < PR_CACHE_MS) return lastOf(last);
  // 조회할 곳(worktree·메인 체크아웃)이 없으면 gh 를 부르지 않고 마지막으로 확인한 결과만 쓴다(조회 한도도 쓰지 않는다)
  if (!cwd) return lastOf(last);
  // 목록 한 번의 조회 시간 상한·조회 건수를 넘겼으면 조회하지 않는다(실패로 기억하지 않음)
  if (typeof deadline === 'number' && Date.now() >= deadline) return lastOf(last, { skipped: true });
  if (budget && budget.left <= 0) return lastOf(last, { skipped: true });
  // 조회 직전에 조회 위치가 아직 이 기록의 저장소인지 메모 없이 다시 확인한다(같은 경로를 다른 저장소가 다시 쓴 경우)
  if (confirm && !confirm()) return lastOf(last);
  if (budget) budget.left--;
  let pr;
  try { pr = pullRequest(cwd, branch); } catch { pr = undefined; }
  if (pr === PR_SKIPPED) { if (budget) budget.left++; return lastOf(last); } // gh 를 실행하지 않았으면 한도를 돌려준다
  // 쓸 수 없는 응답(번호·상태·생성 시각이 잘못됨)은 PR 없음이 아니라 조회 실패로 본다(직전 성공 값을 지우지 않는다)
  if (pr !== null && pr !== undefined && !usablePullRequest(pr)) pr = undefined;
  const inside = ps.isInsideStore(dir, store);
  if (pr === undefined) {
    if (!inside) return lastOf(last);
    // 잠금 안에서 다시 읽어 그사이 다른 프로세스가 쓴 성공 값을 보존한다
    let latest = cached;
    withCacheLock(file, () => { latest = readJson(file); const next = mergeFailure(latest, { branch, failedAt: now.toISOString(), cwd }); if (next) writeCache(file, next); });
    return lastOf(successOf(latest, branch));
  }
  const at = now.toISOString();
  let result = { pr, known: true, fresh: true };
  if (inside) withCacheLock(file, () => {
    const latest = readJson(file);
    const next = mergeSuccess(latest, { branch, at, pr });
    if (next) writeCache(file, next);
    else { const s = successOf(latest, branch); if (s) result = { pr: s.pr, known: true, fresh: true }; } // 더 새로운 성공 값을 쓴다
  });
  return result;
}

// list·show --json 의 Task 별 pull_request: { number, state, url }, PR 이 없거나 확인하지 못했으면 null.
export function pullRequestRef(pr) {
  return pr && Number.isInteger(pr.number) ? { number: pr.number, state: pr.state, url: typeof pr.url === 'string' && pr.url ? pr.url : null } : null;
}

// hook 으로 기록한(source 가 imported 가 아닌) Task 의 PR. meta 에 branch 와 조회할 곳(worktree, 없으면 메인 체크아웃)이 있어야 조회하고,
// 가져온 기록과 같은 1분 캐시·5초 시간 제한·실패 시 마지막 캐시를 쓴다. gh 를 쓸 수 없으면 null.
// worktree 경로를 다른 저장소가 다시 쓸 수 있어, worktree 는 기록된 메인 체크아웃과 Git 공용 디렉터리가 같을 때만 조회 위치로 쓴다.
// 확인할 수 없으면 메인 체크아웃, 그것도 없으면 gh 를 부르지 않고 마지막 캐시만 쓴다.
export function nativePullRequest(dir, meta, { now = new Date(), store = ps.storeRoot(), pullRequest = ghPullRequest, deadline, prBudget } = {}) {
  const branch = text(meta.branch);
  if (!branch) return null;
  const { cwd, confirm } = lookupDir(meta.worktree_path, meta.repo_path);
  return pullRequestRef(cachedPullRequest(dir, { cwd, confirm, branch, now, store, deadline, budget: prBudget, pullRequest }).pr);
}

// 경로의 Git 공용 디렉터리(실제 경로). 같은 프로세스에서 5초 동안 기억한다(TUI 1초 갱신). fresh 면 메모를 쓰지 않고 다시 확인해 메모를 갱신한다
const commonMemo = new Map();
function gitCommonDir(p, fresh = false) {
  const hit = commonMemo.get(p);
  if (!fresh && hit && Date.now() - hit.at < DERIVE_MEMO_MS) return hit.value;
  const out = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], p);
  let value = null;
  if (out) { try { value = fs.realpathSync(out); } catch { value = null; } }
  commonMemo.set(p, { at: Date.now(), value });
  return value;
}
// 두 경로가 같은 저장소(Git 공용 디렉터리가 같음)인지
function sameRepo(a, b, fresh = false) {
  const common = gitCommonDir(a, fresh);
  return !!common && common === gitCommonDir(b, fresh);
}
// 조회 위치: 기록된 메인 체크아웃과 같은 저장소인 worktree, 아니면 메인 체크아웃, 둘 다 없으면 null.
// worktree 를 쓸 때는 gh 조회 직전에 메모 없이 다시 확인하는 confirm 을 함께 돌려준다
function lookupDir(worktree, repoPath) {
  const exists = (p) => typeof p === 'string' && p && fs.existsSync(p);
  const repo = exists(repoPath) ? repoPath : null;
  if (exists(worktree) && repo && sameRepo(worktree, repo)) return { cwd: worktree, confirm: () => sameRepo(worktree, repo, true) };
  return { cwd: repo, confirm: null };
}

// 관찰한 마지막 활동 시각을 기록 디렉터리의 seen.json 에 남긴다(worktree 가 사라진 뒤에도 prune 이 그 시각을 쓰게). 더 늦을 때만 쓴다.
function rememberSeen(dir, store, iso) {
  const file = path.join(dir, 'seen.json');
  const prev = readJson(file)?.last_event;
  const prevValid = typeof prev === 'string' && Number.isFinite(new Date(prev).getTime()) ? prev : null;
  const latest = [prevValid, iso].filter(Boolean).sort().pop() || null;
  if (latest && latest !== prevValid && ps.isInsideStore(dir, store)) {
    const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    try { fs.writeFileSync(temp, JSON.stringify({ last_event: latest }) + '\n'); fs.renameSync(temp, file); }
    catch { try { fs.rmSync(temp, { force: true }); } catch { /* 무시 */ } }
  }
  return latest;
}

// 가져온 기록의 Plan(개정 1)·Step 상태·단계 이름을 메모리에서 만든다. 저장하지 않는다.
// worktree 가 사라졌으면 파일·커밋은 보지 못하고, PR 은 메인 체크아웃에서 기록된 브랜치로 조회한다.
const memo = new Map();
export function deriveImported(dir, meta, { now = new Date(), store = ps.storeRoot(), pullRequest = ghPullRequest, deadline, prBudget } = {}) {
  const memoKey = JSON.stringify(meta);
  const hit = memo.get(dir);
  if (hit && hit.memoKey === memoKey && hit.pullRequest === pullRequest && now - hit.at >= 0 && now - hit.at < DERIVE_MEMO_MS) return hit.value;
  const value = derive(dir, meta, { now, store, pullRequest, deadline, prBudget });
  // 조회 차례가 오지 않아 PR 조회를 생략한 결과는 기억하지 않는다(다음 갱신에서 바로 조회할 수 있게)
  if (!value.prSkipped) memo.set(dir, { at: now, memoKey, pullRequest, value });
  return value;
}

function derive(dir, meta, { now, store, pullRequest, deadline, prBudget }) {
  const worktree = typeof meta.worktree_path === 'string' ? meta.worktree_path : null;
  // 같은 경로를 다른 브랜치의 worktree 가 다시 쓰면 그 worktree 는 이 기록의 작업이 아니다. 없는 것으로 보고 기록된 브랜치의 PR 만 본다
  const recorded = text(meta.branch) || '';
  const exists = !!worktree && fs.existsSync(worktree);
  const current = exists ? ps.currentBranch(worktree) : '';
  // 브랜치가 기록돼 있으면 지금 브랜치가 정확히 같을 때만(detached HEAD 포함 다른 경우는 모두 아님) 이 기록의 worktree 로 본다.
  // 같은 경로에 다른 저장소를 체크아웃한 경우를 막으려고, 기록된 메인 체크아웃이 있으면 Git 공용 디렉터리도 같아야 한다
  const repoAlive = typeof meta.repo_path === 'string' && !!meta.repo_path && fs.existsSync(meta.repo_path);
  const alive = exists && (!recorded || current === recorded) && (!repoAlive || sameRepo(worktree, meta.repo_path));
  const tmp = (name) => (alive ? path.join(worktree, 'tmp', name) : null);
  const branch = (alive ? current : '') || recorded;
  const planDoc = tmp('current-plan.md');
  const docText = planDoc ? readText(planDoc) : null;
  const { intent, ranges } = docText ? parsePlanDoc(docText) : { intent: '', ranges: [] };
  const handoff = alive ? readJson(tmp('story-handoff.json')) : null;
  const tasks = Array.isArray(handoff?.tasks) ? handoff.tasks : [];
  const task = tasks.find((t) => t?.branch === branch) || tasks[0] || null;
  // base 는 worktree 안의 파일에서 온 값이라 옵션으로 읽히지 않게 커밋으로 먼저 확인한다
  const baseName = text(task?.base_branch) || text(handoff?.story?.base_branch) || '';
  const base = alive && baseName && !baseName.startsWith('-') ? run('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', baseName + '^{commit}'], worktree) : null;
  const ahead = base ? Number(run('git', ['rev-list', '--count', base + '..HEAD'], worktree) || 0) : 0;
  // 추적 파일 변경은 경로와 관계없이 보고(git diff 종료 코드로 유무만, stat 만 바뀐 파일은 세지 않음), 미추적 파일은 tmp/ 아래 워크플로 산출물(Plan 문서·handoff·검증 스냅샷)을 git 경로 지정에서 뺀다
  const dirty = alive && (exitCode('git', ['diff', '--quiet', 'HEAD', '--'], worktree) === 1 || exitCode('git', ['diff', '--cached', '--quiet', 'HEAD', '--'], worktree) === 1 || !!run('git', ['ls-files', '--others', '--exclude-standard', '--', '.', ':(exclude)tmp/'], worktree));

  const steps = [{ id: 'plan', title: 'Plan 작성' }];
  const rangeIds = ranges.length ? ranges.map((_, i) => 'r' + (i + 1)) : ['impl'];
  if (ranges.length) ranges.forEach((r, i) => steps.push({ id: rangeIds[i], title: (r.split(/[:：(]/)[0].trim() || '범위 ' + (i + 1)).slice(0, 40), detail: r, depends_on: ['plan'] }));
  else steps.push({ id: 'impl', title: '구현', depends_on: ['plan'] });
  steps.push({ id: 'verify', title: '검증 게이트', depends_on: rangeIds });
  steps.push({ id: 'pr', title: 'PR 생성', depends_on: ['verify'] });
  steps.push({ id: 'review', title: 'PR 리뷰 반영', depends_on: ['pr'] });

  // 시각은 파일 수정 시각·커밋·PR 에서 추정한다. 리뷰 중 Plan 을 고치면 Plan 수정 시각이 PR 보다 늦을 수 있어,
  // 각 시각을 뒤 단계 시각 이하로 잘라 Step 순서와 시간 순서가 어긋나지 않게 한다.
  const earliest = (...dates) => dates.filter((d) => d && Number.isFinite(d.getTime())).sort((a, b) => a - b)[0] || null;
  const cwd = alive ? worktree : typeof meta.repo_path === 'string' && fs.existsSync(meta.repo_path) ? meta.repo_path : null;
  // 조회할 곳(worktree·메인 체크아웃)이 모두 사라졌으면 gh 는 부르지 않고 마지막으로 확인한 결과만 쓴다
  // worktree 에서 조회하면 gh 조회 직전에 같은 저장소인지 메모 없이 다시 확인한다
  const confirm = alive && repoAlive ? () => sameRepo(worktree, meta.repo_path, true) : null;
  const lookup = branch ? cachedPullRequest(dir, { cwd, confirm, branch, now, store, deadline, budget: prBudget, pullRequest }) : { pr: null, known: true, fresh: true };
  const pr = lookup.pr;
  const prAt = pr ? new Date(pr.createdAt) : null;
  // 병합 시각은 유효하고 PR 생성 이후일 때만 쓴다(리뷰 종료와 마지막 활동이 같은 값을 쓴다)
  const mergedRaw = pr?.state === 'MERGED' ? validDate(pr.mergedAt) : null;
  const mergedAt = mergedRaw && mergedRaw >= prAt ? mergedRaw : null;
  const snapshot = tmp('validation-snapshot.json');
  const doneAt = earliest(snapshot ? mtime(snapshot) : null, prAt);
  const firstCommit = base ? run('git', ['log', '--reverse', '--format=%cI', base + '..HEAD'], worktree)?.split('\n')[0] : null;
  const planGuess = earliest(planDoc ? mtime(planDoc) : null, doneAt, firstCommit ? new Date(firstCommit) : null);
  const handoffMd = tmp('story-handoff.md');
  const startAt = earliest(handoffMd ? mtime(handoffMd) : null, planGuess) || earliest(new Date(meta.created_at), new Date(meta.imported_at)) || now;
  const planAt = planGuess || startAt;

  // Step 상태를 시간 순서대로 메모리에서 전이시킨다(상태 파일과 같은 모양)
  const merged = Object.create(null);
  const tr = (id, to, at) => {
    const iso = at.toISOString();
    const entry = { state: to, started_at: merged[id]?.started_at || (to === 'IN_PROGRESS' ? iso : null), updated_at: iso, attempts: 0, agent: 'main' };
    if (to === 'DONE') entry.finished_at = iso;
    merged[id] = entry;
  };
  let phase = 'Plan 작성 중';
  tr('plan', 'IN_PROGRESS', startAt);
  if (ahead || dirty || doneAt) { tr('plan', 'DONE', planAt); phase = '구현 중'; }
  if (doneAt) {
    // 범위별 완료 시각은 기록이 없어 Plan 완료 ~ 검증 시작 구간을 똑같이 나눈 추정값이다
    const a = planAt.getTime(); const span = Math.max(0, doneAt.getTime() - a) / rangeIds.length;
    rangeIds.forEach((id, i) => { tr(id, 'IN_PROGRESS', new Date(a + span * i)); tr(id, 'DONE', new Date(a + span * (i + 1))); });
    tr('verify', 'IN_PROGRESS', doneAt); phase = '검증 중';
  } else if (ahead || dirty) tr(rangeIds[0], 'IN_PROGRESS', planAt);
  if (pr) {
    tr('verify', 'DONE', prAt); tr('pr', 'IN_PROGRESS', prAt); tr('pr', 'DONE', prAt);
    if (pr.state === 'CLOSED') phase = 'PR #' + pr.number + ' 닫힘(병합 안 됨)';
    else {
      tr('review', 'IN_PROGRESS', prAt); phase = 'PR #' + pr.number + ' 리뷰 반영 중';
      // 병합 시각이 비었거나 PR 생성보다 이르면 PR 생성 시각으로 본다
      if (pr.state === 'MERGED') { tr('review', 'DONE', mergedAt || prAt); phase = 'PR #' + pr.number + ' 병합됨'; }
    }
  }
  const story = text(handoff?.story?.title);
  const issueUrl = text(task?.issue_url);
  const plan = {
    schema_version: 1, revision: 1, approval: 'approved', created_at: startAt.toISOString(),
    intent: intent || text(task?.name) || path.basename(worktree || dir),
    ...(story ? { story } : {}),
    task: issueUrl ? { issue_url: issueUrl, ...(text(task?.name) ? { title: text(task.name) } : {}) } : {},
    steps: steps.map((s) => ({ id: s.id, title: s.title, depends_on: s.depends_on || [], ...(s.detail ? { detail: s.detail } : {}) })),
  };
  // 마지막 활동 시각: 관찰한 파일 수정·커밋·PR 생성·병합 시각 중 가장 늦은 것(prune 이 등록 시각 대신 쓴다)
  const lastCommit = alive ? validDate(run('git', ['log', '-1', '--format=%cI'], worktree)) : null;
  const observed = [planDoc ? mtime(planDoc) : null, snapshot ? mtime(snapshot) : null, handoffMd ? mtime(handoffMd) : null, lastCommit, prAt, mergedAt].filter((d) => d && Number.isFinite(d.getTime()) && d <= now);
  const lastEvent = rememberSeen(dir, store, observed.length ? new Date(Math.max(...observed.map((d) => d.getTime()))).toISOString() : null);
  return { plan, merged, phase, alive, lastEvent, prKnown: lookup.known, prFresh: lookup.fresh, prSkipped: !!lookup.skipped, pr };
}
