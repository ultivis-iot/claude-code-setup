#!/usr/bin/env node
// plan-status: Plan/Step 진행 상태 기록·조회 CLI. 셸에서는 wbs(인자 없이 = TUI). 사용법은 --help.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ps from './lib/plan-status.mjs';
import { runTui } from './lib/plan-status-tui.mjs';
import { importWorktrees } from './lib/plan-status-import.mjs';

const HELP = `wbs [명령] [옵션]   (셸 함수 wbs·plan-status, 에이전트는 node <설치 루트>/scripts/plan-status.mjs)

보기 (사람용)
  (명령 없음)                              TUI. 간트(시간축) 화면, t 로 표 화면 (터미널이 아니면 한 화면 출력)
  list [--json]                            모든 Task 한 줄 요약
  show [--json]                            현재 worktree Task 의 트리·주의 필요 항목
  tui [--once]                             명령 없음과 같음 (--once: 한 화면만 출력)
  import [worktree 경로...]                wbs 기록 없이 이미 진행 중인 worktree 를 등록(경로 없으면 현재 디렉터리).
                                           진행 상태는 볼 때마다 Plan 문서·git·PR 로 추정(직접 등록한 기록은 건드리지 않음)
  prune [--days 30] [--include-stopped] [--yes]
                                           끝난 Task 기록 중 오래된 것 정리(--yes 없으면 목록만)
  remove [--force] [--json] <key>...       고른 Task 기록 삭제(key 는 list --json 의 key). 진행 중인 Task 는 --force 가 있어야 지움

기록 (에이전트용, 기본 대상은 현재 디렉터리의 tmp/plan-status, --dir 로 지정)
  link [--worktree 경로]                   중앙 저장소를 만들고 <worktree>/tmp/plan-status 심볼릭 링크 생성
  init --file plan.json [--activity hook|files]
                                           Plan 등록(개정 1). intent·steps 필수, story·Step 의 detail·verify 선택.
                                           Hook 이 없는 에이전트는 --activity files
  activity hook|files                      정체 판정의 활동 기준 변경
  revise --file plan.json --reason 사유 [--approve]
                                           개정본 추가. Step 추가·삭제·문구 변경은 사용자 승인 필요(--approve)
  approve <개정번호> / reject <개정번호>   승인 대기 개정 처리
  step start|done|fail <id> [--note 메모] [--agent 이름]
  step block <id> --type decision|dependency|external|error --reason 사유
  step note <id> --note 메모                상태·담당·경과는 그대로 두고 메모만 남김
  touch                                    활동 시각 갱신(Hook 용, 출력 없음)

공통: --store 경로(중앙 저장소 재정의, 또는 PLAN_STATUS_STORE)
`;

// 값을 받는 옵션: 값이 없거나 다음 토큰이 -- 로 시작하면 사용법 오류(--store 값이 빠진 채 기본 저장소를 여는 일을 막는다). 메모·사유(--note·--reason)는 자유 문장이라 제외.
// '--' 단독 토큰 뒤는 모두 위치 인자다(key 가 --로 시작해도 넘길 수 있음)
const FREE_TEXT = ['note', 'reason'];
function parse(argv) {
  const positional = []; const options = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['json', 'approve', 'help', 'once', 'yes', 'include-stopped', 'force'].includes(key)) options[key] = true;
      else {
        const value = argv[++i];
        if (!FREE_TEXT.includes(key) && (value === undefined || value === '' || value.startsWith('--'))) throw new ps.PlanStatusError('--' + key + ' 에 값이 필요합니다');
        options[key] = value;
      }
    } else positional.push(a);
  }
  return { positional, options };
}
const readInput = (file) => { if (!file) throw new ps.PlanStatusError('--file 이 필요합니다'); try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new ps.PlanStatusError(file + ' 을(를) 읽을 수 없습니다: ' + e.message); } };
const SYMBOL = ps.STATE_SYMBOL;
const FLAG_LABEL = ps.FLAG_LABEL;

