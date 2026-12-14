// plan-status 가져오기: wbs 기록 없이 이미 진행 중인 worktree 의 상태를 파일·git·PR 로 추정해 등록한다.
// 사람이 요청할 때만 실행한다(wbs import). 추정한 기록은 meta.source = 'imported' 로 표시하고,
// 에이전트가 직접 등록한 기록은 덮어쓰지 않는다. worktree 에는 아무것도 쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as ps from './plan-status.mjs';

const MAX_RANGE_STEPS = 8;
const run = (cmd, args, cwd) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' }); return r.status === 0 ? (r.stdout || '').trim() : null; };
const mtime = (file) => { try { return fs.statSync(file).mtime; } catch { return null; } };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

// Plan 문서의 "## 의도" 첫 문단과 "## 범위" 항목(번호 목록, 없으면 글머리표)
export function parsePlanDoc(text) {
  const sections = text.split(/^## /m);
  const section = (name) => { const s = sections.find((x) => x.startsWith(name)); return s ? s.split('\n').slice(1).join('\n').trim() : ''; };
  const intent = (section('의도').split(/\n\s*\n/)[0] || '').replace(/\s*\n\s*/g, ' ').trim();
  const lines = section('범위').split('\n');
  let items = lines.filter((l) => /^\d+\.\s/.test(l)).map((l) => l.replace(/^\d+\.\s*/, ''));
  if (!items.length) items = lines.filter((l) => /^[-*]\s/.test(l)).map((l) => l.replace(/^[-*]\s*/, ''));
  return { intent, ranges: items.slice(0, MAX_RANGE_STEPS) };
}

// 기본 PR 조회: gh 가 있으면 브랜치의 가장 최근 PR. 없거나 실패하면 null
export function ghPullRequest(worktree, branch) {
  const out = run('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '1', '--json', 'number,state,createdAt,mergedAt'], worktree);
  try { return out ? JSON.parse(out)[0] || null : null; } catch { return null; }
}

export function importWorktree(worktree, { store = ps.storeRoot(), now = new Date(), pullRequest = ghPullRequest } = {}) {
  worktree = fs.realpathSync(worktree);
  const { repoPath, key } = ps.resolveKey(worktree);
  if (fs.realpathSync(repoPath) === worktree) return { worktree, skipped: '메인 체크아웃(또는 git worktree 가 아닌 곳)' };
  const planDoc = path.join(worktree, 'tmp', 'current-plan.md');
  if (!fs.existsSync(planDoc)) return { worktree, skipped: 'tmp/current-plan.md 없음' };
  // 저장소별 디렉터리는 중앙 저장소 안에서만 만든다(밖을 가리키는 링크면 멈춘다)
  let parent;
  try { parent = ps.ensureStoreDir(store, path.dirname(key)); }
  catch (error) { if (error instanceof ps.PlanStatusError) return { worktree, key, skipped: '기록 위치가 중앙 저장소 밖을 가리킴' }; throw error; }
  const dir = path.join(parent, path.basename(key));
  if (fs.existsSync(dir) && !ps.isInsideStore(dir, store)) return { worktree, key, skipped: '기록 위치가 중앙 저장소 밖을 가리킴' };
  const branch = run('git', ['branch', '--show-current'], worktree) || '';
  // 같은 경로에 다른 브랜치로 만든 worktree 면 이전 작업 기록을 보관하고 새로 가져온다
  ps.archiveIfOtherBranch(dir, branch, now);
  const old = readJson(path.join(dir, 'meta.json'));
  if (ps.currentPlan(dir) && old?.source !== 'imported') return { worktree, key, skipped: '에이전트가 직접 등록한 기록이 있음' };

  const handoff = readJson(path.join(worktree, 'tmp', 'story-handoff.json'));
  const task = handoff?.tasks?.find((t) => t.branch === branch) || handoff?.tasks?.[0] || null;
  // base 는 worktree 안의 파일에서 온 값이라 옵션으로 읽히지 않게 커밋으로 먼저 확인한다
  const baseName = String(task?.base_branch || handoff?.story?.base_branch || '').trim();
  const base = baseName && !baseName.startsWith('-') ? run('git', ['rev-parse', '--verify', '--quiet', '--end-of-options', baseName + '^{commit}'], worktree) : null;
  const ahead = base ? Number(run('git', ['rev-list', '--count', base + '..HEAD'], worktree) || 0) : 0;
  // Plan 문서·handoff·검증 스냅샷 같은 워크플로 산출물(tmp/)은 구현 변경으로 세지 않는다(tmp/ 를 무시하지 않는 저장소)
  const dirty = (run('git', ['status', '--porcelain', '--', '.', ':(exclude,top)tmp'], worktree) || '').split('\n').filter(Boolean).length;
  const { intent, ranges } = parsePlanDoc(fs.readFileSync(planDoc, 'utf8'));

  const steps = [{ id: 'plan', title: 'Plan 작성' }];
  const rangeIds = ranges.length ? ranges.map((_, i) => 'r' + (i + 1)) : ['impl'];
  if (ranges.length) ranges.forEach((r, i) => steps.push({ id: rangeIds[i], title: (r.split(/[:：(]/)[0].trim() || '범위 ' + (i + 1)).slice(0, 40), detail: r, depends_on: ['plan'] }));
  else steps.push({ id: 'impl', title: '구현', depends_on: ['plan'] });
  steps.push({ id: 'verify', title: '검증 게이트', depends_on: rangeIds });
  steps.push({ id: 'pr', title: 'PR 생성', depends_on: ['verify'] });
  steps.push({ id: 'review', title: 'PR 리뷰 반영', depends_on: ['pr'] });

  // 시각은 파일 수정 시각·커밋·PR 에서 추정한다. 리뷰 중 Plan 을 고치면 Plan 수정 시각이 PR 보다 늦을 수 있어,
  // 각 시각을 뒤 단계 시각 이하로 잘라 Step 순서와 시간 순서가 어긋나지 않게 한다.
  const earliest = (...dates) => dates.filter(Boolean).sort((a, b) => a - b)[0] || null;
  const snapshotAt = mtime(path.join(worktree, 'tmp', 'validation-snapshot.json'));
  const pr = branch ? pullRequest(worktree, branch) : null;
  const prAt = pr ? new Date(pr.createdAt) : null;
  const doneAt = earliest(snapshotAt, prAt);
  const firstCommit = base ? run('git', ['log', '--reverse', '--format=%cI', base + '..HEAD'], worktree)?.split('\n')[0] : null;
  const planAt = earliest(mtime(planDoc), doneAt, firstCommit ? new Date(firstCommit) : null);
  const startAt = earliest(mtime(path.join(worktree, 'tmp', 'story-handoff.md')), planAt);

  // 새 기록은 옆의 임시 디렉터리에 Plan·meta·Step 상태를 모두 만든 뒤 한 번에 바꾼다. 바꾸기 직전에 잠금 안에서 출처를 다시 확인해,
  // PR 조회 중 에이전트가 직접 등록했으면 그 기록을 지우지 않는다. 준비 중 실패하면 기존 기록은 그대로다.
  const prepared = fs.mkdtempSync(path.join(parent, '.' + path.basename(key) + '.import-'));
  try {
    const phase = buildRecord(prepared, { worktree, repoPath, branch, intent, task, handoff, steps, rangeIds, ahead, dirty, startAt, planAt, doneAt, pr, prAt, now });
    if (!ps.replaceImported(dir, prepared)) return { worktree, key, skipped: '에이전트가 직접 등록한 기록이 있음' };
    return { worktree, key, phase };
  } finally { fs.rmSync(prepared, { recursive: true, force: true }); }
}

function buildRecord(dir, { worktree, repoPath, branch, intent, task, handoff, steps, rangeIds, ahead, dirty, startAt, planAt, doneAt, pr, prAt, now }) {
  const input = { intent: intent || task?.name || path.basename(worktree), steps };
  if (handoff?.story?.title) input.story = handoff.story.title;
  if (task?.issue_url) input.task = { issue_url: task.issue_url, ...(task.name ? { title: task.name } : {}) };
  ps.initPlan(dir, input, startAt);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ schema_version: 1, source: 'imported', imported_at: now.toISOString(), repo_path: repoPath, worktree_path: worktree, ...(branch ? { branch } : {}), activity_source: 'files', created_at: startAt.toISOString() }, null, 2) + '\n');

  const tr = (id, to, at) => ps.transition(dir, { stepId: id, to, now: at, agent: 'main' });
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
      if (pr.state === 'MERGED') { tr('review', 'DONE', new Date(pr.mergedAt || prAt)); phase = 'PR #' + pr.number + ' 병합됨'; }
    }
  }
  return phase;
}
