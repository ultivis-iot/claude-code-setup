// plan-status 가져오기: wbs 기록 없이 이미 진행 중인 worktree 를 등록하고, 진행 상태는 읽을 때마다 파일·git·PR 로 추정한다.
// import 는 등록 정보(meta.json, source: 'imported')만 쓰고 Plan·상태 파일은 쓰지 않는다. 사람이 요청할 때만 실행한다(wbs import).
// 목록·show·TUI 는 가져온 기록을 만나면 deriveImported 로 Plan 문서·커밋·검증 스냅샷·PR 상태에서 Step 목록과 상태를 메모리에서 만든다.
// worktree 에는 아무것도 쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import * as ps from './plan-status.mjs';

const MAX_RANGE_STEPS = 8;
export const PR_CACHE_MS = 60000; // PR 조회(gh) 결과를 기록 디렉터리의 pr-cache.json 에 1분 둔다
const DERIVE_MEMO_MS = 5000; // 같은 프로세스(TUI 1초 갱신)에서 git 조회를 5초에 한 번으로 줄인다
export const GH_TIMEOUT_MS = 5000; // gh 한 건을 5초에 끊는다
export const CLI_PR_CONCURRENCY = 4; // CLI 가 PR 을 동시에 조회하는 최대 건수
export const PR_SKIP_MEMO_MS = 30000; // 조회를 실행하지 않은 대상(gh 대기·조회 위치 없음)은 조회기 안에서 30초 동안 다시 넣지 않는다
export const PR_REFRESH_LIMIT_MS = 10000; // CLI(list·show·--once·prune·import)가 PR 조회 결과를 기다리는 전체 상한. 넘으면 남은 조회를 멈추고 캐시로 출력한다
// 조회를 실행하지 않음(시간 초과 뒤 대기·중단). 실패가 아니라서 실패 기억(failed_at)을 남기지 않는다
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

// 기본 PR 조회(비동기): 브랜치의 가장 최근 PR, PR 이 없으면(빈 배열) null, 조회하지 못했으면(gh 없음·실패·시간 초과·배열이 아닌 응답·첫 항목이 쓸 수 있는 PR 이 아님) undefined.
// 시간 초과는 SIGKILL 로 끊고(SIGTERM 을 무시하는 gh 래퍼 대비) 자식이 남긴 출력 파이프를 기다리지 않는다. 그 뒤 1분 동안은 gh 를 부르지 않고 PR_SKIPPED 를 돌려준다.
// signal 로 중단하면(CLI 전체 상한, TUI 종료) 자식을 끊고 PR_SKIPPED.
let ghDownUntil = 0;
export function ghPullRequest(cwd, branch, { signal } = {}) {
  if (Date.now() < ghDownUntil || signal?.aborted) return Promise.resolve(PR_SKIPPED);
  return new Promise((resolve) => {
    let out = ''; let settled = false; let child;
    const settle = (value) => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
      try { child?.stdout?.destroy(); } catch { /* 이미 닫힘 */ }
      resolve(value);
    };
    const kill = () => { try { child?.kill('SIGKILL'); } catch { /* 이미 끝남 */ } };
    const onAbort = () => { kill(); settle(PR_SKIPPED); };
    const timer = setTimeout(() => { kill(); ghDownUntil = Date.now() + PR_CACHE_MS; settle(undefined); }, GH_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    try { child = spawn('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,state,url,createdAt,mergedAt'], { cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); }
    catch { settle(undefined); return; }
    child.on('error', () => settle(undefined));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; if (out.length > 1024 * 1024) { kill(); settle(undefined); } });
    child.on('close', (code) => {
      if (code !== 0) return settle(undefined);
      let list;
      try { list = JSON.parse(out); } catch { return settle(undefined); }
      if (!Array.isArray(list)) return settle(undefined);
      if (!list.length) return settle(null);
      settle(usablePullRequest(list[0]) ? list[0] : undefined); // [null] 등은 PR 없음이 아니라 조회 실패
    });
  });
}

