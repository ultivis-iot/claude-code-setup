# Claude Code / Codex / Kiro 표준 개발 플로우 설정

표준화된 개발 플로우를 위한 Claude Code / Codex / Kiro 설정 패키지입니다.

## 개요

이 설정은 다음과 같은 개발 플로우를 자동화합니다:

```
Plan → 빌드 → Commit → 검증 1단계 → 검증 2단계 (병렬) → Push & PR
                           ↓
                      (실패 시 빌드로 복귀)
```

`ultivis-flow`가 전체 개발 흐름을 담당하고, 요청에 따라 Matt Pocock의 스킬을 작업 방식으로 함께 사용합니다.

Plan을 작업 단위로 발행할 때는 다음 관계를 기준으로 움직입니다:

- `Story`는 여러 `Task`를 묶는 상위 단위
- `Task 1개 = GitHub Issue 1개`
- 필요하면 각 Issue 기준으로 브랜치/worktree를 생성
- 여러 Task로 나뉘는 Story는 메인 에이전트가 Notion Story와 handoff를 소유하고, 사용자가 병렬 작업을 승인한 경우 각 서브에이전트가 Task worktree를 소유
- Task branch는 최신 원격 base에서 만들고, Task PR은 `dev` 또는 repository default branch로 보냄
- Story 자체에는 GitHub Issue/PR을 만들지 않고, 초기 Story handoff는 Notion Story 페이지 본문과 각 Task worktree에 남김

즉 큰 Plan은 `ult-story-create`로 `Story + Task N개 + Issue N개`로 발행하고, 기존 Story에 작업 하나를 붙일 때는 `ult-task-create`로 `Task 1개 + Issue 1개`를 만듭니다.

Notion에서는 Task의 `Repository` relation이 repo ownership의 기준입니다. Story가 여러 repo를 건드릴 때도 Story에 direct Repository relation을 두기보다, 연결된 Task들의 Repository로 판단합니다. `Parent Task`는 선행관계/dependency로 사용하며, cross-repo 문서에서는 bare `#123` 대신 `repo#issue` 또는 Issue URL을 씁니다. 기존 Story/Task를 재사용할 때는 현재 repository의 Project, active 상태, current handoff/current issue가 모두 맞는지 확인하고, 과거 완료/미완료 Story나 다른 repo Task는 임의로 선택하지 않습니다.

## 처음 시작

짧은 기능 요청만으로 시작할 수 있습니다. AI가 프로젝트·Graft 조사 → 문제 해석·해결안 → 핵심 질문 → Plan·Task 분해를 수행합니다. [공통 Plan 방법론](docs/references/request-to-plan.md)에 범위·성공 사례·변경 시 재합의·결과 증거 기준을 정리했습니다.

처음 쓰는 사용자는 보통 아래 순서로 시작하면 됩니다.

1. Plan 작성 후 승인
2. Plan 승인 후 AI 제안을 확인하고 진행
3. 필요하면 `wa`, `cc`, `dw`, `ult-init`로 로컬 작업 환경 진입/전환
4. 구현 후 `/commit-and-verify`
5. 검증 통과 시 `/create-pr`, 이후 필요하면 `/review-cycle`

## 주요 기능

| 기능 | 설명 |
|-----|------|
| **Plan 모드 가이드** | 사용자 의도를 명확하게 문서화 |
| **질의 기반 스킬 라우터** | `ultivis-flow`를 기반으로 요청에 맞는 독립 overlay를 자동 선택 |
| **Plan 보존** | 현재 대화에서 승인한 정확한 Plan을 `tmp/current-plan.md`로 저장 |
| **자동 검증** | 커밋 후 의도 검증 + 품질 검증 자동 실행 |
| **작업 중심 진입점** | `ult-start-task`, `ult-finish-task`, `ult-sync-task` 명령으로 세부 명령 추상화 |
| **CLI 동기화 검증** | 서버 API 변경 시 CLI 커맨드 동기화 + Help 품질 자동 검증 |
| **보안 검사** | 실시간 보안 취약점 경고 + 커밋 후 보안 리뷰 |
| **Visual QA** | 프론트엔드 변경 시 브라우저 자동화 UI 검증 |
| **UX Review** | 승인된 사용자 시나리오를 Playwright로 반복 촬영·평가하고 최종 교육 영상을 제작 |
| **PR 생성** | 검증 통과 확인 후 자동 PR 생성 |

## Matt Pocock 스킬