export function renderShow(info, title = '') {
  const lines = [];
  lines.push((title ? title + '  ' : '') + 'r' + info.revision + (info.pending_revisions.length ? ' (승인 대기 r' + info.pending_revisions.join(', r') + ')' : '') + '  ' + info.progress.done + '/' + info.progress.total + ' (' + info.progress.percent + '%)');
  for (const agent of info.agents) {
    lines.push('└ ' + agent.agent + '  ' + agent.done + '/' + agent.total);
    for (const s of info.steps.filter((x) => x.agent === agent.agent)) {
      const extra = ps.stepExtras(s);
      lines.push('   ' + SYMBOL[s.state] + ' ' + s.id + ' ' + s.title + (extra.length ? '  [' + extra.join(', ') + ']' : ''));
      if (s.blocker) lines.push('       ' + s.blocker.type + ': ' + s.blocker.reason);
    }
  }
  if (info.superseded.length) lines.push('폐기된 Step: ' + info.superseded.join(', '));
  return lines.map(ps.clean).join('\n');
}

// --dir 이 없으면 현재 worktree 의 tmp/plan-status(link 로 만든 링크)를 쓴다. 없으면 만들지 않고 멈춘다(메인 체크아웃 등에 실수로 쓰지 않게).
// readOnly(show): 링크가 없으면 wbs import 로 등록한 이 worktree 의 기록(같은 경로·같은 브랜치)을 중앙 저장소에서 찾아 읽는다.
function importedRecordOf(cwd) {
  try {
    const worktree = fs.realpathSync(cwd);
    const { key } = ps.resolveKey(worktree);
    const dir = path.join(ps.storeRoot(), key);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
    if (meta?.source !== 'imported' || meta.worktree_path !== worktree) return null;
    if (meta.branch && meta.branch !== ps.currentBranch(worktree)) return null;
    return ps.isInsideStore(dir) ? dir : null;
  } catch { return null; }
}
function resolveDir(options, { readOnly = false } = {}) {
  if (options.dir) return options.dir;
  const dir = path.join(process.cwd(), 'tmp', 'plan-status');
  const imported = readOnly && !fs.existsSync(dir) ? importedRecordOf(process.cwd()) : null;
  if (imported) return imported;
  if (!fs.existsSync(dir)) throw new ps.PlanStatusError(dir + ' 이(가) 없습니다. 작업 worktree 루트에서 실행하거나 먼저 plan-status link 를 실행하세요');
  // 저장소에 커밋된, 다른 곳을 가리키는 링크를 따라 쓰지 않는다
  if (!ps.isInsideStore(dir)) throw new ps.PlanStatusError(dir + ' 이(가) 중앙 저장소(' + ps.storeRoot() + ')를 가리키지 않습니다. plan-status link 로 다시 연결하거나 --dir 로 지정하세요');
  return dir;
}