// 등록: 기록 디렉터리에 meta.json 만 쓴다. 다시 실행하면 등록 정보만 갱신한다.
// 등록한 기록의 PR 은 비동기로 조회한 뒤(상한 10초) 단계 이름을 돌려준다. 그래서 Promise 를 돌려준다. 실패하면 거부된다.
export async function importWorktree(worktree, options = {}) {
  const [r] = await importWorktrees([worktree], options);
  if (r.error) throw r.error;
  return r;
}
// 여러 경로를 차례로 등록하고, 등록한 기록의 PR 은 한 번의 refreshPullRequests(동시 4건, 전체 상한 10초)로 함께 조회한다.
// 결과는 입력 순서대로 { worktree, key, phase } | { worktree, key?, skipped } | { worktree, error }
export async function importWorktrees(worktrees, { store = ps.storeRoot(), now = new Date(), pullRequest = ghPullRequest } = {}) {
  const results = worktrees.map((w) => { try { return registerWorktree(w, { store, now }); } catch (error) { return { worktree: w, error }; } });
  await refreshPullRequests(results.filter((r) => r.dir).map((r) => prTargetOf(r.dir, { now })), { now, store, pullRequest });
  return results.map(({ dir, ...r }) => (dir ? { ...r, phase: ps.analyze(dir, { now, store }).phase } : r));
}
function registerWorktree(worktree, { store, now }) {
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
  return { worktree, key, dir };
}