[mattpocock/skills](https://github.com/mattpocock/skills)의 다음 스킬을 추가했습니다.

- Engineering: `tdd`, `diagnosing-bugs`, `research`, `domain-modeling`, `codebase-design`, `wayfinder`, `resolving-merge-conflicts`
- Productivity: `grilling`, `handoff`, `teach`, `writing-great-skills`
- 명시 호출 전용: `improve-codebase-architecture`, `grill-me`, `grill-with-docs`

`ultivis-flow`가 기존 GitHub/Notion 개발 흐름을 계속 담당하고, 사용자의 자연어 요청에 맞는 스킬을 자동으로 선택합니다. 필요하면 Codex의 `$tdd`나 Claude Code의 `/tdd`처럼 스킬을 직접 호출할 수도 있습니다. 선택이 필요한 경우에는 추천안을 포함한 2~3개 선택지를 제시합니다.

`ask-matt`는 별도로 설치하지 않고 이 라우팅을 `ultivis-flow`에 포함했습니다. `code-review`의 핵심은 `commit-and-verify`의 Spec Review와 Standards Review에 반영했습니다. 자세한 원본 버전과 조정 내용은 [Matt Pocock Skills 도입 기준](docs/references/matt-pocock-skills.md)을 참고하세요.

## 설치

### Codex (Linux / macOS)

```bash
git clone https://github.com/ultivis-iot/claude-code-setup.git
cd claude-code-setup
./setup-codex.sh
```

Codex에서는 `skill + plugin marketplace + minimal rules` 형태로 같은 워크플로우를 적용합니다. 기본 진입점은 `ultivis-flow` skill과 자연어 요청이며, plugin은 이 skill을 설치/공유하기 위한 패키지입니다.

### Kiro (Linux / macOS)

```bash
git clone https://github.com/ultivis-iot/claude-code-setup.git
cd claude-code-setup
./setup-kiro.sh
```

Kiro에는 정본 스킬(`codex/skills/`)을 user-level 스킬 경로 `~/.kiro/skills/` 로 복사합니다. 새 Kiro 세션을 시작하면 자동으로 discover되고, 요청 내용이 스킬 description과 맞으면 자동 활성화됩니다. 워크스페이스 전용으로 덮어쓰려면 해당 저장소의 `.kiro/skills/` 에 같은 이름으로 두세요. (Kiro 대상은 Claude 의 commands/agents/hooks를 포함하지 않습니다.) `KIRO_HOME` 환경변수로 대상 경로를 바꿀 수 있습니다. `./setup-kiro.sh --validation-on` 으로 Claude Code 검증을 Kiro 에 맡길 수 있습니다(아래 [Kiro 검증 위임](#kiro-검증-위임-선택-한시)).

### Linux / macOS

```bash
git clone https://github.com/ultivis-iot/claude-code-setup.git
cd claude-code-setup
./setup.sh
```

### Windows (PowerShell)

```powershell
git clone https://github.com/ultivis-iot/claude-code-setup.git
cd claude-code-setup
.\setup.ps1
```

> **참고**: Windows에서 스크립트 실행이 차단되면 다음 명령을 먼저 실행하세요:
> ```powershell
> Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
> ```

### OpenCode (사내 배포)

OpenCode + 사내 vLLM 엔드포인트 설정까지 한 번에 설치합니다 (Linux/macOS). `ULTIVIS_ENDPOINT` 환경변수가 필요합니다:

```bash
export ULTIVIS_ENDPOINT=http://<사내 vLLM 주소>:8000/v1
bash setup-opencode.sh             # 신규 설치
bash setup-opencode.sh --config-only   # 설정만 갱신
```

## 업데이트

설정이 변경되면 `git pull` 후 업데이트 명령을 실행합니다.

### Linux / macOS

```bash
cd claude-code-setup
git pull
./setup.sh --update
```

### Codex (Linux / macOS)

```bash
cd claude-code-setup
git pull
./setup-codex.sh --update
```

### Kiro (Linux / macOS)

```bash
cd claude-code-setup
git pull
./setup-kiro.sh --update
```

### Windows (PowerShell)

```powershell
cd claude-code-setup
git pull
.\setup.ps1 -Update
```

> **참고**: 업데이트 시 `~/.claude/CLAUDE.md`의 `# === Claude Code 개발 플로우 설정 ===` 이후 구역을 새 템플릿과 3-way 병합합니다. 구역 안에 직접 추가·수정한 내용은 유지되고, 템플릿이 같은 줄을 다르게 바꿔 충돌하면 파일을 그대로 두고 `~/.claude/.claude-code-setup/CLAUDE.md.conflict`에 충돌본을 남깁니다. 병합 전 파일은 `~/.claude/.claude-code-setup/backups/`에 백업됩니다. 병합에는 Node.js와 git이 필요합니다. 충돌이 나면 충돌본의 `<<<<…`~`>>>>…` 구간을 정리해 `~/.claude/CLAUDE.md`에 반영한 뒤 `./setup.sh --update --resolved`(Windows: `.\setup.ps1 -Update -Resolved`)로 다시 실행하세요. 설치기는 정리 여부를 추측하지 않습니다. `--resolved`를 붙이면 충돌 표시가 남아 있지 않은 한 현재 파일(개인 줄 포함)을 그대로 받아들이고 새 템플릿을 base로 기록합니다. 붙이지 않으면 파일이 새 템플릿과 같거나 비어 있어도 충돌이 열려 있다고 알리고 그대로 둡니다. 충돌 기록이 없거나 깨졌으면(해시 불일치 등) `--resolved`는 평소처럼 병합합니다. 이 기능 이전에 설치해 base 기록이 없으면 저장소 git 이력에서 가장 가까운 템플릿을 base로 쓰고, git 이력이 없거나 얕은 clone이면 업데이트를 건너뜁니다. Node.js가 없으면 첫 설치·추가만 하고 병합 업데이트는 건너뜁니다.

## 설치되는 파일

```
~/.claude/
├── CLAUDE.md                   # Plan 모드 가이드
├── settings.json               # hooks 설정 포함
├── commands/
│   ├── commit-and-verify.md    # 커밋 + 검증 자동 실행
│   ├── create-pr.md            # 검증 통과 후 PR 생성
│   ├── ult-start-task.md       # 작업 시작 단일 진입점
│   ├── ult-finish-task.md      # 작업 마무리 단일 진입점
│   ├── ult-sync-task.md        # Task 동기화 단일 진입점
│   ├── review-cycle.md         # PR AI 리뷰 반영 사이클
│   └── visual-qa.md            # 프론트엔드 Visual QA 검증
├── agents/
│   ├── intent-validator.md     # 검증 1단계: 의도 검증
│   ├── doc-validator.md        # 검증 2단계: 문서 검증 (문서 변경 시)
│   ├── security-validator.md   # 검증 2단계: 권한·보안 검증 (관련 변경 시)
│   ├── code-simplifier.md      # Standards Review (요청 시)
│   ├── test-validator.md       # 검증 2단계: 상태·테스트 검증 (항상)
│   ├── cli-validator.md        # 검증 2단계: CLI 동기화 + Help 품질
│   └── visual-qa-analyzer.md   # Visual QA 결과 분석
├── skills/
│   ├── ultivis-flow/            # 상시 baseline + 자연어 router
│   ├── tdd/                     # test-first vertical slice
│   ├── diagnosing-bugs/         # tight repro loop
│   └── ...                      # research/design/wayfinder/productivity overlays
├── schemas/
│   └── validation-status.schema.json  # 검증 결과 표준 스키마
├── hooks/
│   └── copy-plan-on-accept.mjs # 명시적으로 연결된 승인 Plan만 복사 (Node)
├── plugins/
│   └── security-guidance/      # 실시간 보안 검사 Plugin
├── scripts/
│   ├── ult-notion.mjs          # Notion 명령 (Task/Story/주간 리뷰/cache 갱신, Node 20+)
│   ├── ult-flow.mjs            # gh/git/worktree/handoff 보조 (ult-notion.mjs 가 호출, `wt-add` 가 worktree 생성)
│   ├── graft.mjs               # Graft CLI 확인(ensure)·그래프 갱신(refresh)
│   ├── lib/notion.mjs          # Notion REST 클라이언트 공용 모듈
│   ├── review-findings.mjs     # review-cycle 이 기계 리뷰 블록을 지적 단위로 읽고 기록 (status/record/stop-loop)
│   ├── review-metrics.mjs      # 기계 리뷰 지표 집계 (오탐률·라운드·이전 코드 지적 비율)
│   ├── merge-brief.mjs         # 머지 전 이해 확인 질문 수 (바뀐 파일 경로·줄 수 기준)
│   └── ...                     # 그 외 workflow 실행 스크립트
├── notion-cache/               # Notion Members/Projects/Repositories/Templates 캐시
└── dev-tools/
    ├── dev-commands.sh         # 개발 환경 셸 명령어
    ├── .env.example            # 환경 설정 템플릿
    └── .env                    # 사용자별 경로 설정 (자동 생성)
```

Codex 설치 시:

```text
~/.codex/
├── rules/
│   └── dev-workflow.rules      # 안전한 최소 rules 파일 (Starlark 파싱용)
├── skills/
│   ├── ultivis-flow/
│   │   ├── SKILL.md
│   │   └── references/
│   │       ├── core-workflow.md
│   │       ├── overlay-routing.md
│   │       ├── commit-and-verify.md
│   │       ├── create-pr.md
│   │       ├── review-cycle.md
│   │       ├── merge-readiness.md
│   │       └── ult-notion.md
│   ├── tdd/
│   ├── diagnosing-bugs/
│   ├── ux-review/               # scenario approval → UX review loop → approved guide
│   └── ...                       # focused overlays
└── dev-tools/
    ├── dev-commands.sh
    ├── .env.example
    └── .env

~/.codex/notion-cache/
└── ...                         # Notion token 사용 가능 시 설치 중 자동 준비

~/.codex/plugins/
└── ult/
    ├── .codex-plugin/
    │   └── plugin.json
    ├── commands/                 # legacy compatibility only
    └── skills/
        ├── ultivis-flow/
        └── ...                   # 같은 overlay 세트

~/.agents/plugins/
└── marketplace.json
```

Kiro 설치 시 (스킬, 검증 위임을 켰으면 agent·스위치):

```text
~/.claude/kiro-validation.json     # 검증 위임 스위치 (--validation-on 때만)
~/.kiro/
├── agents/claude-validator.json   # 읽기 전용 검증 agent (--validation-on 때만)
└── skills/
    ├── ultivis-flow/
    │   ├── SKILL.md
    │   └── references/
    ├── tdd/
    ├── diagnosing-bugs/
    ├── improve-codebase-architecture/
    └── ...                        # codex/skills 의 정본 세트 전체
```

## 사용 방법

### Codex

`setup-codex.sh` 실행 후 새 Codex 세션에서 다음처럼 요청하면 됩니다:

- `$ultivis-flow commit and verify 해줘`
- `$ultivis-flow validation 통과했으면 PR 만들어줘`
- `$ultivis-flow PR 23 review cycle 돌려줘`
- `$ultivis-flow 내 Ultivis Task 확인하고 시작하게 도와줘`
- "이 작업 plan 먼저 잡고 intent 명시해줘"
- "commit and verify 해줘"
- "validation 통과했으면 PR 만들어줘"
- "PR 23 review cycle 돌려줘"
- "사용자 시나리오를 확정하고 UX 리뷰 영상과 교육 영상을 만들어줘"

Codex에서는 `~/.codex/skills/*`에 전체 skill 세트를 직접 설치하고, 같은 세트를 `~/.codex/plugins/ult` plugin에도 포함합니다. plugin은 `~/.agents/plugins/marketplace.json`를 통해 Codex의 `/plugins` 화면에서 확인/설치할 수 있습니다. `~/.codex/rules/dev-workflow.rules`는 Codex 시작 시 파싱 오류를 막기 위한 최소 안전 파일로 유지합니다. 이전 실험에서 쓰던 `/ult:...` 형태의 plugin command 파일은 호환용으로만 남겨두며 기본 사용법으로 문서화하지 않습니다.

### Kiro

`setup-kiro.sh` 실행 후 새 Kiro 세션을 시작하면 `~/.kiro/skills/*`의 스킬이 자동으로 discover됩니다. 요청 내용이 스킬 description과 맞으면 자동 활성화되고, 슬래시로 직접 호출할 수도 있습니다. Kiro 대상은 정본 스킬(`codex/skills/`)과 아래 검증 위임 agent 만 설치하며 Claude 의 commands/agents/hooks는 포함하지 않습니다. 특정 저장소에서만 다른 버전을 쓰려면 그 저장소의 `.kiro/skills/`에 같은 이름으로 두면 user-level보다 우선합니다. 대상 경로는 `KIRO_HOME`으로 바꿀 수 있습니다.

#### Kiro 검증 위임 (선택, 한시)

Claude 토큰을 아끼려고 `/commit-and-verify` 의 검증을 Kiro(`claude-opus-5.5`, 실패하면 `claude-opus-4.8`)에 맡깁니다. 기준은 Claude 와 같은 설치본 `~/.claude/agents/<validator>.md` 이고, 결과는 같은 게이트(`record`·`ready`)를 거칩니다. Kiro agent 는 파일 읽기만 하고(쓰기·셸·hook·MCP 없음) 저장소 밖 읽기는 Kiro 의 경로 승인(`./**`)이 거부합니다(kiro-cli 2.35.1 에서 확인). 테스트는 Kiro 가 아니라 실행기(`scripts/kiro-validate.mjs`)가 메인이 정한 명령으로 돌리고 그 로그를 Kiro 가 판정합니다. 테스트가 실패하거나 시간을 넘기면 Kiro 판정과 상관없이 FAIL 이고, 테스트 명령이 없으면 test 검증은 Claude 가 맡습니다. 각 결과의 근거 첫 줄에 `backend: kiro/<모델>` 이 남습니다.

- 켜기: `./setup.sh --update` 로 실행기를 설치하고 `kiro-cli` 로그인 후 `./setup-kiro.sh --validation-on`. 설치본에 실행기·계약 단락이 없으면 켜지 않습니다. 읽기 전용 agent 를 설치하고 `~/.claude/kiro-validation.json` 을 `enabled: true` 로 둡니다. 기본 설치·`--update` 는 새로 켜지 않습니다. 모델·시간 제한은 스위치에 `model`·`fallback_model`·`timeout`(초) 으로 바꿀 수 있습니다.
- 자동으로 원래대로: 스위치가 없거나 꺼졌을 때, `kiro-cli` 가 없을 때, 로그인이 끊겼을 때(`kiro-cli whoami`), agent 설정이 읽기 전용이 아닐 때, 검증 대상 저장소에 `.kiro/` 나 추적되는 심볼릭 링크가 있을 때, 바뀐 파일 이름이 비밀 파일로 보일 때(`.env*`·`*.pem`·`*.key`·`id_rsa*`·`credentials*`·`secrets*` 등)는 전부 Claude subagent 로 검증합니다. Kiro 가 시간 초과되거나 결과 형식이 틀리면 그 검증만 Claude 로 돕니다.
- 끄기: `./setup-kiro.sh --validation-off`. 다시 켜려면 `--validation-on`.
- 주의: 검증할 코드가 Kiro(AWS)로 전송됩니다. 허용되지 않은 저장소에서는 끄세요. 읽기 경계(`./**`)는 Kiro 의 경로 승인에 기대며, 무시되는 경로(`node_modules/` 등)의 심볼릭 링크가 저장소 밖을 가리키면 그 내용이 읽힐 수 있습니다. diff·테스트 로그의 개인키와 흔한 토큰 형식(AWS·GitHub·Slack 등)은 가려서 넘기지만, 모든 비밀을 잡지는 못합니다.
- 완전 제거: 이 기능을 더한 커밋을 revert 하고 `rm ~/.claude/kiro-validation.json "${KIRO_HOME:-$HOME/.kiro}"/agents/claude-validator.json*`. 검증 기준·게이트는 바꾸지 않았으므로 그대로 Claude 검증으로 돌아갑니다.

설치 시 Notion token을 찾을 수 있으면 사용자별 `notion-cache/`를 한 번 준비합니다. token이 없으면 설치는 계속 진행되고, 첫 Notion 관련 명령 실행 시 cache가 자동 생성됩니다. Windows `setup.ps1`은 `~/.claude/scripts`와 cache 디렉토리를 만들고, `node`가 있으면 `ult-notion.mjs cache-refresh`로 warm-up을 시도합니다.

### Hook·스크립트 런타임

Claude Code hook(`copy-plan-on-accept.mjs`, `security-reminder.mjs`)과 worktree·Graft·review-cycle 보조 스크립트도 Node.js 20 이상만 있으면 동작하며 bash·jq·python3이 필요하지 않습니다. `~/.claude/settings.json`의 hook 명령은 `node ~/.claude/hooks/copy-plan-on-accept.mjs`(Plan 승인)와 `node ~/.claude/scripts/plan-status.mjs touch`(Plan 진행 상태의 활동 기록, `PostToolUse` 전체, `tmp/plan-status` 가 없는 곳에서는 아무것도 하지 않음)이고, 예전 `~/.claude/hooks/copy-plan-on-accept.sh` 를 가리키던 기존 설정은 `setup.sh --update`/`setup.ps1 -Update`가 자동으로 새 명령으로 바꿉니다(다른 사용자 hook은 그대로 둠). 저장소에 Git hook을 설치해 둔 경우에는 `hooks/install-hooks.sh`를 다시 실행하면 `post-merge`가 새 방식으로 바뀝니다. 다시 실행하지 않아도 예전 hook은 그대로 동작합니다. `/review-cycle`이 쓰는 ralph-loop 플러그인의 `setup-ralph-loop.sh`는 플러그인 소유의 bash 스크립트라 Windows에서는 Git for Windows(bash)가 필요합니다.

### Notion 토큰

Notion 명령(`/issue`, `/ult-my-tasks`, `/ult-task-note`, `/ult-task-status`, `/ult-task-link-issue`, `/ult-sync-task`, `/ult-weekly-report`, `/ult-story-create`, `/ult-task-create`, `/ult-story-run`)은 Node.js 20 이상만 있으면 동작합니다. 이 명령들에는 더 이상 bash, jq, curl이 필요하지 않습니다. (`gh`와 `git`은 계속 필요합니다.)

토큰은 아래 순서로 찾습니다. 위치는 이전과 같습니다.

1. 환경변수 `NOTION_TOKEN`
2. `~/.claude/dev-tools/.env`의 `NOTION_TOKEN=...` (Codex 설치본은 `~/.codex/dev-tools/.env`)
3. `claude mcp add ... notion-api`로 등록된 값 (`~/.claude.json`의 `mcpServers.notion-api.env.NOTION_TOKEN`)

Windows에서는 PowerShell에서 사용자 환경변수로 등록하고 Claude Code를 다시 시작합니다.

```powershell
setx NOTION_TOKEN "secret_xxx"
```

또는 `%USERPROFILE%\.claude\dev-tools\.env` 파일에 한 줄을 추가해도 됩니다.

```text
NOTION_TOKEN=secret_xxx
```

토큰이 없거나 Integration이 데이터베이스에 공유되지 않았으면 명령이 원인을 한국어로 안내합니다. 토큰 값은 출력하거나 저장소에 커밋하지 마세요.

### 1. Plan 모드 진입

`Shift+Tab` 두 번 또는 CLI에서 `claude --permission-mode plan`

Plan 작성 시 반드시 **의도(Intent)** 섹션을 포함하여 사용자 의도를 명문화합니다.

**Plan 승인 후 저장**:
- 현재 대화에서 승인된 정확한 Plan을 `tmp/current-plan.md`에 저장합니다. Hook은 `WORKFLOW_APPROVED_PLAN`에 정확한 경로가 있을 때만 자동 복사하고, 없으면 저장을 안내합니다.
- 이 Plan은 검증 단계에서 의도 검증의 기준이 됩니다

### 2. Plan 승인 후 확인

Plan 승인 후에는 AI가 Plan 성격을 먼저 분류하고, 가장 적절한 다음 흐름 1개를 제안합니다.

- 새 Story가 적절하면 `ult-story-create` 흐름을 제안하고, 확인되면 이어서 진행
- 기존 Story에 Task 1개를 붙이는 게 맞으면 `ult-task-create` 흐름을 제안하고, 확인되면 이어서 진행
- 현재 Task 메모면 `ult-task-note` 흐름을 제안하고, 확인되면 이어서 진행
- 발행 없이 바로 구현할 작은 로컬 작업이면 그대로 Build 시작을 제안

즉 사용자가 항상 명령어를 직접 고르는 구조가 아니라, AI가 먼저 추천하고 사용자는 발행 방식만 확인하는 구조를 기본으로 둡니다.

작업 크기와 발행 단위는 항상 같지 않습니다. 작은 작업이어도 새 Story로 관리할 수 있고, 큰 작업이어도 기존 Story에 Task로 붙일 수 있습니다.

### 3. 구현 (빌드)

Plan에 따라 코드를 구현합니다.

### 작업 시작 명령

직접 세부 명령을 고를 수도 있고, 아래 진입점으로 시작할 수도 있습니다.

- `/ult-my-tasks` - 내 Task 조회 후 선택, 필요 시 브랜치/worktree 연결
- `/ult-story-create` - Plan을 새 Story와 Task들로 발행
- `/ult-story-run` - Story의 Task dependency를 분석하고 Ready Task 실행 프롬프트 생성
- `/ult-task-create` - 기존 Story에 Task 1개와 Issue 1개 추가
- `/ult-task-note` - 현재 Task에 메모 추가
- `/ult-task-status` - 현재 Task 상태 수동 변경
- `/ult-weekly-report` - 주간 작업 집계 및 보고서 발행

### 셸 워크플로우 명령

로컬 작업 환경 전환도 이 저장소의 중요한 축입니다.

- `wt` - 현재 프로젝트 worktree 목록 확인
- `wa` - 새 worktree 생성 또는 기존 브랜치 기준 worktree 추가
- `cc` - 선택한 worktree에서 Claude Code 세션 시작/접속
- `dw` - 프로젝트별 개발 환경 전환 스크립트 실행
- `ult-init` - dev-tools 상태 확인, 설정, `dw-hook` 생성

보통 작업 흐름은 `ult-*` 명령으로 Task를 정한 뒤 `wa`/`cc`/`dw`로 로컬 환경을 맞추고 구현으로 들어갑니다.

### 4. 커밋 + 검증

```bash
# 현재 디렉토리
/commit-and-verify feat: 새로운 기능 추가

# 특정 디렉토리 지정 (멀티 프로젝트 환경)
/commit-and-verify project-maker fix: 버그 수정
```

이 명령은 다음을 자동으로 수행합니다:
- 커밋 생성
- 검증 1단계: Plan 의도대로 구현되었는지 확인
- 검증 2단계: 상태·테스트 검증. 권한·외부 전송 등이 바뀌면 보안, 문서가 바뀌면 문서, `.cli-sync.json` 이 켜져 있으면 CLI 동기화 검증 추가
- 검증 3단계: 프론트엔드 변경 시 Visual QA 제안 (선택적)

### 작업 중심 명령

세부 명령을 직접 기억하지 않아도 아래 진입점으로 시작할 수 있습니다.

- `/ult-start-task` - 내 Task 조회, Story 발행, Task 추가 중 상황에 맞는 흐름 선택
- `/ult-finish-task` - 검증 상태를 확인하고 필요 시 `/commit-and-verify` 후 `/create-pr`까지 연결
- `/ult-sync-task` - 현재 Task 메모 추가, 상태 변경, Issue/Task 컨텍스트 확인을 단일 진입점으로 처리

### 5. PR 생성

```bash
# 현재 디렉토리
/create-pr

# 특정 디렉토리 지정
/create-pr project-maker
```

모든 검증 통과 시 Push 및 PR을 생성합니다. PR 본문에는 해결한 문제, 변경 후 동작, **바뀐 불변식·결정**, 실제 수행한 검증, **검사가 놓칠 수 있는 것**, **위험**, **되돌리는 방법**, 남은 제한이 들어갑니다. 이 본문은 리뷰 전 초안이고, 머지 전에는 최종 HEAD 기준으로 다시 브리프합니다(아래 '머지 전 이해 확인'). 위험과 되돌리는 방법은 에이전트가 초안을 쓰고, 변경을 요청한 사람이 확인합니다.

### 6. PR 리뷰 반영

```bash
# 기본 실행 — Ralph Loop가 자동으로 켜지고 반복 처리
/review-cycle 23

# 내부 단일 라운드 — Ralph Loop가 반복 실행할 때만 사용
/review-cycle 23 --once
```

사용자는 `/review-cycle`만 실행하면 됩니다. 이 명령이 Ralph Loop를 자동으로 시작하고, Ralph Loop는 내부적으로 `/review-cycle ... --once`를 반복 실행합니다.

기계 리뷰(OCR + Codex 브리지)의 보고서는 `scripts/review-findings.mjs status` 로 지적 단위로 읽습니다.
- **현재 PR HEAD 를 리뷰한 보고서**만 판단 근거로 씁니다(아래 `기본 2라운드` 의 로컬 완료 제외). 아직 없으면 기다립니다. 이전 HEAD 리뷰가 늦게 끝나 그 뒤에 올라온 보고서는 건너뜁니다.
- **자동으로 고치는 지적**: 보고서가 partial 이 아니고, 반증을 거쳤고, 이 PR 이 만들었거나 옮겨 왔거나 출처가 불확실한(`uncertain`) 문제이며, PR 작성자가 저장소 구성원(OWNER·MEMBER·COLLABORATOR)이고, PR 이 바꾼 파일 안이면서 저장소 최상위 `.github`·`.claude`·`.codex` 디렉터리가 아닌 것(이름 끝의 `.`·공백은 지우고 대소문자 없이 비교). 지적 문장은 신뢰할 수 없는 데이터로 다룹니다. 고친 뒤 commit + push 하고 `record` 로 처리 결과를 남깁니다.
- **고치지 않는 지적**: 이 PR 이전 코드의 문제(carryover 로 기록), 오탐 판정, 해결됨, 이미 틀림·의도됨·상관없음으로 기록한 것(그 파일이 바뀌면 다시 엽니다. 기록에 기준 HEAD 가 없거나 그 커밋이나 PR HEAD 를 로컬에서 찾지 못해도 다시 엽니다).
- **사람에게 넘기는 경우**: 자동으로 고치지 않을 지적만 남았거나(각 지적의 `hold` 가 이유: partial 보고서, 미검증, 출처 미상, 외부 작성자, 민감 디렉터리, PR 파일 정보 없음, PR 파일 밖, 모양 불량. 모양 불량은 해결됨 등 다른 판정보다 먼저 봅니다), 기계 리뷰 3라운드에도 지적이 남았거나, 가장 최근 보고서가 블록 없는 예전 형식이거나, 현재 HEAD 보고서보다 뒤에 올라온 보고서가 깨졌거나 현재 HEAD 보고서의 최상위 필드가 틀렸을 때(이전 보고서로 대신 판단하지 않음). 이때는 완료 신호 없이 루프를 멈춥니다.
- **기본 2라운드**: 2라운드 이상의 지적을 모두 처리해 현재 HEAD 에서 `record` 로 기록했고 고친 지적이 1건 이상이며 모두 medium·low 이면, 새 기계 리뷰를 기다리지 않고 현재 HEAD 의 로컬 검증(`ready`)과 CI 로 완료합니다(`local_only: true`). critical·high 를 고쳤거나 지적과 무관한 커밋만 추가했으면 한 번 더 기다립니다. 리뷰 status 말고 다른 check 가 없으면 완료가 아닙니다. 리뷰 브리지는 push 마다 실행되므로, 이 규칙은 기다리는 횟수를 줄일 뿐 브리지의 실행 횟수를 제한하지 않습니다.
- **3라운드부터는 바뀐 부분만**: 기계 리뷰는 브리지 설정 `REVIEW_FULL_ROUNDS`(기본 2) 라운드까지 PR 전체를 리뷰하고, 그다음 라운드(기본 3라운드)부터는 직전 리뷰 HEAD 이후 바뀐 줄(±3줄)에 대한 새 지적만 보고합니다. 그 밖의 새 지적은 보고서에 `이전 코드에 대한 새 지적 N건` 으로 건수만 나오고 블록에는 들어가지 않으므로, `review-findings.mjs` 의 완료 판정을 막지 않습니다. N 이 0 보다 크면 사람이 판단해 필요하면 별도 이슈로 남깁니다. 이전 리뷰의 지적은 계속 이어받아 해결 여부를 판정합니다. 직전 HEAD 를 가져올 수 없거나 force-push·rebase 로 조상이 아니면 전체 리뷰로 돌아갑니다. 보고서 리뷰 범위 절의 `리뷰 방식` 줄로 어느 쪽인지 확인합니다. 이 동작은 리뷰 브리지(`llm-cli-bridge`)에 이 변경이 배포된 뒤부터 적용되며, `리뷰 방식` 줄이 없으면 그 브리지는 라운드와 상관없이 전체 리뷰를 합니다.
- **리뷰 진행 표시**: 기계 리뷰는 PR 을 열 때, push 마다, draft 를 ready 로 바꿀 때, PR 을 다시 열 때 돕니다. 리뷰 브리지는 리뷰하는 HEAD 에 commit status `ai-review` 를 겁니다(`pending` → `success`: 활성 지적 N건 / `failure`: 실패 사유 / `error`: HEAD 가 바뀌어 중단). PR 커밋 옆 체크에서 리뷰가 진행 중인지, 실패했는지 봅니다(브리지 GitHub App 에 Commit statuses 쓰기 권한이 있어야 보이며, 없으면 리뷰만 돌고 status 는 생략됩니다. 이름은 브리지 `REVIEW_STATUS_CONTEXT` 로 바꿀 수 있고 기본값이 `ai-review` 입니다). 기본으로는 merge 를 막지 않으며, 저장소가 이 status 이름(`REVIEW_STATUS_CONTEXT` 와 같은 값)을 required check 로 등록하면 `review-findings.mjs` 의 완료 판정도 이 status 를 기다립니다.
- **완료**: `status` 의 `complete` 가 `true`(위 `local_only` 경우이거나, 현재 HEAD 의 complete 보고서에 고칠 지적이 없고, status check rollup 에 보이는 checks 가 통과하고, 대상 브랜치의 필수 status check(rulesets·브랜치 보호)가 현재 HEAD 에 있고 성공. 필수 check 를 조회하지 못하면 완료가 아님. GitHub Free 의 private 저장소처럼 요금제가 rulesets·브랜치 보호를 막으면 `checks.required_unsupported` 이고 막힌 출처만 건너뜀. 이때 리뷰 브리지 status 말고 다른 check 가 없으면 완료가 아님)이고 다른 AI 리뷰에도 새 지적이 없을 때만 `<promise>REVIEW COMPLETE</promise>`를 출력해 Ralph Loop가 종료됩니다.
- **머지 전 이해 확인**: 완료는 머지가 아닙니다. 머지를 요청하면 agent 가 최종 HEAD 기준 변경 브리프(무엇이·왜 바뀌었나, 바뀐 불변식과 지키는 곳, 검사가 놓칠 수 있는 것과 다루는 법, 실패하면 보이는 것과 되돌리는 법, 일하는 방식의 변화, 리뷰 중에 바뀐 것)를 보여주고 이해 확인 질문을 합니다. 질문 수는 `node scripts/merge-brief.mjs tier --pr <N> --repo <o/r>` 이 바뀐 파일 경로·줄 수로 정하는 최소값입니다. 최상위 README·CHANGELOG·LICENSE 와 `docs/`(`docs/references/` 제외)의 텍스트 문서(.md·.txt·.rst)만 바뀌면 0, 그 밖의 파일은 1~3, 검증·설치·hook·권한·자격 증명 등 민감 경로는 4~5 입니다(전체 목록은 스크립트 머리말). 경로 이름만 보는 최소값이라 보안 게이트가 아니며, diff 가 위험해 보이면 agent 가 늘립니다. 도구가 실패하면 결과를 내지 않으므로 agent 가 4개로 봅니다. 질문은 브리프만 읽은 사람이 답할 수 있는 개념(무엇을 왜 바꿨나, 불변식, 실패와 되돌리기, 검사 한계, 일하는 방식의 변화)만 묻고, 코드 문법·엣지 케이스 같은 세부는 묻지 않습니다. 답이 틀리면 그 부분을 설명하고 다시 확인한 뒤 진행하며, 브리프·질문·답은 PR 코멘트(`<!-- merge-readiness:v1 head=<sha> -->`)로 남습니다. 기록 뒤 새 커밋이 오면 다시 합니다. agent 가 따르는 절차이며 hook·스크립트가 머지를 막지는 않습니다. 절차는 `docs/references/merge-readiness.md`.

## 프로젝트별 설정

### 기본 설정

각 프로젝트에서 tmp 디렉토리를 생성해야 합니다:

```bash
mkdir -p tmp
```

**자동 생성되는 파일**:
- `tmp/current-plan.md` - 현재 대화에서 승인된 Plan
- `tmp/validation-snapshot.json` - 검증 시작 시 코드·base·Plan의 식별값
- `tmp/review-policy.json` - 원격 기본 브랜치에서 읽은 리뷰 정책(`REVIEW.md`)
- `tmp/validation-status.json` - 검증 결과 기록
- `tmp/review-findings-{PR}.json` - 기계 리뷰 지적별 처리 기록 (`review-findings.mjs record` 가 생성, `.gitignore` 권장)

기계 리뷰가 잘 동작하는지는 `node scripts/review-metrics.mjs --pr 24,25,27` 로 봅니다. PR 코멘트의 블록과 처리 기록을 읽어 원인 기준 지적 수, 사람 판정(고침·틀림·의도됨·상관없음·미판정)과 오탐률, 리뷰 봇이 오탐으로 본 비율, PR 별 라운드 수와 상한 도달, 2라운드부터 새 지적 중 이미 리뷰한 코드에서 나온 비율을 표로 냅니다(`--json` 은 JSON). 이미 리뷰한 코드인지는 바뀐 부분만 리뷰한 라운드는 블록의 `earlier_code_findings` 로, 전체 리뷰 라운드는 직전 HEAD 이후 바뀐 줄(±3) 밖인지를 로컬 git 으로 판단하고, 커밋이 없으면 모름으로 셉니다. 처리 기록은 마지막 판단만 남으므로 판단을 바꾼 이력은 세지 않습니다. 세지 않는 것과 가정도 있습니다. 블록이 없거나 깨진 보고서(예전 형식, 블록 둘 이상)는 라운드와 지적에 들어가지 않습니다. 바뀐 부분만 리뷰한 라운드는 리뷰 브리지가 바뀐 줄 근처의 새 지적만 게시한다고 보고 그대로 '바뀐 코드' 로 셉니다. 처리 기록(`tmp/review-findings-<PR>.json`)은 로컬 파일이라 기록을 남긴 clone 에서 돌려야 하며, 없으면 모두 미판정입니다. `review-findings.mjs` 가 파일이 바뀌면 다시 여는 판단(틀림·의도됨)도 기록대로 셉니다.
- `.cli-sync.json` - CLI 동기화 검증 설정 (첫 커밋 시 자동 탐지/생성)

### 리뷰 정책 `REVIEW.md` (선택)

저장소 루트의 `REVIEW.md` 는 로컬 검증(`commit-and-verify`)과 PR 기계 리뷰가 같이 읽는 리뷰 정책입니다. 이 저장소에서 실패가 무엇인지, 지적에 요구하는 근거, 건너뛸 경로, Nit 상한, 요약 형식을 짧게 적습니다. `~/.claude/templates/REVIEW.md`(Codex 는 `~/.codex/templates/REVIEW.md`)를 복사해 고쳐 씁니다.

- 로컬 검증과 기계 리뷰 모두 **저장소 기본 브랜치의 현재** `REVIEW.md` 를 씁니다(분기 지점이나 대상 브랜치가 아님. 둘 다 PR 작성자가 고를 수 있어서입니다). PR 이 `REVIEW.md` 를 바꾸면 그 변경은 리뷰 대상이고 정책으로는 merge 뒤부터 씁니다.
- 로컬 검증은 설치본의 `validation-gate.mjs policy` 가 원격 기본 브랜치(`origin/HEAD`, 없으면 `git remote set-head origin --auto`) tip 에서 `REVIEW.md` 를 읽어 `tmp/review-policy.json` 에 남깁니다(`origin/HEAD` 는 마지막 fetch 시점의 로컬 ref 입니다). 일반 파일만 정책으로 쓰고(심볼릭 링크·빈 파일은 정책 없음), 8000자를 넘으면 앞 8000자에 잘림 표시를 붙여 전달합니다. 기계 리뷰도 같은 기준입니다. `record`·`ready` 는 이 결과가 현재 기본 브랜치 tip 의 `REVIEW.md` 와 같은지 확인합니다. 정책 결과가 없거나 다르면 게이트를 통과하지 못하지만, 정책을 리뷰어에게 실제로 넘겼는지까지는 확인하지 못합니다.
- 기계 리뷰 쪽은 리뷰 브리지(`llm-cli-bridge`)의 변경이 운영에 배포된 뒤부터 적용됩니다. 적용되면 보고서 리뷰 범위 절에 `리뷰 지침: 저장소 REVIEW.md (<sha> 기준)` 줄이 나옵니다. 이 줄이 없으면 기계 리뷰는 아직 `REVIEW.md` 를 읽지 않는 것입니다.
- 리뷰에서 같은 지적이 되풀이되면 `review-cycle` 이 `REVIEW.md` 에 규칙으로 옮기자고 제안합니다.

### Git Hook 설치 (선택)

커밋 후 검증하는 흐름에 맞춰, 검증되지 않은 push를 차단하는 hook을 설치할 수 있습니다. Node.js가 필요합니다:

```bash
# 프로젝트 루트에서 실행
/path/to/claude-code-setup/hooks/install-hooks.sh
```

설치기는 실행기, 스키마, Graft 갱신 스크립트(`graft.mjs`)를 hook 옆에 함께 설치하며(이 설정 저장소 자신과 그 worktree 에 설치할 때는 브랜치의 실행기 대신 설치본 `~/.claude` 의 것을 쓰므로 `./setup.sh` 가 먼저 필요합니다) worktree와 `core.hooksPath`를 지원합니다. 기존 사용자 hook은 기본적으로 보존합니다. `--replace`를 명시하면 백업 후 교체합니다. 기존 워크플로우 hook도 백업하고 새 계약으로 교체합니다.

**Hook 동작**:
- pre-commit은 staged diff를 검사하며 검증 결과가 없어도 커밋할 수 있습니다.
- pre-push는 현재 브랜치/HEAD/base/Plan/CLI 설정과 검증 스냅샷이 같은지 확인합니다. 필수 검증 미실행·실패·dirty 상태는 차단합니다.
- post-merge는 merge나 pull로 갱신된 현재 worktree의 로컬 Graft 그래프를 다시 만듭니다.
- 현재 검증된 브랜치와 그 커밋의 태그만 게시할 수 있습니다. 다른 브랜치나 삭제 작업은 별도 흐름으로 처리합니다.
- 로컬 hook은 `git push --no-verify`로 우회할 수 있습니다. 서버 측 강제가 필요하면 보호 브랜치/CI를 별도로 구성해야 합니다.
- v1 결과는 자동 승격하지 않습니다. 업데이트 후 검증을 다시 실행합니다. 이미 선택적 hook을 사용하는 저장소만 hook 설치기도 다시 실행하세요.

### Graft 코드맵 (선택)

설치·업데이트 스크립트는 Node.js 20 이상과 Graft CLI를 확인합니다. 대화형 실행에서는 `@nanonets/graft@0.30.1` 설치 또는 업데이트 여부를 묻고, 비대화형 실행이나 설치 실패 시에는 권장 명령만 출력한 뒤 workflow 설치를 계속합니다. 현재 Node에서 tree-sitter 네이티브 호환 오류가 나면 LTS Node 24로 다시 시도하면 됩니다.

```bash
npm install -g @nanonets/graft@0.30.1
```

`GRAFT_INSTALL=always`로 확인 없이 설치하고 `GRAFT_INSTALL=never`로 건너뛸 수 있습니다. `ult-flow.mjs wt-add`는 worktree 생성·재사용 직후, 관리형 post-merge hook은 로컬 merge/pull 직후 `graft.mjs refresh`로 `graft build`를 실행합니다. Git hook 파일(`pre-commit`·`pre-push`·`post-merge`)은 Git이 `sh`로 실행하므로 Windows에서도 동작하며, post-merge는 `node`를 호출하는 얇은 래퍼입니다.

- 기본 빌드는 `DO_NOT_TRACK=1`이며 모델/API를 사용하지 않습니다.
- `--deep`은 사용자가 명시적으로 요청하지 않는 한 실행하지 않습니다.
- `graft/`는 PC·worktree별 로컬 캐시이며 커밋·복사·worktree 간 symlink 대상이 아닙니다.
- Node.js 20 이상이나 Graft가 없으면 설치를 한 번 권고하고 `rg` 기반 탐색으로 계속합니다.

## 보안 검증

이 설정은 **이중 보안 검증**을 제공합니다:

| 검증 | 시점 | 방식 |
|-----|------|------|
| security-guidance | 파일 편집 **전** | PreToolUse Hook (`security-reminder.mjs`, Node) |
| security-validator | 커밋 **후**, 권한·외부 전송 등 관련 변경 시 | Subagent 검증 |

### 감지 항목

- GitHub Actions 명령 주입
- `child_process.exec()`, `eval()`, `new Function()`
- XSS (`dangerouslySetInnerHTML`, `innerHTML`)
- Python `pickle` 역직렬화
- `os.system` 시스템 명령
- SQL Injection 패턴

## 검증 결과 형식

| 상태 | 의미 |
|-----|------|
| **PASS** | 검증 통과 |
| **WARN** | 경고 (진행 가능) |
| **FAIL** | 실패 (수정 필요) |

## 개발 환경 셸 명령어

`setup.sh` 실행 시 Git Worktree + tmux + Claude Code를 조합한 셸 명령어가 함께 설치됩니다.

## 저장소 검증

이 저장소 자체 변경 후에는 아래 검증 스크립트로 기본 계약을 확인할 수 있습니다.

```bash
./scripts/verify-workflow.sh
```

포함 항목:
- 주요 셸 스크립트 문법 검사
- v2 결과 스키마와 집계 검사
- 임시 저장소에서 상태 변경·검증 생략·실제 push 차단 회귀 테스트
- 스킬 및 커맨드의 배포본 동기화 검사
- `~/.claude/CLAUDE.md` 설치기(3-way 병합·충돌·base 추정) 회귀 테스트

스킬/커맨드 원본을 수정한 뒤 `node scripts/sync-workflow.mjs --write`로 배포본을 생성합니다. 검증은 `--check`로 차이를 탐지하며 파일을 바꾸지 않습니다. UX 계약 테스트는 별도로 `node scripts/test-ux-review-skill.mjs`를 실행합니다.

커밋·PR·머지 절차의 공통 원본은 `docs/references/validation-contract.md`, `create-pr-contract.md`, `merge-readiness.md`입니다. 세 설치기가 문서·스키마·템플릿을 함께 배포합니다. 구조 검사와 hook 테스트는 모델의 스킬 선택 정확도나 리뷰 품질을 측정하는 평가를 대신하지 않습니다.

### 환경 변수 (.env)

설치 시 `WORKTREE_ROOT` 기준의 `~/.claude/dev-tools/.env`가 자동 생성됩니다.

```bash
WORKTREE_ROOT="/your/path/to/worktrees"
```

하위 호환으로 `AX_DIR`도 읽지만, 현재 기준 설정 키는 `WORKTREE_ROOT`입니다.

### Worktree 명령어

| 명령어 | 설명 |
|--------|------|
| `wt` | Worktree 목록 보기 (PR/merged 상태 표시) |
| `wa` | Worktree 추가 (원격 브랜치 선택 또는 새 브랜치) |
| `wr` | Worktree 삭제 (복수 선택: `1,3,5` / `1-3` / `a`=merged 전체) |
| `gw` | `git worktree list` 단축 |
| `wbs` | Plan 진행 상태 TUI(간트·표). `wbs list`·`wbs show` 로 요약, `wbs remove <key>...`(TUI 는 `d`)로 기록 삭제, `wbs import <worktree...>` 로 기록 없이 진행 중인 작업을 등록(진행 상태는 볼 때마다 Plan 문서·git·PR 로 추정) ([docs/references/plan-status.md](docs/references/plan-status.md)) |

### Claude Code 세션 명령어

| 명령어 | 설명 |
|--------|------|
| `cc [target]` | Claude Code tmux 세션 시작/접속 |
| `cc 552` | pm-552 디렉토리로 세션 시작 (숫자만 입력) |
| `cc main` | 메인 프로젝트 세션 (또는 `cc m`) |
| `ccs` | 모든 worktree의 세션 상태 보기 |
| `cca` | 모든 worktree에 대해 세션 일괄 생성 |
| `cc0` / `ccm` | 메인 프로젝트 세션 단축 |

### Docker Worktree 전환

> **참고**: `dw` 명령어는 project-maker 프로젝트 구조에 맞춰져 있습니다.
> 아래 환경이 갖춰진 경우에만 동작합니다:
> - `docker/docker-compose.dev.yml` (Docker Compose 설정)
> - `scripts/init-dev.sh` (개발 환경 초기화 스크립트)
> - `apps/api/alembic/` (Alembic 마이그레이션)
> - `pnpm` + Vite dev server (프론트엔드)
>
> 해당 구조가 없는 프로젝트에서는 `dw`를 사용하지 않아도 됩니다. 나머지 명령어(`wt`, `wa`, `cc` 등)는 프로젝트 구조와 무관하게 사용 가능합니다.

| 명령어 | 설명 |
|--------|------|
| `dw` | 현재 Docker worktree 상태 표시 |
| `dw 583` | pm-583 워크트리로 Docker+Vite 전환 |
| `dw main` | 기본 project-maker로 복원 (또는 `dw m`) |

`dw` 실행 시 Alembic downgrade → Docker 재시작 → Alembic upgrade → Vite dev server 재시작이 자동으로 수행됩니다.

### tmux 단축 명령어

| 명령어 | 설명 |
|--------|------|
| `tl` | tmux 세션 목록 |
| `tk <name>` | 특정 세션 종료 |
| `tka` | 모든 세션 종료 |
| `td` | 현재 세션에서 detach |

### Git 테스트 명령어

| 명령어 | 설명 |
|--------|------|
| `gtest <branch>` | 메인 프로젝트에서 non-commit 테스트 머지 |
| `greset` | 테스트 머지 초기화 |

### 워크플로우 예시

```bash
# 1. 새 이슈 작업 시작
wa              # worktree 추가 (브랜치 선택)
cc 558          # 해당 worktree에서 Claude Code 시작

# 2. 기존 작업 이어하기
ccs             # 세션 상태 확인
cc 552          # 원하는 세션으로 접속

# 3. Docker 워크트리 전환
dw 583          # Docker + Vite를 pm-583으로 전환
dw main         # 작업 끝나면 메인으로 복원
```

## 변경 이력

[CHANGELOG.md](./CHANGELOG.md) 참조

## 기여

문제 보고나 개선 제안은 이슈를 생성해주세요.

## 라이선스

MIT License