// PR 을 보여 주는 명령(list·show·tui --once·import·prune)은 비동기 조회를 기다려야 해서 main 은 Promise(종료 코드)를 돌려준다
export async function main(argv, io = { out: (s) => console.log(s), err: (s) => console.error(s) }) {
  let parsed;
  try { parsed = parse(argv); } catch (error) { if (error instanceof ps.PlanStatusError) { io.err('오류: ' + error.message); return 1; } throw error; }
  const { positional, options } = parsed;
  if (options.store) process.env.PLAN_STATUS_STORE = options.store;
  const [command, sub, third] = positional;
  if (options.help || command === 'help') { io.out(HELP); return 0; }
  // 인자 없이 실행하면 TUI(터미널이 아니면 한 화면 출력)
  try {
    switch (command || 'tui') {
      case 'link': { const r = ps.link(options.worktree || process.cwd()); io.out((r.created ? '연결: ' : '이미 연결됨: ') + r.linkPath + ' → ' + r.dir); return 0; }
      case 'init': {
        if (options.activity && !ps.ACTIVITY_SOURCES.includes(options.activity)) throw new ps.PlanStatusError('활동 기준(--activity) 은 ' + ps.ACTIVITY_SOURCES.join('/') + ' 중 하나여야 합니다');
        const dir = resolveDir(options);
        // --dir 없이 현재 worktree 에서 실행하면 기록이 이 worktree·브랜치의 것인지 확인한다(link 와 같은 기준)
        const context = options.dir ? {} : { worktree: fs.realpathSync(process.cwd()), branch: ps.currentBranch(process.cwd()) };
        const p = ps.initPlan(dir, readInput(options.file), new Date(), context);
        if (options.activity) ps.setActivitySource(dir, options.activity);
        io.out('Plan 등록: r' + p.revision + ' (' + p.steps.length + ' Step), 활동 기준: ' + ps.activitySource(dir)); return 0;
      }
      case 'activity': { ps.setActivitySource(resolveDir(options), sub); io.out('활동 기준: ' + sub); return 0; }
      case 'revise': {
        const { plan, change } = ps.revisePlan(resolveDir(options), readInput(options.file), { reason: options.reason, approved: !!options.approve });
        if (plan.approval === 'approved') io.out('개정 r' + plan.revision + ' 적용 (' + (plan.revision_info.approved_by === 'auto' ? '자동 승인' : '사용자 승인') + ')');
        else { io.out('개정 r' + plan.revision + ' 승인 대기. 사유:\n- ' + change.reasons.join('\n- ') + '\n사용자 확인 후: plan-status approve ' + plan.revision); }
        return 0;
      }
      case 'approve': { const p = ps.approveRevision(resolveDir(options), Number(sub)); io.out('개정 r' + p.revision + ' 승인'); return 0; }
      case 'reject': { const p = ps.rejectRevision(resolveDir(options), Number(sub)); io.out('개정 r' + p.revision + ' 거부'); return 0; }
      case 'step': {
        if (sub === 'note') {
          if (!third) throw new ps.PlanStatusError('사용법: step note <id> --note 메모');
          ps.noteStep(resolveDir(options), { stepId: third, agent: options.agent, note: options.note });
          io.out(third + ' 메모 기록'); return 0;
        }
        const to = { start: 'IN_PROGRESS', done: 'DONE', fail: 'FAILED', block: 'BLOCKED' }[sub];
        if (!to || !third) throw new ps.PlanStatusError('사용법: step start|done|fail|block|note <id>');
        ps.transition(resolveDir(options), { stepId: third, to, agent: options.agent, type: options.type, reason: options.reason, note: options.note });
        io.out(third + ' → ' + to); return 0;
      }
      case 'touch': {
        // Hook 용: 현재 디렉터리에서 위로 올라가며 tmp/plan-status 를 찾는다. 없으면 아무것도 하지 않는다.
        // Claude Code hook 은 stdin JSON 으로 cwd 를 넘긴다. 있으면 그 위치를 먼저 쓴다(세션 cwd 와 작업 위치가 다를 수 있음).
        let start = process.cwd();
        if (!process.stdin.isTTY) {
          try {
            const input = fs.readFileSync(0, 'utf8').trim();
            const cwd = input ? JSON.parse(input)?.cwd : null;
            if (typeof cwd === 'string' && fs.existsSync(cwd)) start = cwd;
          } catch { /* hook 입력이 아니면 현재 디렉터리를 쓴다 */ }
        }
        let dir = options.dir || null;
        for (let cur = start; !dir; cur = path.dirname(cur)) {
          const candidate = path.join(cur, 'tmp', 'plan-status');
          if (fs.existsSync(candidate)) dir = candidate;
          else if (path.dirname(cur) === cur) break;
        }
        // 도구 호출마다 실행되므로 30초 안에 이미 기록했으면 쓰지 않는다(정체 기준은 분 단위라 충분하고, 느린 디스크에서 호출마다 쓰기 비용을 줄인다).
        // hook 은 모든 저장소에서 실행되므로, --dir 없이 찾은 위치는 중앙 저장소 아래일 때만 쓴다.
        if (dir && fs.existsSync(dir) && (options.dir || ps.isInsideStore(dir))) {
          let recent = false;
          try { recent = Date.now() - fs.statSync(path.join(dir, 'activity.json')).mtimeMs < 30000; } catch { /* 아직 없음 */ }
          if (!recent) ps.touch(dir);
        }
        return 0;
      }
      case 'show': {
        const info = await ps.analyzeAsync(resolveDir(options, { readOnly: true }));
        if (!info) throw new ps.PlanStatusError('Plan 이 없습니다');
        io.out(options.json ? JSON.stringify(info, null, 2) : renderShow(info)); return 0;
      }
      case 'tui': { await runTui({ once: !!options.once }); return 0; }
      case 'prune': {
        const days = options.days === undefined ? 30 : Number(options.days);
        const picked = await ps.prune(ps.storeRoot(), { days, includeStopped: !!options['include-stopped'], apply: !!options.yes });
        if (!picked.length) { io.out('정리할 기록이 없습니다 (' + days + '일 기준)'); return 0; }
        for (const p of picked) io.out(ps.clean((options.yes ? '삭제: ' : '대상: ') + p.lifecycle + '  ' + p.key + '  마지막 활동 ' + (p.last_activity || '-')));
        if (!options.yes) io.out('지우려면 --yes 를 붙여 다시 실행하세요');
        return 0;
      }
      case 'remove': {
        const keys = positional.slice(1);
        if (!keys.length) throw new ps.PlanStatusError('사용법: remove [--force] [--json] [--] <key>...  (key 는 list --json 의 key)');
        const r = ps.removeTasks(ps.storeRoot(), keys, { force: !!options.force });
        if (options.json) io.out(JSON.stringify(r));
        else {
          for (const x of r.removed) io.out(ps.clean('삭제: ' + x.lifecycle + '  ' + x.key));
          for (const x of r.refused) io.out(ps.clean('건너뜀: ' + x.key + '  (' + (ps.REMOVE_REASON_LABEL[x.reason] || x.reason) + (x.reason === 'in_progress' ? ', --force 필요' : '') + ')'));
        }
        return r.refused.length ? 1 : 0;
      }
      case 'import': {
        const targets = positional.slice(1).length ? positional.slice(1) : [process.cwd()];
        // 등록은 경로마다 하고 PR 조회는 한 번에 병렬로(동시 4건, 전체 상한 10초)
        let failed = 0;
        for (const r of await importWorktrees(targets, { store: ps.storeRoot() })) {
          if (r.error) { failed++; io.err(ps.clean('오류: ' + r.worktree + ': ' + r.error.message)); continue; }
          io.out(ps.clean(r.skipped ? '건너뜀  ' + r.worktree + '  (' + r.skipped + ')' : '가져옴  ' + r.key + '  ' + r.phase));
        }
        return failed ? 1 : 0;
      }
      case 'list': {
        const tasks = await ps.listTasksAsync();
        if (options.json) { io.out(JSON.stringify(tasks, null, 2)); return 0; }
        if (!tasks.length) { io.out('등록된 Plan 이 없습니다'); return 0; }
        for (const t of tasks) io.out(ps.clean(t.lifecycle + '  ' + t.key + '  r' + t.revision + '  ' + t.progress.done + '/' + t.progress.total + ' (' + t.progress.percent + '%)' + (t.source === 'imported' ? '  [추정] ' + t.phase : '') + (t.attention.length ? '  ! ' + t.attention.map((a) => a.step + ':' + FLAG_LABEL[a.flag]).join(', ') : '')));
        return 0;
      }
      default: throw new ps.PlanStatusError('알 수 없는 명령: ' + command + ' (wbs help)');
    }
  } catch (error) {
    if (error instanceof ps.PlanStatusError) { io.err('오류: ' + error.message); return 1; }
    throw error;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((e) => { console.error(e?.message ?? e); process.exitCode = 1; });