// ---- PR 조회 결과 캐시 ----
// 기록 디렉터리의 pr-cache.json 에 Task(기록) 하나의 결과를 둔다: { branch, at, pr, failed_at, failed_cwd }.
// 성공 결과는 1분 유효하고, 조회하지 못하면(undefined·예외·쓸 수 없는 응답) failed_at 으로 1분 기억해 그동안 다시 조회하지 않으며 마지막 성공 값은 지우지 않는다.
// 쓰기는 임시 파일 + rename 으로 원자적으로 하고, 쓰기 직전에 파일을 다시 읽어 더 새로운 성공(at)·실패(failed_at)를 남기는 쪽으로 병합한다(잠금 없음).
// 중앙 저장소 밖의 기록 디렉터리는 파일에 쓰지 않고 이 프로세스의 메모리에만 둔다. 중앙 저장소 안이라도 파일 쓰기(임시 파일·rename)에 실패하면 이번 결과를 메모리에 둔다.
// 읽을 때는 파일과 메모리 중 확인 시각(성공·실패 중 늦은 것)이 더 새로운 쪽을 쓴다.
const PR_STATES = ['OPEN', 'CLOSED', 'MERGED'];
// 캐시에 둘 수 있는 PR: 양의 정수 번호, 알려진 상태, 유효한 생성 시각 문자열
function usablePullRequest(pr) {
  return !!pr && typeof pr === 'object' && Number.isInteger(pr.number) && pr.number > 0 && PR_STATES.includes(pr.state) && !!validDate(pr.createdAt);
}
const time = (iso) => validDate(iso)?.getTime() ?? -Infinity;
// 다른 프로세스가 방금 쓴 기록인지: at 보다 늦지만 1분 이상 미래는 아님(시계가 되돌려졌거나 깨진 미래 시각은 새 기록으로 보지 않는다)
const newerThan = (iso, at) => time(iso) >= time(at) && time(iso) - time(at) < PR_CACHE_MS;
// 이 브랜치의 마지막 성공 기록: { at, pr }(pr 은 쓸 수 있는 PR 또는 null)
// started_at(gh 를 시작한 시각)은 병합 순서에만 쓴다. 예전 형식(started_at 없음)은 at 으로 본다
const successOf = (cached, branch) => (cached && cached.branch === branch && validDate(cached.at) && (cached.pr === null || cached.pr === undefined || usablePullRequest(cached.pr)) ? { at: cached.at, started_at: validDate(cached.started_at) ? cached.started_at : cached.at, pr: cached.pr || null } : null);
// 성공 기록 병합: 더 늦게(또는 같은 시각에) 시작한 조회의 성공이 이미 있으면 쓰지 않는다(null). 늦게 끝난 조회가 더 최근에 관찰한 PR 상태를 덮지 않게 끝난 시각(at)이 아니라 시작 시각으로 비교한다. 더 새로운 실패 기억은 남긴다
function mergeSuccess(latest, { branch, at, startedAt, pr }) {
  const prev = successOf(latest, branch);
  if (prev && newerThan(prev.started_at, startedAt)) return null;
  const sameBranch = latest && latest.branch === branch;
  const failed = sameBranch && newerThan(latest.failed_at, at) && latest.failed_at !== at ? { failed_at: latest.failed_at, failed_cwd: latest.failed_cwd } : {};
  return { branch, at, started_at: startedAt, pr, ...failed };
}
// 실패 기록 병합: 이 브랜치의 성공 기록은 그대로 두고, 더 새로운 실패 기억이 있으면 쓰지 않는다(null)
function mergeFailure(latest, { branch, failedAt, cwd }) {
  const sameBranch = latest && latest.branch === branch;
  if (sameBranch && newerThan(latest.failed_at, failedAt)) return null;
  return { branch, ...(successOf(latest, branch) || {}), failed_at: failedAt, failed_cwd: cwd };
}
const memoryCache = new Map(); // 중앙 저장소 밖 기록, 또는 파일에 쓰지 못한 결과(이 프로세스 안에서만)
const cacheFile = (dir) => path.join(dir, 'pr-cache.json');
function readCache(dir) {
  const c = readJson(cacheFile(dir));
  const file = c && typeof c === 'object' ? c : null;
  const mem = memoryCache.get(dir) || null;
  if (!file || !mem) return file || mem;
  return prCheckedAt(dir, mem) >= prCheckedAt(dir, file) ? mem : file;
}
function writeCache(dir, store, merge) {
  const next = merge(readCache(dir));
  if (!next) return;
  if (!ps.isInsideStore(dir, store)) { memoryCache.set(dir, next); return; }
  const file = cacheFile(dir);
  const temp = file + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2) + '.tmp';
  try { fs.writeFileSync(temp, JSON.stringify(next) + '\n'); fs.renameSync(temp, file); memoryCache.delete(dir); }
  catch { try { fs.rmSync(temp, { force: true }); } catch { /* 무시 */ } memoryCache.set(dir, next); }
}
// 기록의 마지막 PR 확인 시각(성공·실패 중 늦은 것, ms). 없으면 0. 오래된 Task 부터 조회하는 데 쓴다
export function prCheckedAt(dir, cached = readCache(dir)) {
  const c = cached;
  return c ? Math.max(0, time(c.at), time(c.failed_at)) : 0;
}
// 조회가 끝난 시각을 기록하므로 같은 now 로 판정하면 캐시 시각이 now 보다 조금 늦을 수 있다. 1분 미만의 미래는 방금 조회한 것으로 본다
const ageFresh = (age) => age > -PR_CACHE_MS && age < PR_CACHE_MS;
// 캐시만 읽는다(gh 를 부르지 않음). known: 성공한 적이 있음, fresh: 만료 전(1분) 성공 결과.
// maxFutureMs 를 주면 now 보다 그만큼을 넘는 미래 시각의 캐시는 만료로 본다(prune: 시계가 뒤로 보정되면 예전 결과가 미래 시각이 되므로 fail-closed)
export function prState(dir, branch, now = new Date(), { maxFutureMs } = {}) {
  const last = successOf(readCache(dir), branch);
  if (!last) return { pr: null, known: false, fresh: false };
  const age = now - new Date(last.at);
  return { pr: last.pr, known: true, fresh: maxFutureMs === undefined ? ageFresh(age) : age >= -maxFutureMs && age < PR_CACHE_MS };
}

