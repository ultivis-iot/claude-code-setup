#!/usr/bin/env node
// settings.json 에 Plan accept hook 을 설치하고, 예전 bash hook 경로를 Node hook 으로 옮긴다 (jq 불필요).
//
//   node install-settings.mjs <settings.json> <hook-command>
//     예) node install-settings.mjs ~/.claude/settings.json 'node ~/.claude/hooks/copy-plan-on-accept.mjs'
//
//   - 파일이 없으면 enabledPlugins + hooks 를 가진 새 파일을 만든다.
//   - "hooks" 가 없으면 PostToolUse(ExitPlanMode) hook 만 추가한다. 다른 설정은 건드리지 않는다.
//   - "hooks" 가 있으면 copy-plan-on-accept.sh 를 가리키는 command 만 <hook-command> 로 바꾼다.
//     그 밖의 사용자 hook 과 이미 새 command 인 항목은 그대로 둔다.
//   - JSON 이 깨져 있으면 파일을 그대로 두고 경고만 낸다 (종료 코드 0, 설치를 막지 않는다).
//
//   node install-settings.mjs <settings.json> --ensure-hook <event> <matcher> <command>
//     예) node install-settings.mjs ~/.claude/settings.json --ensure-hook PostToolUse '*' 'node ~/.claude/scripts/plan-status.mjs touch'
//   - 같은 command 가 그 event 에 이미 있으면 그대로 둔다(hook-present). 없으면 항목 하나를 덧붙인다(hook-added).
//   - 다른 hook·설정은 건드리지 않는다. JSON 이 깨졌거나 hooks 구조가 예상과 다르면 건드리지 않는다(unchanged-invalid).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const [file, command, ...rest] = process.argv.slice(2);
if (command === "--ensure-hook") ensureHook(file, ...rest);
if (!file || !command) {
  console.error("사용법: install-settings.mjs <settings.json> <hook-command>");
  process.exit(2);
}

function ensureHook(target, event, matcher, hookCommand) {
  if (!target || !event || matcher === undefined || !hookCommand) {
    console.error("사용법: install-settings.mjs <settings.json> --ensure-hook <event> <matcher> <command>");
    process.exit(2);
  }
  const hookEntry = { matcher, hooks: [{ type: "command", command: hookCommand, timeout: 5 }] };
  const save = (obj) => { mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, JSON.stringify(obj, null, 2) + "\n"); };
  if (!existsSync(target)) { save({ hooks: { [event]: [hookEntry] } }); console.log("hook-added"); process.exit(0); }
  let current;
  try {
    current = JSON.parse(readFileSync(target, "utf8").replace(/^\u{FEFF}/u, ""));
    if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error("최상위 값이 객체가 아닙니다");
    if ("hooks" in current && (!current.hooks || typeof current.hooks !== "object" || Array.isArray(current.hooks))) throw new Error("hooks 가 객체가 아닙니다");
    if (current.hooks && event in current.hooks && !Array.isArray(current.hooks[event])) throw new Error(`hooks.${event} 가 배열이 아닙니다`);
  } catch (e) {
    console.error(`warning: ${target} 을 건드리지 않습니다 (${e.message})`);
    console.log("unchanged-invalid");
    process.exit(0);
  }
  const list = ((current.hooks ||= {})[event] ||= []);
  if (list.some((item) => Array.isArray(item?.hooks) && item.hooks.some((h) => h?.command === hookCommand))) { console.log("hook-present"); process.exit(0); }
  list.push(hookEntry);
  save(current);
  console.log("hook-added");
  process.exit(0);
}

const OLD_HOOK = /copy-plan-on-accept\.sh/;
const entry = () => ({ matcher: "ExitPlanMode", hooks: [{ type: "command", command, timeout: 10 }] });
const write = (obj) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n");
};

if (!existsSync(file)) {
  write({ enabledPlugins: { "security-guidance@claude-plugins-official": true }, hooks: { PostToolUse: [entry()] } });
  console.log("created");
  process.exit(0);
}

let settings;
try {
  settings = JSON.parse(readFileSync(file, "utf8").replace(/^﻿/, ""));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("최상위 값이 객체가 아닙니다");
} catch (e) {
  console.error(`warning: ${file} 을 JSON 으로 읽지 못해 건드리지 않습니다 (${e.message})`);
  console.log("unchanged-invalid");
  process.exit(0);
}

if (!("hooks" in settings)) {
  settings.hooks = { PostToolUse: [entry()] };
  write(settings);
  console.log("added");
  process.exit(0);
}

let migrated = 0;
const walk = (node) => {
  if (Array.isArray(node)) return node.forEach(walk);
  if (!node || typeof node !== "object") return;
  if (typeof node.command === "string" && OLD_HOOK.test(node.command)) { node.command = command; migrated++; }
  for (const v of Object.values(node)) walk(v);
};
walk(settings.hooks);
if (migrated) { write(settings); console.log(`migrated:${migrated}`); } else console.log("unchanged");
