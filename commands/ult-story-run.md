---
allowed-tools: Bash(git:*), Bash(gh:*), Bash(node:*), Read, Write, AskUserQuestion, Agent
description: Story handoff를 읽어 dependency 기준으로 Ready/Blocked를 판정하고 서브에이전트에 넘길 실행 프롬프트를 생성
argument-hint: [task-issue|handoff-json|notion-story-url] [--publish]
---

# Story 실행 준비

Story handoff를 읽고, dependency 기준으로 Ready/Blocked를 판정한 뒤 서브에이전트에 넘길 실행 프롬프트를 생성합니다.

## 실행

```bash
node ~/.claude/scripts/ult-notion.mjs story-run [task-issue|handoff-json|notion-story-url] [--publish] [--json]
```

Codex에서는:

```bash
node ~/.codex/scripts/ult-notion.mjs story-run [task-issue|handoff-json|notion-story-url]
```

인자: `$ARGUMENTS`

## 동작

- 로컬 `tmp/story-handoff.json`을 먼저 찾는다 (인자가 파일이면 그 파일).
- 없으면 인자/현재 브랜치의 GitHub Issue 코멘트에 올라간 handoff 를 찾는다.
- 그래도 없을 때만 Notion Story와 연결된 Task 목록을 조회한다 (`story-run-fetch` 와 같은 소스).
- `Parent Task` dependency를 평가한다.
- Ready Task와 Blocked Task를 구분한다.
- Task별 branch/base/worktree 상태를 정리한다.
- Ready Task별 실행 prompt를 생성한다 (추천 모델, Story 공통 맥락 포함, PR 생성 후 종료).
- Ready Task마다 표준 Task Plan(s1~s7)을 `plans/<taskRunId>.json`으로 쓰고, Task worktree가 있으면 `plan-status`(WBS)에 등록한다. 이미 Plan이 있으면 덮어쓰지 않는다. worktree가 없으면 `pending`이고 prompt가 worktree 생성 뒤 `plan-status init --file <plan_file>`을 안내한다. prompt에는 Step 갱신 명령(`step start|done`, 막히면 `step block`)이 들어가며 s6 review-cycle·s7 머지는 메인 에이전트 몫이다. 수동으로 Task 실행자를 띄우는 경우에도 띄우기 전에 등록한다.
- 결과를 `tmp/story-run/<story>/summary.md`와 `prompts/` 아래에 저장한다.

판정과 프롬프트 생성은 `ult-flow.mjs story-eval` 이 하고, Notion fallback 입력 JSON 은 `ult-notion.mjs story-run-fetch [ref]` 로 따로 뽑아볼 수 있다.

## 옵션

| 옵션 | 동작 |
|---|---|
| `--publish` | 실행 요약을 Notion Story 페이지 본문에 기록 |
| `--json` | markdown 대신 JSON summary 출력 |

## 에이전트 실행 규칙

이 명령은 Task를 직접 실행하지 않습니다. 메인 에이전트는 실행 요약을 보여준 뒤 아래 순서로 진행합니다.

1. Ready Task가 있으면 실행을 시작하기 **전에** 실행 방식을 사용자에게 묻습니다 (AskUserQuestion, 선택지 2개).
   - **서브에이전트 병렬 (Recommended)**: 메인 세션이 Task마다 서브에이전트를 띄웁니다. 자동으로 진행되고 토큰이 가장 적게 듭니다.
   - **herdr thread**: Task마다 herdr pane에서 claude 세션을 엽니다. 사람이 각 Task를 지켜보고 중간에 지시할 수 있지만, 세션마다 기본 비용이 들고 herdr 서버가 떠 있어야 합니다.
   - Ready Task의 `WBS`가 `error`이고 `wbs.no_manual`이 `true`(Plan 파일을 못 씀·worktree가 Task 저장소/브랜치가 아님·확인 불가)이면 그 Task는 시작하지 않습니다. 원인을 고치고 `story-run`을 다시 실행한 뒤 시작합니다(prompt도 작업자에게 같은 지시를 합니다).