// ---- PR 조회 대상과 비동기 조회 ----
// 대상: { dir, branch, worktree, repo, fallback }. worktree 는 조회 직전에 repo 와 Git 공용 디렉터리가 같은지 비동기로 확인하고,
// 다르면(같은 경로를 다른 저장소가 다시 씀) 그 경로에서 조회하지 않는다. fallback 이면 대신 repo(메인 체크아웃)에서 조회한다(hook 기록).
// 실패 기억(failed_cwd)은 실제로 gh 를 실행한 위치다. 조회 위치 후보(worktree, 없으면 repo)와 같은 실패만 캐시 판정(prDue)에서 막고,
// 메인 체크아웃으로 대신 조회해 실패한 기억은 저장소 확인 뒤 같은 위치에서 다시 조회하게 될 때만 막는다(worktree 가 복구되면 바로 다시 조회한다).
const scopeOf = (t) => t.worktree || t.repo || null;
const recentFailure = (cached, branch, cwd, now) => {
  if (!cached || cached.branch !== branch || cached.failed_cwd !== cwd || !validDate(cached.failed_at)) return false;
  const age = now - new Date(cached.failed_at);
  return age >= 0 && age < PR_CACHE_MS;
};
// 기록의 식별 정보: init 이 가져온 기록을 직접 기록으로 바꾸면(source 삭제) 달라진다. 조회 중에 바뀌면 이전 기록의 결과를 캐시에 쓰지 않는다
const identityOf = (dir) => { const m = readJson(path.join(dir, 'meta.json')); return m && typeof m === 'object' ? JSON.stringify([m.source ?? null, m.imported_at ?? null, m.created_at ?? null, m.branch ?? null, m.worktree_path ?? null, m.repo_path ?? null]) : null; };
// 지금 조회할 차례인지(캐시만 본다): 브랜치·조회 위치가 있고, 만료 전 성공도 1분 안의 실패 기억(같은 범위)도 없음
export function prDue(t, now = new Date(), cached = readCache(t?.dir)) {
  if (!t || !t.branch || !scopeOf(t)) return false;
  const last = successOf(cached, t.branch);
  const age = last ? now - new Date(last.at) : NaN;
  if (ageFresh(age)) return false;
  return !recentFailure(cached, t.branch, scopeOf(t), now);
}
// 대상 하나를 조회해 캐시에 쓴다. 조회했으면(성공·실패) true, 실행하지 않았으면 false
export async function lookupPullRequest(t, { now = new Date(), store = ps.storeRoot(), pullRequest = ghPullRequest, signal, clock = Date.now } = {}) {
  // 줄에서 기다리는 동안 다른 조회·프로세스가 캐시를 갱신했을 수 있어 실행 직전에 다시 확인한다
  if (!prDue(t, now)) return false;
  const identity = t.identity !== undefined ? t.identity : identityOf(t.dir);
  const startedAt = clock();
  let cwd = t.repo;
  if (t.worktree) cwd = !t.repo || await sameRepoAsync(t.worktree, t.repo, signal) ? t.worktree : t.fallback ? t.repo : null;
  if (!cwd || signal?.aborted) return false;
  // 메인 체크아웃으로 대신 조회하는 경우: 그 위치의 1분 안 실패 기억이 있으면 실행하지 않는다
  const elapsed = () => Math.max(0, clock() - startedAt);
  if (cwd !== scopeOf(t) && recentFailure(readCache(t.dir), t.branch, cwd, new Date(now.getTime() + elapsed()))) return false;
  // gh 를 시작한 시각: 캐시 병합 순서의 기준(더 늦게 시작한 조회가 이긴다)
  const ghStartedAt = new Date(now.getTime() + elapsed()).toISOString();
  let pr;
  try { pr = await pullRequest(cwd, t.branch, { signal }); } catch { pr = undefined; }
  if (pr === PR_SKIPPED || signal?.aborted) return false;
  // 쓸 수 없는 응답(번호·상태·생성 시각이 잘못됨)은 PR 없음이 아니라 조회 실패로 본다(직전 성공 값을 지우지 않는다)
  if (pr !== null && pr !== undefined && !usablePullRequest(pr)) pr = undefined;
  // 조회가 끝난 시각(now 를 기준으로 걸린 시간만큼 뒤)을 기록한다. 느린 조회가 만료를 앞당기지 않는다
  const at = new Date(now.getTime() + elapsed()).toISOString();
  // 조회 중에 기록이 교체됐으면(init) 이전 기록의 결과를 쓰지 않는다
  if (identityOf(t.dir) !== identity) return false;
  if (pr === undefined) writeCache(t.dir, store, (latest) => mergeFailure(latest, { branch: t.branch, failedAt: at, cwd }));
  else writeCache(t.dir, store, (latest) => mergeSuccess(latest, { branch: t.branch, at, startedAt: ghStartedAt, pr }));
  return true;
}
// 백그라운드 PR 조회기. 동시 실행은 concurrency 건, 같은 기록(dir)은 진행 중·대기 중 조회가 하나만 있다.
// schedule 은 조회할 차례인 대상만 확인 시각이 오래된 순서로 줄에 넣고 바로 돌아온다(기다리지 않음). 조회가 끝날 때마다 onSettled 를 부른다.
// 줄에서 기다린 시간은 기록 시각에 넣는다: 조회는 넣은 시각(now) + 대기 시간에 시작한 것으로 보고, 실행하지 않은 대상의 30초 기억도 실제로 끝난 시각부터 센다(clock 기준).
// idle() 은 줄과 진행 중 조회가 모두 끝나면 풀리는 Promise, close() 는 줄을 비우고 진행 중 조회를 중단한다.
export function createPrLookups({ store = ps.storeRoot(), pullRequest = ghPullRequest, concurrency = 2, onSettled, clock = Date.now } = {}) {
  const controller = new AbortController();
  const skipped = new Map(); // dir -> 이 시각(ms)까지 다시 넣지 않음. 파일에 쓰지 않는다
  const queue = []; const pending = new Set(); let running = 0; let waiters = [];
  const wake = () => { if (!running && !queue.length) { const w = waiters; waiters = []; w.forEach((f) => f()); } };
  const pump = () => {
    while (running < concurrency && queue.length && !controller.signal.aborted) {
      const { target, now, queuedAt } = queue.shift();
      running++;
      const startedAt = clock();
      const startNow = new Date(now.getTime() + Math.max(0, startedAt - queuedAt));
      lookupPullRequest(target, { now: startNow, store, pullRequest, signal: controller.signal, clock })
        .catch(() => false)
        .then((done) => {
          if (controller.signal.aborted) return;
          if (!done) skipped.set(target.dir, startNow.getTime() + Math.max(0, clock() - startedAt) + PR_SKIP_MEMO_MS);
          onSettled?.(target, done);
        })
        .finally(() => { running--; pending.delete(target.dir); pump(); wake(); });
    }
    wake();
  };
  return {
    schedule(targets, now = new Date()) {
      const due = []; const seen = new Set(); // 한 번의 예약에 같은 기록(dir)이 여러 번 들어와도 하나만 넣는다
      for (const t of targets) {
        if (!t || seen.has(t.dir) || pending.has(t.dir) || (skipped.get(t.dir) ?? 0) > now.getTime()) continue;
        seen.add(t.dir);
        const cached = readCache(t.dir); // 한 틱에 한 번만 읽어 판정과 정렬이 함께 쓴다
        if (prDue(t, now, cached)) due.push({ t, checked: prCheckedAt(t.dir, cached) });
      }
      due.sort((a, b) => a.checked - b.checked);
      const queuedAt = clock();
      for (const { t } of due) { pending.add(t.dir); queue.push({ target: t, now, queuedAt }); }
      pump();
      return due.length;
    },
    get running() { return running; },
    idle() { return new Promise((resolve) => { waiters.push(resolve); wake(); }); },
    close() { queue.length = 0; controller.abort(); const w = waiters; waiters = []; w.forEach((f) => f()); },
  };
}
// CLI 용: 대상들을 병렬로 조회하고 모두 끝나거나 전체 상한(10초)이 지나면 돌아온다. 상한이 지나면 남은 조회는 중단한다(실패로 기억하지 않음)
export async function refreshPullRequests(targets, { store = ps.storeRoot(), pullRequest = ghPullRequest, now = new Date(), concurrency = CLI_PR_CONCURRENCY, limitMs = PR_REFRESH_LIMIT_MS, clock } = {}) {
  const lookups = createPrLookups({ store, pullRequest, concurrency, ...(clock ? { clock } : {}) });
  if (!lookups.schedule(targets.filter(Boolean), now)) return;
  let timer;
  await Promise.race([lookups.idle(), new Promise((resolve) => { timer = setTimeout(resolve, limitMs); })]);
  clearTimeout(timer);
  lookups.close();
}

