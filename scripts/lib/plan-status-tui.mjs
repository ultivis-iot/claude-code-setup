// plan-status TUI(셸 wbs). 외부 의존성 없음. 화면은 간트(기본)와 표 두 가지이고 t 로 바꾼다.
// 간트 화면: 왼쪽 Story·Task·Step·담당, 오른쪽 시간축 막대(실제 구간·예정 구간·지금 세로선).
// 표 화면: 행마다 단계 진행 막대(칸 하나 = Step 하나), 현재 단계, 담당, 경과, 주의 열. 하단에 선택한 Task 의 단계 흐름.
// 상세 화면: Step 행에서 Enter. 내용(detail), 완료 기준(verify), 막힌 사유, 기록(상태 변경·메모).
// 플랜 화면: 표에서 Story·Task 행 Enter, 간트에서 s(Story)·p(Task). Story 플랜은 Task 목록, Task 플랜은 의도·개정·모든 Step. state.pages 스택에 쌓고 Esc/← 로 한 단계씩 돌아간다.
import * as ps from './plan-status.mjs';
import { createPrLookups, refreshPullRequests, ghPullRequest } from './plan-status-import.mjs';

const ANSI = { reset: '\x1b[0m', dim: '\x1b[2m', bold: '\x1b[1m', red: '\x1b[31m', yellow: '\x1b[33m', green: '\x1b[32m', cyan: '\x1b[36m', blue: '\x1b[34m', sel: '\x1b[48;5;238m' };
const PANEL_LINES = 6;
const NO_STORY = '(Story 없음)';
const ACTIVE = ['IN_PROGRESS', 'BLOCKED', 'FAILED'];
const STATE_LABEL = { DONE: '완료', IN_PROGRESS: '진행 중', BLOCKED: '막힘', FAILED: '실패', PENDING: '대기' };
const SEGMENT = { DONE: ['█', 'green'], IN_PROGRESS: ['▶', 'yellow'], BLOCKED: ['■', 'red'], FAILED: ['■', 'red'], PENDING: ['·', 'dim'] };