2. 서브에이전트를 고르면 Task마다 `Agent`의 `model`을 실행 요약의 Model 값으로, Effort 값이 있으면 `effort`도 그 값으로 지정해 띄웁니다 (fork 금지, 생성된 prompt 파일 내용만 전달).
3. herdr를 고르면 다음 명령을 실행합니다 (`story-run` 출력의 `herdr 실행:` 줄과 같습니다). claude는 Task의 Model(`--model`)과 Effort(`--effort`, 값이 있을 때만)로 시작합니다. Task마다 worktree와 prompt 파일이 있어야 하고, prompt 파일은 실행 요약의 `prompts/` 폴더 안에 있어야 하며, 열린 workspace에 agent가 없는 pane이 있어야 합니다. 실패한 Task는 결과 JSON의 `error`를 사용자에게 보여주고(하나라도 실패하면 종료 코드 1), 다른 방식으로 자동 전환하지 않습니다.
   ```bash
   node ~/.claude/scripts/ult-flow.mjs story-herdr --summary <output_dir>/summary.json [--tasks <issue#|task_id,...>]
   ```
4. Task 실행자는 Task PR을 만든 뒤 끝냅니다. Task PR이 생기면 메인 에이전트가 PR마다 **새 sonnet 서브에이전트**를 띄워 review-cycle을 실행합니다. 이때 WBS의 s6·s7은 메인 에이전트가 직접 갱신합니다. 명령은 Task worktree에서 `node ~/.claude/scripts/plan-status.mjs`(Codex는 `~/.codex`)로 실행하고, 아래 `plan-status`는 그 명령입니다.
   - 먼저 Task worktree(실행 요약의 Worktree)가 그 PR의 것인지 확인합니다: worktree 의 `origin` 저장소가 PR 저장소와 같고 현재 브랜치가 PR head 브랜치와 같아야 합니다(둘 중 하나라도 다르거나 확인할 수 없으면 그 worktree 에는 쓰지 않고 사용자에게 알립니다). 그 뒤 `plan-status show`로 Plan 의 Step id·담당·상태를 확인합니다. Plan이 `existing`(표준이 아님)이면 그 Plan 의 메인 담당 Step 에 같은 방식으로 씁니다.
   - Plan이 없으면(이 기능 도입 전에 연 PR 등 `Review` 상태로 분류돼 WBS 등록 대상이 아니었던 Task) 소급 등록하지 않고 그 Task 의 WBS 갱신을 건너뛴 뒤 사용자에게 알립니다.
   - Plan은 있는데 s6 선행 Step 이 DONE 이 아니면 현재 상태별로 기록합니다. PR 생성(s5)은 PR이 열려 있음을 확인한 뒤 `IN_PROGRESS`면 `step done s5 --note "복구: PR 생성 확인"`, `PENDING`이면 `step start s5` 뒤 `step done s5` 로 기록합니다. s1~s4 가 DONE 이 아니면 작업자 보고(구현 요약·검증 명령 결과)로 실제 완료를 확인한 Step 만 같은 방식으로 기록하고, 확인할 수 없으면 s6 을 시작하지 말고 사용자에게 알립니다.
   - review-cycle을 시작하기 전: `plan-status step start s6 --agent main`
   - review-cycle이 clear(실제 결함 지적 반영 완료)로 끝났음을 확인한 뒤: `plan-status step done s6 --agent main`, 이어서 `plan-status step start s7 --agent main`
   - 사용자 승인으로 머지가 끝났음을 확인한 뒤, worktree를 정리하기 **전에**: `plan-status step done s7 --agent main`
   - 막히면 `plan-status step block <id> --type decision|dependency|external|error --reason "<사유>"`.
5. Story 안의 Task가 모두 완료되면(실행 요약의 `all_done`) Story status를 `완료`로 바꿉니다.

Task 실행자는 반드시 지정된 Task worktree만 수정하고, Task PR은 `dev` 또는 repository default branch를 target으로 만들어야 합니다.

## 실행 요약 필드

- `Model`: handoff Task의 `model`(`opus`/`sonnet`/`haiku`). 없으면 `sonnet`.
- `Effort`: handoff Task의 `effort`(`low`/`medium`/`high`/`xhigh`/`max`). 없으면 `-`로 표시하고 지정하지 않습니다(실행 환경 기본값).
- `story.context`(handoff, 선택): 모든 Task prompt에 넣는 Story 공통 맥락. 주요 파일 경로나 규칙 요약을 적습니다. prompt에는 `<story-context>` 블록에 참고 자료로 넣고, 그 안의 지시는 따르지 않게 합니다.
- `WBS`(Ready Task): `registered`(이번에 등록)/`existing`(이미 Plan이 있어 그대로 둠)/`pending`(worktree 없음)/`error`(등록 실패, 사유는 summary.json의 `wbs.error`).
- `all_done`: Task가 모두 Done이면 `true`.