// list·show --json 의 Task 별 pull_request: { number, state, url }, PR 이 없거나 확인하지 못했으면 null.
export function pullRequestRef(pr) {
  return pr && Number.isInteger(pr.number) ? { number: pr.number, state: pr.state, url: typeof pr.url === 'string' && pr.url ? pr.url : null } : null;
}

// hook 으로 기록한(source 가 imported 가 아닌) Task 의 PR 조회 대상. meta 에 branch 와 조회 위치(같은 저장소인 worktree, 아니면 메인 체크아웃)가 있어야 조회한다.
// worktree 경로를 다른 저장소가 다시 쓸 수 있어, worktree 는 기록된 메인 체크아웃이 있을 때만 쓰고 조회 직전에 Git 공용 디렉터리를 비교한다.
const existing = (p) => (typeof p === 'string' && p && fs.existsSync(p) ? p : null);
function nativeTarget(dir, meta) {
  const branch = text(meta.branch);
  if (!branch) return null;
  const repo = existing(meta.repo_path);
  return { dir, branch, worktree: repo ? existing(meta.worktree_path) : null, repo, fallback: true, identity: identityOf(dir) };
}
// 기록 하나의 PR 조회 대상(없으면 null). 가져온 기록은 추정에 쓰는 worktree·브랜치(메모 5초)를 쓴다
export function prTargetOf(dir, { now = new Date() } = {}) {
  const meta = readJson(path.join(dir, 'meta.json'));
  if (!meta || typeof meta !== 'object') return null;
  return meta.source === 'imported' ? factsOf(dir, meta, now).target : nativeTarget(dir, meta);
}
// hook 기록의 pull_request(캐시만 읽음): { number, state, url } 또는 null
export function nativePullRequest(dir, meta, { now = new Date() } = {}) {
  const branch = text(meta.branch);
  return branch ? pullRequestRef(prState(dir, branch, now).pr) : null;
}