// ---- 문자 폭(한글 등 전각 문자는 2칸) ----
function charWidth(code) {
  if (code === 0) return 0;
  if ((code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6)) return 2;
  return 1;
}
export function cellWidth(text) { let w = 0; for (const ch of text) w += charWidth(ch.codePointAt(0)); return w; }
function cut(text, width) {
  let out = ''; let w = 0;
  for (const ch of ps.clean(text)) { const cw = charWidth(ch.codePointAt(0)); if (w + cw > width) break; out += ch; w += cw; }
  return { out, w };
}
export function fit(text, width) { const { out, w } = cut(text, width); return out + ' '.repeat(Math.max(0, width - w)); }
// 줄 하나를 [글자, 색] 조각들로 만든다. 폭을 넘는 부분은 자르고 남는 칸은 공백으로 채운다.
// 선택 행은 배경색만 바꾼다. 반전(\x1b[7m)은 █ 막대를 배경색으로 칠해 막대가 가늘게 보이게 한다.
function line(parts, width, { color, selected = false } = {}) {
  let out = ''; let used = 0;
  for (const [text, name] of parts) {
    if (used >= width) break;
    const { out: piece, w } = cut(text, width - used);
    used += w;
    out += color && (selected || name) ? (selected ? ANSI.sel : '') + (ANSI[name] || '') + piece + ANSI.reset : piece;
  }
  const pad = ' '.repeat(Math.max(0, width - used));
  return out + (color && selected ? ANSI.sel + pad + ANSI.reset : pad);
}
function wrap(text, width) {
  const out = [];
  for (const raw of String(text).split('\n')) {
    let rest = raw;
    if (!rest) { out.push(''); continue; }
    while (rest) { const { out: piece } = cut(rest, width); out.push(piece); rest = rest.slice(piece.length); if (!piece) break; }
  }
  return out;
}
function clock(iso, now) {
  const d = new Date(iso); const p = (n) => String(n).padStart(2, '0');
  const same = d.toDateString() === now.toDateString();
  return (same ? '' : p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ') + p(d.getHours()) + ':' + p(d.getMinutes());
}

// ---- Story 묶음과 행 구성 ----
export function groupStories(tasks) {
  const map = new Map();
  // 같은 Story 안에서는 먼저 시작한 Task 가 위로 온다(시작 전 Task 는 아래)
  const first = (t) => Math.min(...t.steps.map((s) => (s.started_at ? new Date(s.started_at).getTime() : Infinity)));
  tasks = [...tasks].sort((a, b) => first(a) - first(b) || a.key.localeCompare(b.key));
  for (const t of tasks) { const name = t.story || NO_STORY; if (!map.has(name)) map.set(name, []); map.get(name).push(t); }
  return [...map.entries()].sort(([a], [b]) => (a === NO_STORY) - (b === NO_STORY) || a.localeCompare(b)).map(([name, list]) => ({
    name, tasks: list, steps: list.flatMap((t) => t.steps), attention: list.flatMap((t) => t.attention),
    done: list.every((t) => t.lifecycle === '종료'),
  }));
}
export function initState({ mode = 'gantt' } = {}) { return { mode, open: new Set(), seen: new Set(), cursor: 0, top: 0, onlyAttention: false, view: null, pages: [], scroll: 0, scale: null, shift: 0, confirm: null, notice: null }; }
function syncState(state, stories) {
  for (const story of stories) {
    const sid = 'g:' + story.name;
    if (!state.seen.has(sid)) { state.seen.add(sid); if (!story.done) state.open.add(sid); }
    for (const t of story.tasks) if (!state.seen.has(t.key)) { state.seen.add(t.key); if (t.lifecycle !== '종료') state.open.add('t:' + t.key); }
  }
}
export function buildRows(tasks, state) {
  const stories = groupStories(tasks);
  syncState(state, stories);
  const rows = [];
  if (state.mode === 'gantt') {
    // 간트: 모든 Step 을 한 줄씩. Story·Task 이름은 묶음의 첫 줄에만 쓴다.
    for (const story of stories) for (const [ti, task] of story.tasks.entries()) task.steps.forEach((step, si) => {
      if (state.onlyAttention && !step.flags.length) return;
      const prev = rows[rows.length - 1];
      rows.push({ id: 's:' + task.key + ':' + step.id, kind: 'step', depth: 2, parent: -1, story, task, step, expandable: false, firstOfStory: !prev || prev.story !== story, firstOfTask: !prev || prev.task !== task });
    });
    return rows;
  }
  const all = state.onlyAttention;
  for (const story of stories) {
    if (all && !story.attention.length) continue;
    const sid = 'g:' + story.name; const storyIndex = rows.length;
    rows.push({ id: sid, kind: 'story', depth: 0, parent: -1, story, expandable: true });
    if (!all && !state.open.has(sid)) continue;
    for (const task of story.tasks) {
      if (all && !task.attention.length) continue;
      const tid = 't:' + task.key; const taskIndex = rows.length;
      rows.push({ id: tid, kind: 'task', depth: 1, parent: storyIndex, story, task, expandable: true });
      if (!all && !state.open.has(tid)) continue;
      for (const step of task.steps) if (!all || step.flags.length) rows.push({ id: 's:' + task.key + ':' + step.id, kind: 'step', depth: 2, parent: taskIndex, story, task, step, expandable: false });
    }
  }
  return rows;
}
// 플랜 화면 열기. 표에서는 Story·Task 행, 간트에서는 선택한 Step 행의 Task·Story.
function openPage(state, kind, row) {
  if (kind === 'story') { if (!row.story || row.story.name === NO_STORY && state.mode === 'gantt') return; state.pages = [{ kind, name: row.story.name, cursor: 0, scroll: 0, follow: true }]; }
  else if (row.task) state.pages = [{ kind, key: row.task.key, cursor: 0, scroll: 0, follow: true }];
}
function pageKey(state, key, tasks) {
  const page = state.pages[state.pages.length - 1];
  const count = page.kind === 'story' ? (groupStories(tasks).find((s) => s.name === page.name)?.tasks.length ?? 0) : (tasks.find((t) => t.key === page.key)?.steps.length ?? 0);
  const move = (to) => { page.cursor = Math.max(0, Math.min(Math.max(0, count - 1), to)); page.follow = true; };
  switch (key) {
    case 'up': case 'k': move(page.cursor - 1); break;
    case 'down': case 'j': move(page.cursor + 1); break;
    case 'g': move(0); break;
    case 'G': move(count - 1); break;
    case 'pgup': page.scroll = Math.max(0, page.scroll - Math.max(1, (page.body || 10) - 1)); page.follow = false; break;
    case 'pgdn': page.scroll += Math.max(1, (page.body || 10) - 1); page.follow = false; break;
    case 'esc': case 'left': state.pages.pop(); break;
    case 'enter': case 'right': {
      if (page.kind === 'story') { const t = groupStories(tasks).find((s) => s.name === page.name)?.tasks[page.cursor]; if (t) state.pages.push({ kind: 'task', key: t.key, cursor: 0, scroll: 0, follow: true }); }
      else { const step = tasks.find((t) => t.key === page.key)?.steps[page.cursor]; if (step) { state.view = { key: page.key, step: step.id }; state.scroll = 0; } }
      break;
    }
    default: break;
  }
}
// 기록 삭제 확인 줄. 삭제 대상은 d 를 누른 시점의 Task 키로 고정한다(1초 갱신으로 목록이 바뀌어도 대상은 그대로)
function startRemove(state, row, mode) {
  if (mode === 'table' && row?.kind === 'step') return;
  const list = row?.kind === 'story' ? row.story.tasks : row?.task ? [row.task] : [];
  if (!list.length) return;
  // 확인 줄은 name(전체 key 또는 Story 이름)만 폭에 맞춰 줄이고 질문과 (y/N) 은 항상 남긴다
  const confirm = row.kind === 'story'
    ? { keys: list.map((t) => t.key), stage: 'first', pre: 'Story ', name: row.story.name, post: '의 Task ' + list.length + '개 기록을 지울까요? (y/N)' }
    : { keys: list.map((t) => t.key), stage: 'first', pre: '', name: row.task.key, post: ' 기록을 지울까요? (y/N)' };
  // 질문과 (y/N) 이 폭에 들어가지 않으면(진행 중인 Task 가 있으면 두 번째 확인 문구도) 확인을 띄우지 않고 알린다
  const need = Math.max(cellWidth(confirm.pre + confirm.post), list.some((t) => t.lifecycle === '진행') ? cellWidth(forceQuestion(list.length)) : 0) + 1;
  if (state.width && need > state.width) { state.notice = NARROW_NOTICE; return; }
  state.confirm = { ...confirm, need };
}
// 확인 대기 중의 키. y 만 진행하고 나머지(q 포함)는 취소한다. 진행 중인 Task 가 있으면 첫 y 뒤에 한 번 더 묻는다.
// 두 번째 확인을 띄울 때 진행 중인 Task 의 key 집합(forceKeys)을 고정하고, 마지막 y 에서는 그 집합만 force 로 지운다(확인하는 사이 새로 진행이 된 Task 는 거부됨).
// 실제 삭제는 하지 않고 { remove: { keys, forceKeys } } 로 알린다(runTui 가 주입된 삭제 함수로 처리)
const NARROW_NOTICE = '좁아서 삭제 불가';
const forceQuestion = (n) => '진행 중인 Task ' + n + '개가 포함됩니다. 정말 지울까요? (y/N)';
function confirmKey(state, key, tasks) {
  const c = state.confirm; state.confirm = null;
  if (key !== 'y') return { quit: false };
  // 확인이 떠 있는 동안 터미널이 좁아져 마지막으로 그린 질문이 잘렸으면 y 를 승인으로 받지 않고 취소한다(startRemove 와 같은 폭 기준)
  const need = c.stage === 'force' ? cellWidth(forceQuestion(c.forceKeys.length)) + 1 : c.need;
  if (state.width && need > state.width) { state.notice = NARROW_NOTICE; return { quit: false }; }
  if (c.stage === 'first') {
    const forceKeys = tasks.filter((t) => c.keys.includes(t.key) && t.lifecycle === '진행').map((t) => t.key);
    if (forceKeys.length) {
      if (state.width && cellWidth(forceQuestion(forceKeys.length)) + 1 > state.width) { state.notice = NARROW_NOTICE; return { quit: false }; }
      state.confirm = { ...c, stage: 'force', forceKeys }; return { quit: false };
    }
    return { quit: false, remove: { keys: c.keys, forceKeys: [] } };
  }
  return { quit: false, remove: { keys: c.keys, forceKeys: c.forceKeys } };
}
export function confirmText(state, width = Infinity) {
  const c = state.confirm;
  if (!c) return state.notice || '';
  if (c.stage === 'force') return forceQuestion(c.forceKeys.length);
  const room = width - 1 - cellWidth(c.pre + c.post);
  const name = cellWidth(c.name) <= room ? c.name : room >= 2 ? cut(c.name, room - 1).out + '…' : '';
  return c.pre + name + c.post;
}
export function handleKey(state, key, rows, tasks = []) {
  if (key === '\x03') return { quit: true };
  if (state.confirm) return confirmKey(state, key, tasks);
  state.notice = null;
  if (key === 'q') return { quit: true };
  if (!state.view && state.pages.length) { pageKey(state, key, tasks); return { quit: false }; }
  if (state.view) {
    if (key === 'up' || key === 'k') state.scroll = Math.max(0, state.scroll - 1);
    else if (key === 'down' || key === 'j') state.scroll += 1;
    else if (key === 'g') state.scroll = 0;
    else if (key === 'esc' || key === 'left' || key === 'enter') state.view = null;
    else if (key === 'pgup') state.scroll = Math.max(0, state.scroll - 10);
    else if (key === 'pgdn') state.scroll += 10;
    return { quit: false };
  }
  if (key === 'd') {
    // 대상은 마지막으로 그린 화면의 선택 행 식별자로 정한다(그린 뒤 목록 순서가 바뀌어도 다른 행을 지우지 않음). 그 행이 사라졌으면 확인을 띄우지 않는다
    const drawn = state.drawn && state.drawn.cursor === state.cursor ? state.drawn : null;
    const row = drawn ? rows.find((r) => r.id === drawn.id) : rows[state.cursor];
    // Story 행은 그릴 때의 하위 Task 구성과 지금 구성이 같을 때만(그 사이 Task 가 생기거나 사라졌으면 확인을 띄우지 않는다)
    // (순서만 바뀐 경우는 같은 구성)
    if (drawn?.keys && row?.kind === 'story' && [...drawn.keys].sort().join('\n') !== row.story.tasks.map((t) => t.key).sort().join('\n')) { state.notice = '목록이 바뀌어 다시 선택하세요'; return { quit: false }; }
    startRemove(state, row, state.mode);
    return { quit: false };
  }
  if (key === 't') { state.mode = state.mode === 'gantt' ? 'table' : 'gantt'; state.cursor = 0; state.top = 0; return { quit: false }; }
  if (state.mode === 'gantt') {
    if (key === '+' || key === '=') state.scale = Math.max(0, (state.scale ?? state.autoScale ?? 1) - 1);
    else if (key === '-' || key === '_') state.scale = Math.min(SCALES.length - 1, (state.scale ?? state.autoScale ?? 1) + 1);
    else if (key === 'left') { state.shift -= 8; return { quit: false }; }
    else if (key === 'right') { state.shift += 8; return { quit: false }; }
    else if (key === '0') { state.scale = null; state.shift = 0; }
    else if (key === 'p') { if (rows[state.cursor]) openPage(state, 'task', rows[state.cursor]); return { quit: false }; }
    else if (key === 's') { if (rows[state.cursor]) openPage(state, 'story', rows[state.cursor]); return { quit: false }; }
  }
  const last = rows.length - 1;
  const row = rows[state.cursor];
  const toggle = (open) => { if (row?.expandable) { if (open === undefined ? !state.open.has(row.id) : open) state.open.add(row.id); else state.open.delete(row.id); } };
  const openView = () => { state.view = { key: row.task.key, step: row.step.id }; state.scroll = 0; };
  switch (key) {
    case 'up': case 'k': state.cursor = Math.max(0, state.cursor - 1); break;
    case 'down': case 'j': state.cursor = Math.min(Math.max(0, last), state.cursor + 1); break;
    case 'g': state.cursor = 0; break;
    case 'G': state.cursor = Math.max(0, last); break;
    case 'right': if (row?.kind === 'step') openView(); else toggle(true); break;
    case 'enter': if (row?.kind === 'step') openView(); else if (row) openPage(state, row.kind, row); break;
    case 'space': if (row?.kind === 'step') openView(); else toggle(); break;
    case 'left': if (row?.expandable && state.open.has(row.id)) toggle(false); else if (row && row.parent >= 0) state.cursor = row.parent; break;
    case 'a': state.onlyAttention = !state.onlyAttention; state.cursor = 0; state.top = 0; break;
    default: break;
  }
  return { quit: false };
}
export function parseKeys(chunk) {
  const map = { '\x1b[5~': 'pgup', '\x1b[6~': 'pgdn', '\x1b[A': 'up', '\x1b[B': 'down', '\x1b[C': 'right', '\x1b[D': 'left', '\r': 'enter', '\n': 'enter', ' ': 'space', '\x1bOA': 'up', '\x1bOB': 'down', '\x1bOC': 'right', '\x1bOD': 'left', '\x1b': 'esc' };
  const keys = [];
  for (let i = 0; i < chunk.length;) {
    const seq = [chunk.slice(i, i + 4), chunk.slice(i, i + 3), chunk[i]].find((s) => map[s]);
    if (seq) { keys.push(map[seq]); i += seq.length; } else { keys.push(chunk[i]); i++; }
  }
  return keys;
}

// ---- 열 내용 ----
// 칸 하나가 Step 하나(Plan 순서). 폭에 여유가 있으면 Step 마다 최대 4칸으로 넓혀 그린다.
// 색을 쓰면 상태를 색으로 구분하는 막대(█, 대기 ░)로, 아니면 기호(█ ▶ ■ ·)로 그린다.
// 폭을 넘으면 앞쪽 완료 구간을 █×N 으로 줄인다.
const BLOCK = { DONE: '█', IN_PROGRESS: '█', BLOCKED: '█', FAILED: '█', PENDING: '░' };
export function segments(steps, width, { color = false } = {}) {
  const glyph = (s) => [color ? BLOCK[s.state] || '░' : (SEGMENT[s.state] || SEGMENT.PENDING)[0], (SEGMENT[s.state] || SEGMENT.PENDING)[1]];
  const per = steps.length ? Math.min(4, Math.floor(width / steps.length)) : 1;
  if (per >= 2) return steps.map((s) => { const [g, c] = glyph(s); return [g.repeat(per - 1) + ' ', c]; });
  let parts = steps.map(glyph);
  if (parts.length <= width) return parts;
  const lead = steps.findIndex((s) => s.state !== 'DONE');
  const doneLead = lead === -1 ? steps.length : lead;
  let head = [];
  if (doneLead > 1) { head = [['█×' + doneLead, 'green']]; parts = parts.slice(doneLead); }
  const room = width - head.reduce((n, [t]) => n + t.length, 0);
  if (parts.length > room) parts = [...parts.slice(0, Math.max(0, room - 1)), ['…', 'dim']];
  return [...head, ...parts];
}
// Task 이름 뒤에 '#이슈 PR #N' 을 짧게 붙인다(이슈 URL·pull_request 가 없으면 생략)
const taskLabel = (t) => { const issue = /\/issues\/(\d+)\/?$/.exec(t.task?.issue_url || ''); const pr = t.pull_request?.number; return { name: t.key.split('/').slice(1).join('/'), tag: [issue ? '#' + issue[1] : '', pr ? 'PR #' + pr : ''].filter(Boolean).join(' '), prTag: pr ? 'PR #' + pr : '' }; };
const taskName = (t) => { const { name, tag } = taskLabel(t); return name + (tag ? '  ' + tag : ''); };
// 폭 width 에 맞춘 Task 이름. 좁으면 이름을 먼저 줄이고(…) '#이슈 PR #N' 은 남긴다. 그것도 들어가지 않으면 앞에서부터 자른다
// 이름이 4칸도 남지 않으면 간격을 한 칸으로, 그래도 모자라면 이슈 번호를 빼고 PR 번호만 남긴다.
function taskNameFit(t, width, prefix = '') {
  const { name, tag, prTag } = taskLabel(t);
  if (!tag || cellWidth(prefix + taskName(t)) <= width) return fit(prefix + taskName(t), width);
  for (const [sep, label] of [['  ', tag], [' ', tag], [' ', prTag]]) {
    if (!label) continue;
    const room = width - cellWidth(prefix) - sep.length - cellWidth(label);
    if (room >= 4) return fit(prefix + (cellWidth(name) <= room ? name : cut(name, room - 1).out + '…') + sep + label, width);
  }
  return fit(prefix + taskName(t), width);
}
function current(steps, label = (s) => s.id + ' ' + s.title) {
  const active = steps.filter((s) => ACTIVE.includes(s.state));
  if (active.length) return label(active[0]) + (active.length > 1 ? ' 외 ' + (active.length - 1) : '');
  if (steps.every((s) => s.state === 'DONE')) return '완료';
  const done = new Set(steps.filter((s) => s.state === 'DONE').map((s) => s.id));
  const next = steps.find((s) => s.state === 'PENDING' && (s.depends_on || []).every((d) => done.has(d)));
  return done.size ? (next ? '다음: ' + label(next) : '') : '(시작 전)';
}
function stepNote(s) {
  if (s.blocker) return (s.blocker.type === 'decision' ? '판단: ' : ps.FLAG_LABEL[s.flags[0]] + ': ') + s.blocker.reason;
  const out = s.flags.map((f) => ps.FLAG_LABEL[f]);
  return out.join(', ');
}
const rowColor = (attention, finished) => (attention.some((a) => ps.CRITICAL_FLAGS.includes(a.flag)) ? 'red' : attention.length ? 'yellow' : finished ? 'green' : 'bold');
function stepColor(step) {
  if (step.flags.some((f) => ps.CRITICAL_FLAGS.includes(f))) return 'red';
  if (step.flags.length) return 'yellow';
  return { DONE: 'green', IN_PROGRESS: 'cyan', PENDING: 'dim' }[step.state] || '';
}
function columns(width) {
  const name = Math.max(22, Math.min(36, Math.floor(width * 0.25)));
  const bar = Math.max(16, Math.min(32, Math.floor(width * 0.2))); const count = 7; const cur = Math.max(14, Math.min(30, Math.floor(width * 0.18))); const agent = 10; const took = 7;
  const c = { name, bar, count, cur, agent, took };
  // 좁은 화면에서는 막대와 현재 단계 열을 줄여 주의 / 사유 열을 남긴다
  const left = () => width - c.name - c.bar - c.count - c.cur - c.agent - c.took - 1;
  // 모자란 칸만큼 현재 단계 → 이름 순으로 줄이고, 막대 열은 그래도 모자랄 때만(16 아래로) 줄인다
  for (const [key, min] of [['cur', 10], ['name', 18]]) { const short = 14 - left(); if (short > 0) c[key] = Math.max(min, c[key] - short); }
  if (left() < 6) c.bar = Math.max(8, c.bar - (6 - left()));
  return { ...c, rest: Math.max(0, left()) };
}
const pad = (parts, w) => { const used = parts.reduce((n, [t]) => n + cellWidth(t), 0); return [...parts, [' '.repeat(Math.max(0, w - used)), '']]; };
const col = (text, w, color = '') => [[fit(text, Math.max(0, w - 1)) + (w ? ' ' : ''), color]];
function rowParts(row, state, c) {
  const marker = state.onlyAttention || state.open.has(row.id) ? '▾ ' : '▸ ';
  if (row.kind === 'story') {
    const s = row.story; const done = s.steps.filter((x) => x.state === 'DONE').length;
    return [[state.cursorMark, ''], ...col(marker + s.name, c.name - 1, rowColor(s.attention, s.done)), ...pad(segments(s.steps, c.bar - 1, { color: state.color }), c.bar), ...col(done + '/' + s.steps.length, c.count),
      ...col(current(s.steps.length ? s.tasks.flatMap((t) => t.steps.map((x) => ({ ...x, task: t }))) : [], (x) => taskName(x.task).split('  ')[0] + ' › ' + x.id), c.cur + c.agent + c.took), ...col(s.attention.length ? '! ' + s.attention.length : '', c.rest, 'red')];
  }
  if (row.kind === 'task') {
    const t = row.task;
    const extra = [t.pending_revisions.length ? '승인 대기 r' + t.pending_revisions.join(',r') : '', t.attention.length ? '! ' + t.attention.length : ''].filter(Boolean).join('  ');
    return [[state.cursorMark, ''], ...col(taskNameFit(t, c.name - 2, '  ' + marker), c.name - 1, rowColor(t.attention, t.lifecycle === '종료')), ...pad(segments(t.steps, c.bar - 1, { color: state.color }), c.bar), ...col(t.progress.done + '/' + t.progress.total, c.count),
      ...col(t.lifecycle === '중단' ? '(worktree 삭제됨)' : current(t.steps), c.cur + c.agent + c.took), ...col(extra, c.rest, 'red')];
  }
  const s = row.step;
  const waiting = s.state === 'PENDING' && s.depends_on.length ? '선행: ' + s.depends_on.join(', ') : '';
  return [[state.cursorMark, ''], ...col('      ' + ps.STATE_SYMBOL[s.state] + ' ' + s.id + '  ' + s.title, c.name - 1 + c.bar - 10, stepColor(s)), ...col(STATE_LABEL[s.state], 10 + c.count, stepColor(s)), ...col('', c.cur),
    ...col(s.agent, c.agent), ...col(s.took_minutes === null ? '-' : s.took_minutes + '분', c.took), ...col(stepNote(s) || waiting, c.rest, s.flags.length ? stepColor(s) : '')];
}

// ---- 하단: 단계 흐름 ----
// depends_on 기준 깊이(가장 긴 선행 경로)로 층을 나눠 "a → b → [c · d]" 로 그린다.
export function flowLayers(steps) {
  const byId = new Map(steps.map((s) => [s.id, s])); const depth = new Map();
  const level = (id) => { if (depth.has(id)) return depth.get(id); depth.set(id, 0); const d = Math.max(-1, ...(byId.get(id)?.depends_on || []).filter((x) => byId.has(x)).map(level)) + 1; depth.set(id, d); return d; };
  const layers = [];
  for (const s of steps) (layers[level(s.id)] ||= []).push(s);
  return layers.filter(Boolean);
}
function flowParts(steps, width) {
  let layers = flowLayers(steps);
  const piece = (s) => [[SEGMENT[s.state][0] + ' ', SEGMENT[s.state][1]], [s.id, stepColor(s)]];
  const render = (ls, head) => {
    const out = head ? [[head, 'green'], [' → ', 'dim']] : [];
    ls.forEach((layer, i) => {
      if (i) out.push([' → ', 'dim']);
      if (layer.length > 1) out.push(['[', 'dim']);
      layer.forEach((s, j) => { if (j) out.push([' · ', 'dim']); out.push(...piece(s)); });
      if (layer.length > 1) out.push([']', 'dim']);
    });
    return out;
  };
  let parts = render(layers);
  const size = (ps2) => ps2.reduce((n, [t]) => n + cellWidth(t), 0);
  if (size(parts) > width) {
    let k = 0; while (k < layers.length - 1 && layers[k].every((s) => s.state === 'DONE')) k++;
    if (k > 1) { const n = layers.slice(0, k).flat().length; parts = render(layers.slice(k), '█ ' + n + '단계 완료'); }
  }
  return parts;
}
function panel(row, width, now, color) {
  if (!row) return [[['(표시할 항목이 없습니다)', '']]];
  if (row.kind === 'story') {
    const s = row.story;
    return [[[s.name, 'bold'], ['  Task ' + s.tasks.length + '개', 'dim']], ...s.tasks.map((t) => [['  ' + taskNameFit(t, 28) + ' ', ''], ...pad(segments(t.steps, 23, { color }), 24), [fit(t.progress.done + '/' + t.progress.total, 7) + current(t.steps), '']])];
  }
  const t = row.task;
  const out = [[[taskName(t), 'bold'], [' 단계 흐름   ', ''], ['의도: ' + t.intent, 'dim']], [['  ', ''], ...flowParts(t.steps, width - 2)]];
  const shown = row.kind === 'step' ? [row.step, ...t.steps.filter((s) => ACTIVE.includes(s.state) && s.id !== row.step.id)] : t.steps.filter((s) => ACTIVE.includes(s.state));
  for (const s of shown) out.push([['  ' + SEGMENT[s.state][0] + ' ' + s.id + ' ', stepColor(s)], [s.title, ''], [' · ' + s.agent + (s.took_minutes !== null ? ' · ' + s.took_minutes + '분' : '') + (stepNote(s) ? ' · ' + stepNote(s) : ''), 'dim']]);
  if (row.kind === 'task' && !shown.length) out.push([['  worktree 작업 마지막 활동: ' + (t.last_activity ? clock(t.last_activity, now) : '-'), 'dim']]);
  return out;
}

// ---- 상세 화면 ----
function detailScreen(task, step, width, now) {
  const evs = ps.readStatuses(task.dir).flatMap((st) => (st.events || []).map((e) => ({ ...e, agent: st.agent_id }))).filter((e) => e.step === step.id).sort((a, b) => (a.at < b.at ? -1 : 1));
  const label = (e) => {
    if (e.from === e.to) return '메모: ' + (e.note || '') + (e.by ? ' (' + e.by + ')' : '');
    const head = { IN_PROGRESS: e.from === 'PENDING' ? '시작' : '재개', DONE: '완료', BLOCKED: '막힘(' + e.type + '): ' + e.reason, FAILED: '실패' }[e.to] || e.to;
    return head + (e.note ? ' — ' + e.note : '');
  };
  const deps = step.depends_on.map((d) => d + ' (' + STATE_LABEL[task.steps.find((s) => s.id === d)?.state || 'PENDING'] + ')').join(', ');
  const L = [];
  const section = (title) => { L.push([['', '']]); L.push([[' ' + title, 'blue']]); };
  L.push([[' ' + step.id + '  ' + step.title, 'bold']]);
  L.push([[' 상태  ', 'dim'], [STATE_LABEL[step.state] + (step.blocker ? '(' + step.blocker.type + ')' : ''), stepColor(step)], ['    담당  ', 'dim'], [step.agent, ''], ['    경과  ', 'dim'], [step.took_minutes === null ? '-' : step.took_minutes + '분', ''],
    ...(deps ? [['    선행  ', 'dim'], [deps, '']] : []), ...(step.attempts ? [['    시도  ', 'dim'], [step.attempts + '회', '']] : [])]);
  section('내용');
  for (const l of wrap(step.detail || '(Plan 에 적힌 내용이 없습니다)', width - 4)) L.push([['   ' + l, step.detail ? '' : 'dim']]);
  if (step.verify) { section('완료 기준'); for (const l of wrap(step.verify, width - 4)) L.push([['   ' + l, '']]); }
  if (step.blocker) { section('막힌 사유'); L.push([['   ' + clock(step.blocker.since, now) + '  ', 'dim'], [step.blocker.reason, 'red']]); }
  section('기록');
  if (!evs.length) L.push([['   (기록 없음)', 'dim']]);
  for (const e of evs) L.push([['   ' + clock(e.at, now) + '  ', 'dim'], [label(e), e.to === 'BLOCKED' && e.from !== e.to ? 'red' : ''], ['  ' + e.agent, 'dim']]);
  return L;
}


// ---- 간트 ----
// 시간축 막대는 기록된 시각만 그린다: 완료는 시작~완료, 진행 중은 시작~지금, 막힘·실패는 막힌(실패한) 시각부터 지금까지.
// 시작 전 Step 은 막대가 없다(예상 시간은 쓰지 않는다).
export const SCALES = [1, 5, 15, 60, 240, 1440];
const MIN = 60000;
export function schedule(steps, now) {
  const out = new Map();
  const t = (iso) => new Date(iso).getTime();
  for (const s of steps) {
    const segs = [];
    if (s.state === 'DONE' && s.started_at) segs.push([t(s.started_at), t(s.finished_at), 'done']);
    else if (s.state === 'IN_PROGRESS' && s.started_at) segs.push([t(s.started_at), now, 'run']);
    else if (s.state === 'BLOCKED' || s.state === 'FAILED') {
      // 시작 전에 막힌 Step(PENDING → BLOCKED)은 막힌 시각부터만 그린다
      const since = s.blocker ? t(s.blocker.since) : s.failed_at ? t(s.failed_at) : now;
      if (s.started_at && t(s.started_at) < since) segs.push([t(s.started_at), since, 'run']);
      segs.push([since, Math.max(now, since), 'stop']);
    }
    out.set(s.id, { segs });
  }
  return out;
}
const pad2 = (n) => String(n).padStart(2, '0');
function gridStart(t, scale) { const d = new Date(t); d.setSeconds(0, 0); const unit = scale * 6; if (unit >= 1440) { d.setHours(0, 0); return d.getTime(); } const m = d.getHours() * 60 + d.getMinutes(); d.setHours(0, Math.floor(m / unit) * unit); return d.getTime(); }
const axisLabel = (t, scale) => { const d = new Date(t); return scale >= 240 ? pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) : pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
const scaleLabel = (m) => (m >= 1440 ? m / 1440 + '일' : m >= 60 ? m / 60 + '시간' : m + '분');
const BAR = { done: ['█', 'green'], run: ['█', 'yellow'], stop: ['█', 'red'] };
const BAR_PLAIN = { done: '█', run: '▓', stop: '■' };
function ganttColumns(width) {
  const wide = width >= 150; const mid = width >= 110;
  const story = wide ? 16 : mid ? 12 : width >= 90 ? 10 : 0; const task = wide ? 22 : mid ? 18 : 14; const step = wide ? 28 : mid ? 22 : 18;
  const agent = width >= 100 ? (wide ? 10 : 9) : 0; const flag = wide ? 18 : mid ? 12 : 8;
  const left = 1 + story + task + step + agent;
  return { story, task, step, agent, flag, left, line: Math.max(10, width - left - 2 - flag) };
}
// 열 사이에 한 칸을 띄운다
const gap = (text, w) => (w ? fit(text, w - 1) + ' ' : '');
function renderGantt(tasks, state, { width, height, color, now }) {
  const opts = { color };
  const nowMs = now.getTime();
  const rows = buildRows(tasks, state);
  const plans = new Map(tasks.map((t) => [t.key, schedule(t.steps, nowMs)]));
  const c = ganttColumns(width);
  // 눈금: 처음에는 전체 기간(가장 이른 시작 ~ 지금)이 들어가는 가장 작은 눈금
  const all = [...plans.values()].flatMap((m) => [...m.values()].flatMap((p) => p.segs));
  const lo = all.length ? Math.min(nowMs, ...all.map((x) => x[0])) : nowMs; const hi = all.length ? Math.max(nowMs, ...all.map((x) => x[1])) : nowMs;
  state.autoScale = SCALES.findIndex((m) => (hi - lo) / (m * MIN) <= c.line - 2); if (state.autoScale < 0) state.autoScale = SCALES.length - 1;
  const scale = SCALES[state.scale ?? state.autoScale];
  const origin = gridStart(lo, scale) + state.shift * scale * MIN;
  const cell = (t) => Math.floor((t - origin) / (scale * MIN));
  const nowCell = cell(nowMs);
  const sep = (mid) => line([['─'.repeat(c.left) + mid + '─'.repeat(c.line) + mid + '─'.repeat(c.flag), 'dim']], width, opts);
  const out = [];
  const alerts = tasks.reduce((n, t) => n + t.attention.length, 0);
  out.push(line([['WBS', 'bold'], ['   Story ' + groupStories(tasks).filter((s) => s.name !== NO_STORY).length + ' · Task ' + tasks.length + ' · 주의 ' + alerts + (state.onlyAttention ? '   (주의 항목만)' : ''), ''], ['    눈금 ' + scaleLabel(scale) + '/칸', 'dim']], width, opts));
  // 머리글: 열 이름 + 시간 눈금(6칸마다), 다음 줄에 지금 표시
  const axis = Array(c.line).fill(' ');
  for (let i = 0; i < c.line; i += 6) { const lab = axisLabel(origin + i * scale * MIN, scale); for (let k = 0; k < lab.length && i + k < c.line; k++) axis[i + k] = lab[k]; }
  const heads = [[' ', ''], [gap('Story', c.story), 'dim'], [gap('Task', c.task), 'dim'], [gap('Step', c.step), 'dim'], [gap('담당', c.agent), 'dim'], ['│', 'dim'], [axis.join(''), 'dim'], ['│', 'dim'], [fit(' 주의', c.flag), 'dim']];
  out.push(line(heads, width, opts));
  const mark = Array(c.line).fill(' '); if (nowCell >= 0 && nowCell < c.line) mark[nowCell] = '▼';
  out.push(line([[' '.repeat(c.left), ''], ['│', 'dim'], [mark.join(''), 'blue'], ['│', 'dim'], [nowCell >= 0 && nowCell < c.line ? ' 지금 ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()) : '', 'blue']], width, opts));
  out.push(sep('┼'));
  // 본문: 묶음 사이 구분선은 행 수에 포함해 스크롤한다
  const lines = [];
  rows.forEach((row, index) => {
    if (index && row.firstOfStory) lines.push({ sep: 'story' });
    else if (index && row.firstOfTask) lines.push({ sep: 'task' });
    lines.push({ row, index });
  });
  const bodyHeight = Math.max(3, height - out.length - 4);
  const at = lines.findIndex((l) => l.index === state.cursor);
  state.cursor = Math.min(state.cursor, Math.max(0, rows.length - 1));
  if (at < state.top) state.top = Math.max(0, at);
  if (at >= state.top + bodyHeight) state.top = at - bodyHeight + 1;
  for (let i = 0; i < bodyHeight; i++) {
    const item = lines[state.top + i];
    if (!item) { out.push(i === 0 && !rows.length ? line([[tasks.length ? ' 주의가 필요한 항목이 없습니다' : ' 등록된 Plan 이 없습니다 (' + ps.storeRoot() + ')', '']], width, opts) : line([[' '.repeat(c.left), ''], ['│', 'dim'], [' '.repeat(c.line), ''], ['│', 'dim']], width, opts)); continue; }
    if (item.sep === 'story') { out.push(sep('┼')); continue; }
    if (item.sep === 'task') { out.push(line([[' '.repeat(1 + c.story), ''], ['╌'.repeat(c.left - 1 - c.story), 'dim'], ['│', 'dim'], ['╌'.repeat(c.line), 'dim'], ['│', 'dim']], width, opts)); continue; }
    const { row } = item; const s = row.step; const selected = item.index === state.cursor;
    const cells = Array.from({ length: c.line }, (_, k) => (k === nowCell ? ['│', 'blue'] : [' ', '']));
    for (const [a, b, kind] of plans.get(row.task.key).get(s.id).segs) {
      const from = Math.max(0, cell(a)); const to = Math.min(c.line, Math.max(cell(a) + 1, Math.ceil((b - origin) / (scale * MIN))));
      for (let k = from; k < to; k++) cells[k] = color ? BAR[kind] : [BAR_PLAIN[kind], ''];
    }
    const merged = []; for (const [ch, col2] of cells) { const last = merged[merged.length - 1]; if (last && last[1] === col2) last[0] += ch; else merged.push([ch, col2]); }
    const flag = stepNote(s);
    out.push(line([[selected && !color ? '›' : ' ', ''], [gap(row.firstOfStory ? row.story.name : '', c.story), 'bold'], [gap(row.firstOfTask ? taskNameFit(row.task, c.task - 1) : '', c.task), ''],
      [gap(s.id + ' ' + s.title, c.step), stepColor(s)], [gap(s.agent, c.agent), 'dim'], ['│', 'dim'], ...merged, ['│', 'dim'], [fit(flag ? ' ' + flag : '', c.flag), s.flags.length ? stepColor(s) : '']], width, { color, selected }));
  }
  out.push(sep('┴'));
  const cur = rows[state.cursor]?.step; const ct = rows[state.cursor]?.task;
  const info = cur ? [cur.id + ' ' + cur.title, cur.agent, cur.started_at ? clock(cur.started_at, now) + ' 시작' : '시작 전', cur.finished_at ? clock(cur.finished_at, now) + ' 완료' : '', cur.blocker ? clock(cur.blocker.since, now) + ' 막힘(' + cur.blocker.type + '): ' + cur.blocker.reason : '', cur.took_minutes !== null ? cur.took_minutes + '분' : ''].filter(Boolean).join(' · ') : '';
  out.push(line([[' ' + info, ''], [ct ? '   (' + ct.key + ')' : '', 'dim']], width, opts));
  out.push(line(color ? [[' ', ''], ['█', 'green'], [' 완료  ', 'dim'], ['█', 'yellow'], [' 진행 중  ', 'dim'], ['█', 'red'], [' 막힘  ', 'dim'], ['│', 'blue'], [' 지금', 'dim']]
    : [[' █ 완료  ▓ 진행 중  ■ 막힘  │ 지금', '']], width, opts));
  out.push(line([['↑↓ 이동  Enter 상세  p Task 플랜  s Story 플랜  ←→ 시간 이동  +/- 눈금  0 처음 눈금  t 표  a 주의만  d 기록 삭제  q 종료', 'dim']], width, opts));
  return out.slice(0, height).concat(Array(Math.max(0, height - out.length)).fill(' '.repeat(width)));
}

// ---- 플랜 화면(Story 플랜·Task 플랜) ----
const attentionText = (t) => (t.attention.length ? '  주의 ' + t.attention.length + ' (' + [...new Set(t.attention.map((a) => ps.FLAG_LABEL[a.flag] || a.flag))].join(', ') + ')' : '');
// 항목(item)이 있는 줄은 ↑↓ 로 고를 수 있는 단위의 줄이다. 한 항목이 여러 줄일 수 있다.
function labelLines(label, text, width, item, color = '') {
  const indent = ' '.repeat(6 + cellWidth(label) + 2);
  return wrap(text, Math.max(10, width - indent.length)).map((l, i) => ({ item, parts: [[i ? indent + l : '      ' + label + '  ' + l, color]] }));
}
function planPage(state, tasks, width) {
  const page = state.pages[state.pages.length - 1];
  const L = [];
  const blank = () => L.push({ parts: [] });
  if (page.kind === 'story') {
    const story = groupStories(tasks).find((s) => s.name === page.name);
    if (!story) return null;
    const done = story.steps.filter((s) => s.state === 'DONE').length;
    L.push({ parts: [[' ' + story.name, 'bold']] });
    L.push({ parts: [[' Task ' + story.tasks.length + '개 · Step 진행 ' + done + '/' + story.steps.length + (story.attention.length ? ' · 주의 ' + story.attention.length : ''), 'dim']] });
    blank();
    story.tasks.forEach((t, i) => {
      L.push({ item: i, parts: [[' ' + taskName(t), 'bold'], ['  ' + t.lifecycle + '  진행 ' + t.progress.done + '/' + t.progress.total, ''], [attentionText(t), rowColor(t.attention, false)]] });
      wrap('의도: ' + (t.intent || ''), width - 6).forEach((l, k) => L.push({ item: i, parts: [['    ' + (k ? '    ' : '') + l, 'dim']] }));
      blank();
    });
    return { path: 'Plan 현황 › ' + story.name, count: story.tasks.length, lines: L, back: '목록',
      help: '↑↓ Task 선택  PgUp/PgDn 스크롤  Enter Task 플랜  Esc/← 목록  q 종료' };
  }
  const t = tasks.find((x) => x.key === page.key);
  if (!t) return null;
  const parent = state.pages.length > 1 ? state.pages[state.pages.length - 2] : null;
  L.push({ parts: [[' ' + (t.task?.title || taskName(t)), 'bold']] });
  L.push({ parts: [[' Issue  ', 'dim'], [t.task?.issue_url || '(없음)', '']] });
  if (t.pull_request) L.push({ parts: [[' PR     ', 'dim'], ['#' + t.pull_request.number + ' ' + t.pull_request.state + (t.pull_request.url ? '  ' + t.pull_request.url : ''), '']] });
  L.push({ parts: [[' 개정  ', 'dim'], ['r' + t.revision, ''], ['    대기 개정  ', 'dim'], [t.pending_revisions.length ? t.pending_revisions.length + '건 (r' + t.pending_revisions.join(', r') + ')' : '없음', t.pending_revisions.length ? 'yellow' : '']] });
  blank();
  L.push({ parts: [[' 의도', 'blue']] });
  for (const l of wrap(t.intent || '', width - 4)) L.push({ parts: [['   ' + l, '']] });
  blank();
  L.push({ parts: [[' Step ' + t.steps.length + '개 · 진행 ' + t.progress.done + '/' + t.progress.total, 'blue']] });
  t.steps.forEach((s, i) => {
    L.push({ item: i, parts: [['  ' + ps.STATE_SYMBOL[s.state] + ' ' + s.id + '  ' + s.title, stepColor(s)], ['   ' + s.agent + ' · ' + STATE_LABEL[s.state], 'dim']] });
    if (s.detail) L.push(...labelLines('내용', s.detail, width, i));
    if (s.verify) L.push(...labelLines('완료 기준', s.verify, width, i));
    if (s.depends_on.length) L.push(...labelLines('선행', s.depends_on.join(', '), width, i));
  });
  return { path: 'Plan 현황 › ' + (t.story || NO_STORY) + ' › ' + taskName(t), count: t.steps.length, lines: L, back: parent ? 'Story 플랜' : '목록',
    help: '↑↓ Step 선택  PgUp/PgDn 스크롤  Enter Step 상세  Esc/← ' + (parent ? 'Story 플랜' : '목록') + '  q 종료' };
}
function renderPage(tasks, state, { width, height, color }) {
  const pg = planPage(state, tasks, width);
  if (!pg) { state.pages = []; return null; }
  const page = state.pages[state.pages.length - 1];
  const bodyHeight = Math.max(1, height - 4);
  page.body = bodyHeight;
  page.cursor = Math.max(0, Math.min(Math.max(0, pg.count - 1), page.cursor));
  const span = (i) => { const idx = pg.lines.map((l, k) => (l.item === i ? k : -1)).filter((k) => k >= 0); return idx.length ? [idx[0], idx[idx.length - 1]] : [0, 0]; };
  page.scroll = Math.max(0, Math.min(page.scroll, Math.max(0, pg.lines.length - bodyHeight)));
  if (page.follow) {
    const [a, b] = span(page.cursor);
    if (a < page.scroll) page.scroll = a; else if (b >= page.scroll + bodyHeight) page.scroll = Math.min(a, b - bodyHeight + 1);
    page.scroll = Math.max(0, Math.min(page.scroll, Math.max(0, pg.lines.length - bodyHeight)));
  } else if (pg.count) {
    // PgUp/PgDn 으로 스크롤하면 선택은 화면 안의 첫 항목으로 옮긴다
    const visible = [...new Set(pg.lines.slice(page.scroll, page.scroll + bodyHeight).filter((l) => l.item !== undefined).map((l) => l.item))];
    if (visible.length && !visible.includes(page.cursor)) page.cursor = visible[0];
  }
  const opts = { color };
  const out = [];
  out.push(line([[pg.path, 'bold'], ['    Esc ' + pg.back, 'dim']], width, opts));
  out.push(line([['─'.repeat(width), 'dim']], width, opts));
  for (let i = 0; i < bodyHeight; i++) {
    const item = pg.lines[page.scroll + i];
    if (!item) { out.push(' '.repeat(width)); continue; }
    const selected = item.item === page.cursor;
    const first = selected && pg.lines[page.scroll + i - 1]?.item !== item.item || selected && i === 0;
    const parts = item.parts.map((p) => [...p]);
    if (parts[0]?.[0].startsWith(' ')) parts[0][0] = parts[0][0].slice(1);
    out.push(line([[selected && !color && first ? '›' : ' ', ''], ...parts], width, { color, selected }));
  }
  out.push(line([['─'.repeat(width), 'dim']], width, opts));
  out.push(line([[pg.help + (pg.lines.length > bodyHeight ? '   (' + (page.scroll + 1) + '–' + Math.min(pg.lines.length, page.scroll + bodyHeight) + '/' + pg.lines.length + '줄)' : ''), 'dim']], width, opts));
  return out;
}

// ---- 렌더링 ----
export function render(tasks, state, opts = {}) {
  const out = renderScreen(tasks, state, opts);
  const shown = state.view || state.pages.length ? null : buildRows(tasks, state)[state.cursor];
  state.drawn = shown ? { cursor: state.cursor, id: shown.id, keys: shown.kind === 'story' ? shown.story.tasks.map((t) => t.key) : null } : null;
  // 삭제 확인·결과는 목록 화면의 맨 아래 줄에 보인다
  state.width = opts.width ?? 80;
  const text = confirmText(state, opts.width ?? 80);
  if (text && out && !state.view && !state.pages.length) out[out.length - 1] = line([[' ' + text, state.confirm ? 'yellow' : 'red']], opts.width ?? 80, { color: opts.color ?? true });
  return out;
}
function renderScreen(tasks, state, { width = 80, height = 24, color = true, now = new Date() } = {}) {
  const out = [];
  const opts = { color };
  if (state.view) {
    const task = tasks.find((t) => t.key === state.view.key); const step = task?.steps.find((s) => s.id === state.view.step);
    if (!task || !step) state.view = null;
    else {
      const back = state.pages.length ? 'Task 플랜' : '목록';
      const body = detailScreen(task, step, width, now);
      const bodyHeight = Math.max(1, height - 4);
      state.scroll = Math.min(state.scroll, Math.max(0, body.length - bodyHeight));
      out.push(line([['Plan 현황 › ' + (task.story || NO_STORY) + ' › ' + taskName(task) + ' › ' + step.id, 'bold'], ['    Esc ' + back + '으로', 'dim']], width, opts));
      out.push(line([['─'.repeat(width), 'dim']], width, opts));
      for (let i = 0; i < bodyHeight; i++) out.push(line(body[state.scroll + i] || [], width, opts));
      out.push(line([['─'.repeat(width), 'dim']], width, opts));
      out.push(line([['↑↓ 스크롤  Esc/← ' + back + '  q 종료' + (body.length > bodyHeight ? '   (' + (state.scroll + 1) + '–' + Math.min(body.length, state.scroll + bodyHeight) + '/' + body.length + '줄)' : ''), 'dim']], width, opts));
      return out;
    }
  }
  if (state.pages.length) { const page = renderPage(tasks, state, { width, height, color }); if (page) return page; }
  state.color = color;
  if (state.mode === 'gantt') return renderGantt(tasks, state, { width, height, color, now });
  const rows = buildRows(tasks, state);
  state.cursor = Math.min(state.cursor, Math.max(0, rows.length - 1));
  const bodyHeight = Math.max(3, height - 5 - PANEL_LINES);
  if (state.cursor < state.top) state.top = state.cursor;
  if (state.cursor >= state.top + bodyHeight) state.top = state.cursor - bodyHeight + 1;
  const stories = groupStories(tasks);
  const alerts = tasks.reduce((n, t) => n + t.attention.length, 0);
  const c = columns(width);
  out.push(line([['Plan 현황', 'bold'], ['   Story ' + stories.filter((s) => s.name !== NO_STORY).length + ' · Task ' + tasks.length + ' · 주의 ' + alerts + (state.onlyAttention ? '   (주의 항목만)' : ''), '']], width, opts));
  out.push(line([[' ' + fit('항목', c.name - 1) + fit('단계 진행', c.bar + c.count) + fit('현재 단계', c.cur) + fit('담당', c.agent) + fit('경과', c.took) + '주의 / 사유', 'dim']], width, opts));
  out.push(line([['─'.repeat(width), 'dim']], width, opts));
  const body = rows.slice(state.top, state.top + bodyHeight);
  for (let i = 0; i < bodyHeight; i++) {
    const row = body[i];
    if (!row) { out.push(i === 0 && !rows.length ? line([[tasks.length ? ' 주의가 필요한 항목이 없습니다' : ' 등록된 Plan 이 없습니다 (' + ps.storeRoot() + ')', '']], width, opts) : ' '.repeat(width)); continue; }
    const selected = state.top + i === state.cursor;
    state.cursorMark = selected && !color ? '›' : ' ';
    out.push(line(rowParts(row, state, c), width, { color, selected }));
  }
  out.push(line([['─'.repeat(width), 'dim']], width, opts));
  const info = panel(rows[state.cursor], width, now, color);
  for (let i = 0; i < PANEL_LINES; i++) out.push(line(info[i] ? [[' ', ''], ...info[i]] : [], width, opts));
  out.push(line([['↑↓ 이동  Enter Story/Task 플랜·Step 상세  →/← 펼침·접기  Space 펼침 토글  t 간트  a 주의만  r 새로고침  d 기록 삭제  q 종료', 'dim']], width, opts));
  return out;
}

// ---- 실행 ----
// 그리기와 키 처리는 PR 캐시(메모리+파일)만 읽고 gh 를 기다리지 않는다. 대화형 TUI 는 1초 갱신마다 조회할 차례인 Task 를
// 백그라운드 조회기(createPrLookups, 동시 2건, Task 마다 1건, 확인 시각이 오래된 순서)에 넘기고, 조회가 끝날 때마다 다시 그린다.
// --once·파이프 출력은 한 번만 그리므로 조회를 병렬로 끝까지 기다린 뒤(상한 10초) 그린다(Promise 를 돌려준다).
// store·pullRequest·now 는 테스트용 교체 지점이다.
const TUI_PR_CONCURRENCY = 2;
export async function runTui({ once = false, stdin = process.stdin, stdout = process.stdout, store = ps.storeRoot(), pullRequest = ghPullRequest, now = () => new Date(), remove = (keys, options) => ps.removeTasks(store, keys, options) } = {}) {
  const state = initState();
  const tasksNow = () => ps.listTasks(store, { now: now() });
  const frame = (tasks = tasksNow()) => render(tasks, state, { width: stdout.columns || 120, height: stdout.rows || 30, color: !process.env.NO_COLOR && stdout.isTTY === true });
  if (once || !stdin.isTTY || !stdout.isTTY) {
    await refreshPullRequests(ps.prTargets(store, { now: now() }), { store, pullRequest, now: now() });
    stdout.write(frame().join('\n') + '\n');
    return;
  }
  const draw = (tasks) => stdout.write('\x1b[H' + frame(tasks).join('\x1b[K\n') + '\x1b[K');
  let timer = null; let finished = false;
  const lookups = createPrLookups({ store, pullRequest, concurrency: TUI_PR_CONCURRENCY, onSettled: (_target, done) => { if (done && !finished) guard(draw)(); } });
  const refresh = () => { const at = now(); lookups.schedule(ps.prTargets(store, { now: at }), at); };
  // 종료와 오류 경로가 함께 쓰는 정리: 타이머·리스너·진행 중 조회를 풀고 raw 모드·커서·대체 화면을 되돌린다
  const finish = () => {
    if (finished) return; finished = true;
    if (timer) clearInterval(timer);
    lookups.close();
    stdout.removeListener?.('resize', onResize);
    stdin.removeListener?.('data', onData);
    stdin.setRawMode(false); stdin.pause(); stdout.write('\x1b[?25h\x1b[?1049l');
  };
  // 그리기·키 처리 중 오류(기록 JSON 을 읽지 못함 등): 터미널을 복구한 뒤 알린다. 이벤트 콜백에서는 던지지 않고 종료 코드만 남긴다.
  const guard = (fn, rethrow = false) => (...args) => {
    try { return fn(...args); } catch (error) {
      finish();
      if (rethrow) throw error;
      process.stderr.write('오류: ' + (error?.message || error) + '\n');
      process.exitCode = 1;
    }
  };
  const onResize = guard(() => draw());
  // 입력 조각 하나에 키가 여러 개여도 목록(git 상태 포함)은 한 번만 만든다
  const onData = guard((chunk) => {
    let tasks = tasksNow();
    for (const key of parseKeys(chunk)) {
      if (key === 'r' && !state.confirm) continue;
      const before = state.confirm;
      const result = handleKey(state, key, buildRows(tasks, state), tasks);
      if (result.quit) { finish(); return; }
      // 확인 단계에 들어가거나 다음 단계로 넘어가면 이 입력의 남은 키는 버리고 바로 그린다(붙여 넣은 'dyy' 가 확인 없이 지우지 않게)
      if (state.confirm && state.confirm !== before) break;
      if (result.remove) {
        // 삭제 실패는 하단에 한 줄로 알리고 TUI 는 계속한다
        try {
          const r = remove(result.remove.keys, { forceKeys: result.remove.forceKeys });
          if (r?.refused?.length) state.notice = '삭제하지 못함: ' + r.refused.map((x) => x.key + '(' + (ps.REMOVE_REASON_LABEL[x.reason] || x.reason) + ')').join(', ');
        } catch (error) { state.notice = '삭제 실패: ' + (error?.message || error); }
        tasks = tasksNow();
        state.cursor = Math.min(state.cursor, Math.max(0, buildRows(tasks, state).length - 1));
      }
    }
    draw(tasks);
  });
  stdout.write('\x1b[?1049h\x1b[?25l');
  stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
  guard(() => { draw(); refresh(); }, true)();
  timer = setInterval(guard(() => { draw(); refresh(); }), 1000);
  stdout.on('resize', onResize);
  stdin.on('data', onData);
}
