// plan-status TUI: 모든 Task 를 Task → Sub-agent → Step 트리로 보여준다. 외부 의존성 없음.
import fs from 'node:fs';
import path from 'node:path';
import * as ps from './plan-status.mjs';

const ANSI = { reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m', red: '\x1b[31m', yellow: '\x1b[33m', green: '\x1b[32m', cyan: '\x1b[36m', rev: '\x1b[7m' };
const DETAIL_LINES = 7;

// ---- 문자 폭(한글 등 전각 문자는 2칸) ----
function charWidth(code) {
  if (code === 0) return 0;
  if ((code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6)) return 2;
  return 1;
}
export function cellWidth(text) { let w = 0; for (const ch of text) w += charWidth(ch.codePointAt(0)); return w; }
export function fit(text, width) {
  let out = ''; let w = 0;
  for (const ch of text) { const cw = charWidth(ch.codePointAt(0)); if (w + cw > width) break; out += ch; w += cw; }
  return out + ' '.repeat(Math.max(0, width - w));
}

// ---- 상태·행 구성 ----
export function initState() { return { open: new Set(), seen: new Set(), cursor: 0, top: 0, onlyAttention: false }; }
function syncState(state, tasks) {
  for (const task of tasks) {
    if (state.seen.has(task.key)) continue;
    state.seen.add(task.key);
    if (task.lifecycle !== '종료') { state.open.add('t:' + task.key); for (const a of task.agents) state.open.add('a:' + task.key + ':' + a.agent); }
  }
}
export function buildRows(tasks, state) {
  syncState(state, tasks);
  const rows = [];
  const shown = state.onlyAttention ? tasks.filter((t) => t.attention.length) : tasks;
  for (const task of shown) {
    const tid = 't:' + task.key;
    const taskIndex = rows.length;
    rows.push({ id: tid, kind: 'task', depth: 0, parent: -1, task, expandable: true });
    if (!state.open.has(tid) && !state.onlyAttention) continue;
    for (const agent of task.agents) {
      const aid = 'a:' + task.key + ':' + agent.agent;
      const steps = task.steps.filter((s) => s.agent === agent.agent && (!state.onlyAttention || s.flags.length));
      if (!steps.length) continue;
      const agentIndex = rows.length;
      rows.push({ id: aid, kind: 'agent', depth: 1, parent: taskIndex, task, agent, expandable: true });
      if (!state.open.has(aid) && !state.onlyAttention) continue;
      for (const step of steps) rows.push({ id: 's:' + task.key + ':' + step.id, kind: 'step', depth: 2, parent: agentIndex, task, agent, step, expandable: false });
    }
  }
  return rows;
}
export function handleKey(state, key, rows) {
  const last = rows.length - 1;
  const row = rows[state.cursor];
  const toggle = (open) => { if (row?.expandable) { if (open === undefined ? !state.open.has(row.id) : open) state.open.add(row.id); else state.open.delete(row.id); } };
  switch (key) {
    case 'q': case '\x03': return { quit: true };
    case 'up': case 'k': state.cursor = Math.max(0, state.cursor - 1); break;
    case 'down': case 'j': state.cursor = Math.min(Math.max(0, last), state.cursor + 1); break;
    case 'g': state.cursor = 0; break;
    case 'G': state.cursor = Math.max(0, last); break;
    case 'right': toggle(true); break;
    case 'enter': case 'space': toggle(); break;
    case 'left': if (row?.expandable && state.open.has(row.id)) toggle(false); else if (row && row.parent >= 0) state.cursor = row.parent; break;
    case 'a': state.onlyAttention = !state.onlyAttention; state.cursor = 0; state.top = 0; break;
    default: break;
  }
  return { quit: false };
}
export function parseKeys(chunk) {
  const map = { '\x1b[A': 'up', '\x1b[B': 'down', '\x1b[C': 'right', '\x1b[D': 'left', '\r': 'enter', '\n': 'enter', ' ': 'space', '\x1bOA': 'up', '\x1bOB': 'down', '\x1bOC': 'right', '\x1bOD': 'left' };
  const keys = [];
  for (let i = 0; i < chunk.length;) {
    const seq = [chunk.slice(i, i + 3), chunk[i]].find((s) => map[s]);
    if (seq) { keys.push(map[seq]); i += seq.length; } else { keys.push(chunk[i]); i++; }
  }
  return keys;
}

// ---- 렌더링 ----
const bar = (done, total, size = 10) => { const filled = total ? Math.round((done / total) * size) : 0; return '█'.repeat(filled) + '░'.repeat(size - filled); };
function stepColor(step) {
  if (step.flags.some((f) => ['needs-decision', 'failed', 'blocked'].includes(f))) return 'red';
  if (step.flags.length) return 'yellow';
  return { DONE: 'green', IN_PROGRESS: 'cyan', PENDING: 'dim' }[step.state] || '';
}
function rowText(row, state) {
  const pad = '  '.repeat(row.depth);
  if (row.kind === 'task') {
    const t = row.task;
    const marker = state.open.has(row.id) || state.onlyAttention ? '▾' : '▸';
    const alerts = t.attention.length ? '  ! ' + [...new Set(t.attention.map((a) => ps.FLAG_LABEL[a.flag]))].join(', ') : '';
    return { text: pad + marker + ' ' + t.key + '  r' + t.revision + '  ' + bar(t.progress.done, t.progress.total) + ' ' + t.progress.done + '/' + t.progress.total + '  [' + t.lifecycle + ']' + (t.pending_revisions.length ? '  승인 대기 r' + t.pending_revisions.join(',r') : '') + alerts, color: t.attention.some((a) => ['needs-decision', 'failed', 'blocked'].includes(a.flag)) ? 'red' : t.attention.length ? 'yellow' : t.lifecycle === '종료' ? 'green' : 'bold' };
  }
  if (row.kind === 'agent') return { text: pad + (state.open.has(row.id) || state.onlyAttention ? '▾' : '▸') + ' ' + row.agent.agent + '  ' + row.agent.done + '/' + row.agent.total, color: '' };
  const s = row.step;
  const extra = [];
  if (s.elapsed_minutes !== null) extra.push(s.elapsed_minutes + '분');
  if (s.attempts) extra.push('시도 ' + s.attempts);
  for (const f of s.flags) extra.push(ps.FLAG_LABEL[f]);
  return { text: pad + ps.STATE_SYMBOL[s.state] + ' ' + s.id + ' ' + s.title + (extra.length ? '  [' + extra.join(', ') + ']' : ''), color: stepColor(s) };
}
function detailLines(row) {
  if (!row) return ['(표시할 항목이 없습니다)'];
  const t = row.task;
  if (row.kind === 'task') {
    let meta = {};
    try { meta = JSON.parse(fs.readFileSync(path.join(t.dir, 'meta.json'), 'utf8')); } catch { /* 없음 */ }
    return ['의도: ' + t.intent, 'Issue: ' + (t.task?.issue_url || '-'), 'worktree: ' + (meta.worktree_path || '-') + (t.alive ? '' : ' (삭제됨)'), '개정 ' + t.revisions + '회, 마지막 활동: ' + (t.last_activity || '-')];
  }
  if (row.kind === 'agent') return ['Sub-agent: ' + row.agent.agent, '진행: ' + row.agent.done + '/' + row.agent.total];
  const s = row.step;
  const lines = [s.id + '  ' + s.title, '상태: ' + s.state + (s.elapsed_minutes !== null ? '  경과 ' + s.elapsed_minutes + '분' : '') + (s.est_minutes ? '  예상 ' + s.est_minutes + '분' : '') + (s.attempts ? '  시도 ' + s.attempts : '')];
  if (s.depends_on.length) lines.push('선행: ' + s.depends_on.join(', '));
  if (s.blocker) lines.push('막힘(' + s.blocker.type + '): ' + s.blocker.reason);
  if (s.note) lines.push('메모: ' + s.note);
  const events = ps.readStatuses(t.dir).flatMap((st) => st.events || []).filter((e) => e.step === s.id).slice(-2);
  for (const e of events) lines.push(e.at.slice(11, 19) + ' ' + e.from + ' → ' + e.to + (e.reason ? ' (' + e.reason + ')' : ''));
  return lines;
}
export function render(tasks, state, { width = 80, height = 24, color = true } = {}) {
  const rows = buildRows(tasks, state);
  state.cursor = Math.min(state.cursor, Math.max(0, rows.length - 1));
  const bodyHeight = Math.max(3, height - 2 - DETAIL_LINES);
  if (state.cursor < state.top) state.top = state.cursor;
  if (state.cursor >= state.top + bodyHeight) state.top = state.cursor - bodyHeight + 1;
  const paint = (text, name, selected) => {
    if (!color) return text;
    const code = selected ? ANSI.rev : '';
    return code + (name ? ANSI[name] || '' : '') + text + ANSI.reset;
  };
  const alertCount = tasks.filter((t) => t.attention.length).length;
  const out = [paint(fit('Plan 현황  ' + tasks.length + '개 Task · 주의 필요 ' + alertCount + (state.onlyAttention ? '  (주의 항목만)' : ''), width), 'bold', false)];
  const body = rows.slice(state.top, state.top + bodyHeight);
  if (!rows.length) body.push({ kind: 'empty' });
  for (let i = 0; i < bodyHeight; i++) {
    const row = body[i];
    if (!row) { out.push(' '.repeat(width)); continue; }
    if (row.kind === 'empty') { out.push(fit(tasks.length ? '주의가 필요한 항목이 없습니다' : '등록된 Plan 이 없습니다 (' + ps.storeRoot() + ')', width)); continue; }
    const { text, color: name } = rowText(row, state);
    out.push(paint(fit(text, width), name, state.top + i === state.cursor));
  }
  out.push(paint('─'.repeat(width), 'dim', false));
  const detail = detailLines(rows[state.cursor]);
  for (let i = 0; i < DETAIL_LINES - 1; i++) out.push(fit(detail[i] || '', width));
  out.push(paint(fit('↑↓ 이동  →/Enter 펼침  ← 접기  a 주의만  r 새로고침  q 종료', width), 'dim', false));
  return out;
}

// ---- 실행 ----
export function runTui({ once = false, stdin = process.stdin, stdout = process.stdout } = {}) {
  const state = initState();
  const frame = () => render(ps.listTasks(), state, { width: stdout.columns || 100, height: stdout.rows || 30, color: !process.env.NO_COLOR && stdout.isTTY });
  if (once || !stdin.isTTY || !stdout.isTTY) { stdout.write(frame().join('\n') + '\n'); return; }
  const draw = () => stdout.write('\x1b[H' + frame().join('\x1b[K\n') + '\x1b[K');
  const finish = () => { clearInterval(timer); stdin.setRawMode(false); stdin.pause(); stdout.write('\x1b[?25h\x1b[?1049l'); };
  stdout.write('\x1b[?1049h\x1b[?25l');
  stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
  const timer = setInterval(draw, 1000);
  stdout.on('resize', draw);
  stdin.on('data', (chunk) => {
    for (const key of parseKeys(chunk)) {
      if (key === 'r') continue;
      const result = handleKey(state, key, buildRows(ps.listTasks(), state));
      if (result.quit) { finish(); return; }
    }
    draw();
  });
  draw();
}