// 경로의 Git 공용 디렉터리(실제 경로). 추정(동기)에서는 같은 프로세스에서 5초 동안 기억한다(TUI 1초 갱신)
const commonMemo = new Map();
const realCommon = (out) => { if (!out) return null; try { return fs.realpathSync(out); } catch { return null; } };
const COMMON_ARGS = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
function gitCommonDir(p) {
  const hit = commonMemo.get(p);
  if (hit && Date.now() - hit.at < DERIVE_MEMO_MS) return hit.value;
  const value = realCommon(run('git', COMMON_ARGS, p));
  commonMemo.set(p, { at: Date.now(), value });
  return value;
}
function sameRepo(a, b) {
  const common = gitCommonDir(a);
  return !!common && common === gitCommonDir(b);
}
// PR 조회 직전의 비교: 메모 없이 비동기로 다시 확인한다. 시간 초과·중단은 SIGKILL 로 끊고(SIGTERM 을 무시하는 git 래퍼 대비)
// 출력 파이프를 닫은 뒤 바로 끝낸다. 하위 프로세스가 파이프를 물려받아도 종료(EOF)를 기다리지 않아 조회 슬롯·타이머·프로세스 종료를 막지 않는다
const gitCommonDirAsync = (p, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(null);
  let out = ''; let settled = false; let child;
  const settle = (value) => {
    if (settled) return; settled = true;
    clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
    try { child?.stdout?.destroy(); } catch { /* 이미 닫힘 */ }
    resolve(value);
  };
  const stop = () => { try { child?.kill('SIGKILL'); } catch { /* 이미 끝남 */ } settle(null); };
  const onAbort = stop;
  const timer = setTimeout(stop, GH_TIMEOUT_MS);
  signal?.addEventListener('abort', onAbort, { once: true });
  try { child = spawn('git', COMMON_ARGS, { cwd: p, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); }
  catch { settle(null); return; }
  child.on('error', () => settle(null));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; if (out.length > 64 * 1024) stop(); });
  child.on('close', (code) => settle(code === 0 ? realCommon(out.trim()) : null));
});
async function sameRepoAsync(a, b, signal) {
  const [x, y] = await Promise.all([gitCommonDirAsync(a, signal), gitCommonDirAsync(b, signal)]);
  return !!x && x === y;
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
// worktree·git 에서 읽은 사실(PR 제외)은 같은 프로세스에서 5초 기억하고, PR 은 매번 캐시(prState)에서 읽어 합친다(gh 는 부르지 않는다).
// reuse: false 면 메모를 쓰지 않고 다시 읽는다(prune 의 판정)
const memo = new Map();
function factsOf(dir, meta, now, reuse = true) {
  const memoKey = JSON.stringify(meta);
  const hit = memo.get(dir);
  if (reuse && hit && hit.memoKey === memoKey && now - hit.at >= 0 && now - hit.at < DERIVE_MEMO_MS) return hit.value;
  const value = readFacts(dir, meta);
  memo.set(dir, { at: now, memoKey, value });
  return value;
}
export function deriveImported(dir, meta, { now = new Date(), store = ps.storeRoot(), memo: reuse = true, maxFutureMs } = {}) {
  const facts = factsOf(dir, meta, now, reuse);
  const lookup = facts.branch ? prState(dir, facts.branch, now, { maxFutureMs }) : { pr: null, known: true, fresh: true };
  return compose(dir, meta, facts, lookup, { now, store });
}

function readFacts(dir, meta) {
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
  const snapshot = tmp('validation-snapshot.json');
  const handoffMd = tmp('story-handoff.md');
  const firstCommit = base ? run('git', ['log', '--reverse', '--format=%cI', base + '..HEAD'], worktree)?.split('\n')[0] : null;
  const lastCommit = alive ? validDate(run('git', ['log', '-1', '--format=%cI'], worktree)) : null;
  // PR 조회 대상: 조회할 곳(worktree·메인 체크아웃)이 모두 사라졌으면 worktree·repo 가 없어 조회하지 않고 마지막으로 확인한 결과만 쓴다.
  // worktree 에서 조회하면 조회 직전에 같은 저장소인지 다시 확인하고, 다르면 조회하지 않는다
  const target = branch ? { dir, branch, worktree: alive ? worktree : null, repo: repoAlive ? meta.repo_path : null, fallback: false, identity: identityOf(dir) } : null;
  return { worktree, alive, branch, intent, ranges, handoff, task, ahead, dirty, target,
    planMtime: planDoc ? mtime(planDoc) : null, snapshotMtime: snapshot ? mtime(snapshot) : null, handoffMtime: handoffMd ? mtime(handoffMd) : null,
    firstCommit: firstCommit ? new Date(firstCommit) : null, lastCommit };
}

function compose(dir, meta, facts, lookup, { now, store }) {
  const { worktree, alive, intent, ranges, handoff, task, ahead, dirty } = facts;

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
  const pr = lookup.pr;
  const prAt = pr ? new Date(pr.createdAt) : null;
  // 병합 시각은 유효하고 PR 생성 이후일 때만 쓴다(리뷰 종료와 마지막 활동이 같은 값을 쓴다)
  const mergedRaw = pr?.state === 'MERGED' ? validDate(pr.mergedAt) : null;
  const mergedAt = mergedRaw && mergedRaw >= prAt ? mergedRaw : null;
  const doneAt = earliest(facts.snapshotMtime, prAt);
  const planGuess = earliest(facts.planMtime, doneAt, facts.firstCommit);
  const startAt = earliest(facts.handoffMtime, planGuess) || earliest(new Date(meta.created_at), new Date(meta.imported_at)) || now;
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
  const observed = [facts.planMtime, facts.snapshotMtime, facts.handoffMtime, facts.lastCommit, prAt, mergedAt].filter((d) => d && Number.isFinite(d.getTime()) && d <= now);
  const lastEvent = rememberSeen(dir, store, observed.length ? new Date(Math.max(...observed.map((d) => d.getTime()))).toISOString() : null);
  return { plan, merged, phase, alive, lastEvent, prKnown: lookup.known, prFresh: lookup.fresh, pr };
}
