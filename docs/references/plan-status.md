# Plan 진행 상태 (plan-status)

에이전트가 승인된 Plan 의 Step 목록을 JSON 으로 두고, 각 Step 을 시작·완료·막힘으로 갱신하며 진행한다. 에이전트는 다음 Step 을 파일에서 읽고, 사람은 셸에서 `wbs`(TUI)·`wbs list`·`wbs show` 로 진행 상황을 본다. 외부 서비스(Notion·GitHub)에는 쓰지 않는다.

## 저장 위치

- 실제 파일: `~/.local/share/plan-status/<저장소>/<worktree>/` (`PLAN_STATUS_STORE` 또는 `XDG_DATA_HOME` 으로 변경)
- worktree 안의 `tmp/plan-status` 는 위 경로로 가는 심볼릭 링크다. `ult-flow.mjs wt-add` 가 worktree 를 만들거나 다시 쓸 때 만든다(결과 JSON 의 `plan_status_dir`). 연결에 실패해도 worktree 는 만들고, 실패 사유를 표준 오류와 결과의 `plan_status_error` 로 알린다. 사유를 해결한 뒤 `plan-status link` 로 다시 연결한다. 직접 만들 때도 `plan-status link`.
- `ult-notion.mjs story-run`(`ult-flow.mjs story-eval`)은 Ready Task 마다 표준 Task Plan(s1~s7)을 `<output_dir>/plans/<taskRunId>.json` 으로 쓰고 Task worktree 에 `link`+`init` 으로 등록한다(이미 Plan 이 있으면 그대로 둠, worktree 가 없으면 `pending` 이라 worktree 를 만든 뒤 `init --file`). 활동 기준은 설치 루트가 `.codex` 면 `files`, 아니면 `hook`. 결과는 summary 의 `wbs.state`.
- `link` 는 `meta.json` 에 현재 브랜치(`branch`)와 worktree 경로(`worktree_path`)를 남긴다. `link`·`import`·`init`(`--dir` 없이 worktree 에서 실행할 때)은 기록 디렉터리가 다른 작업의 것이면 기록을 옮기거나 지우지 않고 오류로 멈춘다. 같은 worktree 경로에 다른 브랜치로 새 worktree 를 만든 경우(`wt-add` 가 브랜치 번호로 같은 경로를 고르는 경우)는 `branch` 가 달라서, 같은 저장소에서 다른 부모 폴더에 같은 이름의 worktree 가 함께 있는 경우는 기록된 `worktree_path` 가 아직 있어서 멈춘다. 오류에 나온 기록 디렉터리를 다른 곳으로 옮기거나 지운 뒤(끝난 기록은 `prune`) 다시 실행한다. 기록된 worktree 가 사라졌고 브랜치가 같으면(worktree 이동) 이어 쓴다. `branch`·`worktree_path` 가 없는 기존 기록은 그대로 쓴다.
- worktree 를 지워도 파일은 남는다. `list` 는 worktree 가 없고 Step 이 남아 있으면 `중단`, 모두 끝났으면 `종료` 로 표시한다.
- 메인 체크아웃에는 연결하지 않는다. `link` 는 메인 체크아웃(또는 git worktree 가 아닌 곳)이거나 `tmp` 가 심볼릭 링크면 거부한다. 다른 명령은 `--dir` 없이 `tmp/plan-status` 가 없거나 중앙 저장소 밖을 가리키면 아무것도 쓰지 않고 멈춘다.
- 기록은 자동으로 지우지 않는다. `prune` 이 `종료` Task 중 마지막 활동이 `--days`(기본 30)일보다 오래된 것을 보여주고, `--yes` 일 때만 지운다. `--include-stopped` 는 `중단` Task 도 대상에 넣는다. 권한 등으로 읽을 수 없는 저장소 디렉터리(ENOENT·ENOTDIR 이 아닌 오류)가 있으면 `prune` 은 일부 기록만 정리하지 않고 그 경로를 표준 오류에 알린 뒤 종료 코드 1 로 끝난다(`list`·TUI 는 그 저장소만 건너뜀).
- 사용자가 고른 기록은 `remove`(TUI 에서는 `d`)로 지운다. TUI 확인 질문이 떠 있는 동안 터미널이 좁아져 마지막으로 그린 질문이 잘렸으면 `y` 는 삭제가 아니라 취소이고 `좁아서 삭제 불가` 를 보인다. 종료 판정은 바꾸지 않는다. key 는 `list --json` 의 `key`(`<저장소>/<worktree 이름>`)와 정확히 일치해야 하고(`..`·절대경로·슬래시 개수 다름·`.` 으로 시작하는 이름은 `not_found`), `진행` Task 는 `--force` 가 없으면 `in_progress` 로 거부한다. key 의 두 구성 요소를 실제 디렉터리 엔트리 이름과 문자열로 정확히 비교해 찾고(대소문자를 구분하지 않는 볼륨에서 철자가 다른 key 는 `not_found`), 그 기록만 분석한다(저장소 전체를 분석하지 않음). 없음(ENOENT·ENOTDIR)이 아닌 탐색 오류(권한 등)는 그 key 의 `error` 다. 추정 메모 없이 삭제 직전 상태를 다시 읽으므로, 손상된 다른 기록이 있어도 정상 key 는 지워진다. 분석·삭제 중 예외는 그 key 만 `error` 로 거부하고 나머지를 계속 처리한다. 지우는 방식은 `prune` 과 같다: 기록 디렉터리를 같은 저장소 안 숨김 이름(`.removing-<무작위>`)으로 rename 한 뒤 지운다(rename 이 실패하면 기록이 그대로 남아 같은 key 로 다시 시도할 수 있고, rename 뒤 정리 실패는 기록이 이미 목록에서 빠졌으므로 삭제로 본다. 숨김 잔여물은 다음 삭제 때 정리). 비게 된 저장소 디렉터리도 정리한다. 값을 받는 옵션(`--store`·`--dir`·`--days`·`--file` 등, `--note`·`--reason` 제외)에 값이 없거나 다음 토큰이 `--` 로 시작하면 저장소를 열기 전에 사용법 오류(1)다. `--` 단독 토큰 뒤는 모두 위치 인자다(`remove --json -- --repo/task`). 프로세스 간 잠금은 없어, 다른 프로세스가 삭제 직전에 바꾼 상태까지는 보장하지 않는다. `--json` 출력은 `{"removed":[{"key","lifecycle"}],"refused":[{"key","reason"}]}`(reason: `not_found`·`in_progress`·`error`)이고 거부가 하나라도 있으면 종료 코드 1, key 가 없으면 사용법 오류(1)다. PR 은 캐시만 읽고 `gh` 를 기다리지 않는다.

| 파일 | 내용 | 스키마 |
|---|---|---|
| `plan.rN.json` | Plan 개정본. 덮어쓰지 않고 번호를 늘린다 | `schemas/plan.schema.json` |
| `status/<agent>.json` | 에이전트별 Step 상태와 이벤트 이력. 파일명은 담당 이름을 일대일로 인코딩한다(영문·숫자·`-` 는 그대로, 나머지 바이트는 `_XX`) | `schemas/plan-status.schema.json` |
| `activity.json` | 마지막 활동 시각(정체 판정용) | - |
| `meta.json` | 저장소·worktree 경로, 브랜치, 활동 기준. 가져온 기록은 `source: "imported"`·`imported_at` | - |
| `pr-cache.json` | Task 의 PR 조회 결과(1분 캐시, 지워도 됨) | - |
| `seen.json` | 가져온 기록에서 관찰한 마지막 활동 시각(prune 용, 지워도 됨) | - |

## Plan 입력

```json
{
  "intent": "사용자가 원하는 것과 기대 결과물",
  "story": "선택, 같은 값의 Task 를 TUI 에서 한 Story 로 묶음",
  "task": { "title": "선택", "issue_url": "선택, 읽기 전용 참조 키" },
  "steps": [
    { "id": "s1", "title": "기존 코드 분석", "agent": "backend", "detail": "할 일(여러 줄 가능)" },
    { "id": "s2", "title": "엔드포인트 구현", "agent": "backend", "depends_on": ["s1"], "verify": "단위 테스트" }
  ]
}
```

`id` 는 영문·숫자·`_-`, `depends_on` 은 같은 Plan 안의 id 만, 순환은 거부한다. `agent` 가 없으면 `main`. `detail` 은 Step 에서 할 일, `verify` 는 완료 기준이며 TUI 상세 화면에 나온다.

## 명령

셸에서는 dev-tools 가 정의하는 `wbs` 함수를 쓴다(`plan-status` 는 같은 함수의 긴 이름). 인자 없이 `wbs` 를 실행하면 TUI 가 열린다. 에이전트·스크립트는 셸 함수를 읽지 않으므로 `node ~/.claude/scripts/plan-status.mjs`(Codex: `node ~/.codex/scripts/plan-status.mjs`)로 실행한다. 아래 예시의 `plan-status` 는 둘 중 하나를 뜻한다.

```text
plan-status init --file plan.json [--activity files] # 개정 1 등록 (Hook 없는 에이전트는 --activity files)
plan-status activity hook|files                   # 정체 판정의 활동 기준 변경
plan-status step start s1                         # PENDING → IN_PROGRESS (선행 Step 이 DONE 이어야 함)
plan-status step done s1 [--note 메모]
plan-status step fail s1                          # 다시 start 하면 시도 횟수 증가
plan-status step block s1 --type decision --reason "인증 방식 결정 필요"
plan-status step note s1 --note "조사 끝, 구현 시작 전"   # 상태·담당·경과는 그대로 두고 메모만 남김(--agent 는 작성자로 기록)
plan-status revise --file plan.json --reason 사유 [--approve]
plan-status approve 3 | reject 3
plan-status touch                                 # 활동 시각 갱신(Hook 용)
plan-status                                       # 인자 없이 = TUI (tui [--once] 와 같음)
plan-status show [--json] | list [--json] | tui [--once]
plan-status prune [--days 30] [--include-stopped] [--yes]  # 끝난 Task 기록 정리(--yes 없으면 목록만)
plan-status remove [--force] [--json] [--store 경로] [--] <key>...  # 고른 Task 기록 삭제(key 는 list --json 의 key)
```

기본 대상은 현재 디렉터리의 `tmp/plan-status` 이고 `--dir` 로 바꾼다. 에이전트는 JSON 을 직접 고치지 않고 이 명령만 쓴다(스키마 검증·허용된 전이·원자적 쓰기).

같은 worktree 의 상태 변경과 개정은 `tmp/plan-status/.lock` 잠금으로 한 번에 하나씩 처리한다(5초 대기, 10초 넘은 잠금은 지움). 그래서 병렬 에이전트가 같은 파일·다른 파일에 동시에 써도 기록을 잃지 않는다.

허용 전이: `PENDING → IN_PROGRESS|BLOCKED`, `IN_PROGRESS → DONE|BLOCKED|FAILED`, `BLOCKED → IN_PROGRESS`, `FAILED → IN_PROGRESS`. `DONE` 은 끝이다.

## 개정

- `intent` 는 개정할 수 없다. 의도가 바뀌면 새 Plan 이다.
- 자동 승인: Step id 와 문구가 그대로인 변경(순서·`depends_on`·`agent`), 그리고 분할(삭제한 Step 하나를 새 Step 2개 이상이 각각 `replaces: [옛 id]` 로 대신함).
- 사용자 승인 필요: Step 추가·삭제, 제목·`detail`·`verify` 변경, 1:1 대체(새 Step 하나가 옛 Step 하나를 대신함, 문구 변경과 같음), 병합(새 Step 하나가 여러 Step 을 대신함). 승인 전에는 `proposed` 로 남고 현재 개정이 바뀌지 않는다. 사용자 확인 뒤 `approve`, 또는 확인을 받고 `--approve` 로 바로 적용한다.
- 현재 Task 범위를 넘는 작업은 Step 으로 추가하지 않고 carryover 로 기록한다.
- 삭제된 Step 은 `superseded` 로 진행률에서 빠지고, 그 id 는 다시 쓸 수 없다.

## 주의 필요 판정

| 표시 | 조건 |
|---|---|
| 판단 필요 | `BLOCKED` + `--type decision` |
| 정체 | `IN_PROGRESS` 인데 마지막 활동(Step 갱신 또는 `touch`)이 10분 넘게 없음 |
| 실패 / 막힘 | `FAILED` / 그 밖의 `BLOCKED` |
| 장시간 | `IN_PROGRESS` 경과가 30분(`longMinutes`)을 넘음. Step 별 예상 시간은 쓰지 않는다 |

기준 시간은 저장소 루트의 `.plan-status.json` 으로 바꾼다(worktree 의 파일을 먼저, 없으면 메인 체크아웃의 파일을 읽는다). 양수가 아닌 값은 무시하고 기본값을 쓴다.

```json
{ "stall_minutes": 10, "long_minutes": 30 }
```

### 활동 기준 (정체 판정)

| 기준 | 대상 | 활동으로 보는 것 |
|---|---|---|
| `hook`(기본) | Claude Code | Step 갱신, 그리고 도구 호출마다 실행되는 `PostToolUse` hook 의 `touch` |
| `files` | Hook 이 없는 에이전트(Codex 등) | Step 갱신·`touch` 에 더해 worktree 의 바뀐 파일(추적·미추적, gitignore 제외, `tmp/plan-status` 제외) 수정 시각과 마지막 커밋 시각 |

- Claude Code 용 hook(`PostToolUse`, matcher `*`, `node ~/.claude/scripts/plan-status.mjs touch`)은 `setup.sh`·`setup.ps1` 이 `install-settings.mjs --ensure-hook` 으로 넣는다. 이미 있으면 그대로 두고, 다른 hook·설정은 건드리지 않는다. `touch` 는 hook 입력(stdin JSON)의 `cwd`, 없으면 현재 디렉터리에서 위로 올라가며 `tmp/plan-status` 를 찾고, 없으면 아무것도 하지 않는다. 도구 호출마다 실행되므로 30초 안에 이미 기록했으면 다시 쓰지 않는다. 모든 저장소에서 실행되므로, 찾은 `tmp/plan-status` 의 실제 경로가 중앙 저장소 아래일 때만 쓴다(저장소에 커밋된, 다른 곳을 가리키는 링크는 따라가지 않음).
- Kiro 는 `setup-kiro.sh` 가 스크립트를 설치하지 않으므로, 같은 PC 에 `setup.sh`·`setup-codex.sh` 설치본이 있을 때만 쓸 수 있다.
- Hook 이 없는 에이전트는 Plan 을 등록할 때 `init --file plan.json --activity files` 로 등록한다. 나중에 바꿀 때는 `plan-status activity files|hook`.
- `files` 기준은 파일을 읽기만 하는 조사 단계를 활동으로 보지 못한다. 그런 Step 은 중간에 `touch` 를 실행한다.

## TUI

`wbs`(또는 `plan-status tui`)는 모든 Task 를 1초마다 다시 읽어 보여준다. 화면은 간트(기본)와 표 두 가지이고 `t` 로 바꾼다. Story 는 Plan 의 `story` 값으로 묶고, 값이 없는 Task 는 `(Story 없음)` 아래에 둔다. 같은 Story 안에서는 먼저 시작한 Task 가 위에 온다.

### 간트 화면

- 왼쪽 열은 Story, Task, Step, 담당이다(90열 미만에서는 Story, 100열 미만에서는 담당 열을 숨긴다). Story·Task 이름은 묶음의 첫 줄에만 쓰고, Story 사이는 실선, Task 사이는 점선으로 나눈다.
- 오른쪽은 시간축이다. 완료 Step 은 시작~완료, 진행 중은 시작~지금, 막힘·실패는 막힌(실패한) 시각부터 지금까지 다른 색으로 그린다(시작 전에 막힌 Step 도 막힌 시각부터). 기록된 시각만 그리고 예상 시간은 쓰지 않으므로, 시작 전 Step 은 막대가 없다. 세로선은 지금 시각이다.
- 눈금은 처음에 전체 기간이 들어가는 가장 작은 값(1분·5분·15분·1시간·4시간·1일)을 고른다. `+`/`-` 로 바꾸고 `←`/`→` 로 시간축을 옮기며 `0` 으로 처음 눈금에 돌아간다.
- 색이 있으면 초록 완료, 노랑 진행 중, 빨강 막힘으로, 색이 없으면 `█` 완료, `▓` 진행 중, `■` 막힘으로 그린다. 하단에 선택한 Step 의 시작·막힘·완료 시각이 나온다.

### 기록 삭제

간트·표 화면에서 `d` 를 누르면 하단에 `<이름> 기록을 지울까요? (y/N)` 이 나오고 `y` 일 때만 지운다(그 외 키는 취소, 확인 중에는 `q` 도 종료가 아니라 취소). 표 화면은 Task 행(Story 행이면 `Story <이름>의 Task N개 기록을 지울까요? (y/N)`)에서 쓰고 Step 행에서는 무시한다. 간트 화면은 Step 행만 있어 선택한 행의 Task 를 지운다. Task 확인 문구에는 전체 key(`<저장소>/<worktree 이름>`)를 보인다. 대상은 마지막으로 그린 화면의 선택 행 식별자로 정한다(그린 뒤 목록 순서가 바뀌어도 다른 행을 지우지 않고, 그 행이 사라졌거나 Story 행의 하위 Task 구성(순서 무관한 key 집합)이 바뀌었으면 확인을 띄우지 않고 하단에 `목록이 바뀌어 다시 선택하세요` 를 알린다). 확인 줄은 긴 key·이름을 남는 폭에 맞춰 줄이고 질문과 `(y/N)` 은 항상 남긴다. 질문과 `(y/N)`(진행 중인 Task 가 있으면 두 번째 확인 문구도)이 폭에 들어가지 않으면 확인을 띄우지 않고 `좁아서 삭제 불가` 를 알린다. 목록을 읽는 사이 저장소 디렉터리가 지워지거나(ENOENT) 권한 등으로 읽을 수 없으면 그 저장소 항목만 건너뛰고 다른 기록은 그대로 보여 준다(`remove` 는 그 key 를 `error` 로 처리). 대상에 `진행` Task 가 있으면 첫 `y` 뒤에 `진행 중인 Task M개가 포함됩니다. 정말 지울까요? (y/N)` 을 한 번 더 묻는다. 이때 진행 중인 Task 의 key 집합을 고정하고, 두 번째 `y` 에서 그 Task 만 강제로 지운다(확인하는 사이 새로 진행이 된 Task 는 `in_progress` 로 거부). 한 번에 들어온 입력(붙여 넣기 등)에서 확인 단계에 들어가거나 다음 단계로 넘어가면 그 입력의 남은 키는 버리고, 확인 중의 `r` 은 취소다. 삭제가 실패하면 하단에 한 줄로 알리고 TUI 는 계속된다.

### 표 화면


- 열: 항목, 단계 진행, 현재 단계, 담당, 경과, 주의 / 사유.
- 단계 진행 막대는 칸 하나가 Step 하나(Plan 순서)다. 폭에 여유가 있으면 Step 마다 최대 4칸으로 넓힌다. 색을 쓰는 터미널에서는 막대 색(초록 완료, 노랑 진행 중, 빨강 막힘·실패, 회색 `░` 대기)으로, 색이 없으면(`NO_COLOR`) 기호(`█` 완료, `▶` 진행 중, `■` 막힘·실패, `·` 대기)로 구분한다. Story 행은 하위 Task 의 칸을 이어 붙인다. 폭을 넘으면 앞쪽 완료 구간을 `█×N` 으로 줄인다.
- 현재 단계는 진행 중·막힘·실패인 첫 Step 과 나머지 개수(`외 N`)다. 없으면 `다음:` Step, `완료`, `(시작 전)` 중 하나.
- 하단에는 선택한 Task 의 단계 흐름(`depends_on` 깊이로 나눈 층, 예: `db → api → [pg · e2e · doc]`)과 진행 중인 Step 이 나온다. Story 를 고르면 Task 별 막대가 나온다.
- Step 행에서 Enter(또는 →)를 누르면 상세 화면이 열린다. 상태·담당·경과·선행·시도 횟수, 내용(`detail`), 완료 기준(`verify`), 막힌 사유, 기록(시작·완료·막힘과 `step note` 메모, 로컬 시각)을 보여준다. ↑↓ 스크롤, Esc·← 목록.

키(표 화면): ↑↓(j/k) 이동, Story·Task 행에서 Enter 는 플랜 화면, →/← 는 펼치기/접기(Space 는 펼침 토글, ← 는 이미 접힌 행에서 부모로), Step 행에서 Enter(또는 →)는 Step 상세, `g`/`G` 처음·끝, `a` 주의 항목만, `r` 즉시 새로고침, `t` 간트, `q` 종료. 간트 화면에서는 Enter 가 Step 상세, 선택한 Step 행 기준으로 `p` 가 그 Task 플랜, `s` 가 그 Story 플랜(Story 없음이면 무시), ←→ 가 시간 이동이다.

### 플랜 화면

- Story 플랜: 경로 `Plan 현황 › <Story>`, Story 이름, 그 Story 의 Task 목록(Task 이름, 단계 `lifecycle`, 진행 n/m, 주의, 의도 `intent`). ↑↓ 로 Task 를 고르고 Enter 로 Task 플랜을 연다. Esc·← 목록.
- Task 플랜: 경로 `Plan 현황 › <Story> › <Task>`, 제목(`task.title`), Issue URL, 의도, 개정 `revision` 과 승인 대기 개정 수, 모든 Step 을 순서대로(상태 기호·id·제목·담당, 아래에 들여써서 내용 `detail`·완료 기준 `verify`·선행 `depends_on`). ↑↓ 로 Step 을 고르고 PgUp/PgDn 으로 한 화면씩 스크롤한다. Enter 로 Step 상세를 열고 Esc 로 Task 플랜에 돌아온다. Esc·← 는 Story 플랜에서 왔으면 Story 플랜, 아니면 목록으로 돌아간다. 선택한 행은 배경색으로, 색이 없으면 줄 앞 `›` 로 표시한다. Plan·메모·사유의 제어 문자는 공백으로 바꿔 출력한다. 끝난 Story·Task 는 접혀서 시작한다. 터미널이 아니면(파이프) 한 화면만 출력한다. Herdr 패널에 띄우면 HerdRabbit 에서도 같은 화면이 보인다.

## 기존 작업 가져오기

wbs 를 쓰기 전에 시작했거나 기록하지 않는 에이전트(예: Kiro)가 진행 중인 worktree 는 `wbs import <worktree 경로...>` 로 등록한다(경로를 주지 않으면 현재 디렉터리). 사람이 요청할 때만 실행한다. 등록은 한 번이면 되고, 다시 실행하면 등록 정보만 갱신한다.

- `import` 는 기록 디렉터리에 `meta.json`(`source: "imported"`, `imported_at`, 저장소·worktree 경로, 브랜치, `activity_source: "files"`)만 쓴다. Plan·상태 파일은 쓰지 않는다. worktree 에는 아무것도 쓰지 않는다(`tmp/plan-status` 링크도 만들지 않음). 메인 체크아웃과 `tmp/current-plan.md` 가 없는 곳은 건너뛴다.
- 진행 상태는 저장하지 않고 `list`·`show`·TUI 가 읽을 때마다 추정한다. 그래서 등록한 뒤 커밋·검증 스냅샷·PR 상태가 바뀌면 다음 조회에 반영된다. TUI 는 1초마다 다시 그리며, 같은 프로세스에서 추정 결과를 5초 동안 재사용한다.
- Step 은 `tmp/current-plan.md` 의 `## 범위` 항목(번호 목록, 없으면 글머리표, 최대 8개)에 `Plan 작성`·`검증 게이트`·`PR 생성`·`PR 리뷰 반영` 을 붙여 만든다. 의도는 `## 의도` 첫 문단, Story·Issue 는 `tmp/story-handoff.json` 에서 읽는다(문자열이 아닌 값은 무시).
- 상태 추정: 커밋이나 바뀐 파일이 있으면 구현 중, `tmp/validation-snapshot.json` 이 있으면 검증 중, 브랜치의 가장 최근 PR(`gh` 가 있을 때)이 열려 있으면 리뷰 반영 중, 병합됐으면 끝, 병합 없이 닫혔으면 `PR 생성` 까지 끝난 것으로 본다. 바뀐 파일은 추적 파일 변경(작업 파일과 스테이징 모두)을 경로와 관계없이 세고, 미추적 파일 중 `tmp/` 아래(Plan 문서·handoff·검증 스냅샷 같은 워크플로 산출물)는 세지 않는다. 범위 항목별 시작·완료 시각은 기록이 없어 Plan 완료부터 검증 시작까지를 똑같이 나눈 값이다. 시각은 뒤 단계보다 늦지 않게 맞춘다(예: 리뷰 중 Plan 문서를 고쳐 수정 시각이 PR 보다 늦으면 Plan 완료는 첫 커밋·검증 시작·PR 생성 중 이른 시각으로 본다).
- PR 조회(`gh pr list`) 결과는 기록 디렉터리의 `pr-cache.json` 에 1분 동안 둔다. 조회는 비동기 자식 프로세스로 하고, `gh` 가 없거나 실패하거나 5초 안에 끝나지 않으면(SIGKILL 로 끊고 남은 출력은 기다리지 않음) 마지막으로 확인한 결과를 쓰고, 확인한 적이 없으면 PR 이 없는 것으로 본다. worktree 와 메인 체크아웃이 모두 사라졌으면 `gh` 를 부르지 않고 마지막으로 확인한 결과만 쓴다. 시간 초과가 나면 그 뒤 1분 동안 같은 프로세스에서 `gh` 를 부르지 않는다. TUI 의 PR 상태는 백그라운드 조회가 끝난 뒤 다음 그리기에 반영된다. 캐시를 쓰거나 읽지 못해도 무시한다.
- 기록된 worktree 경로가 사라졌거나, 같은 경로를 기록된 브랜치가 아닌 worktree(다른 브랜치·detached HEAD)가 쓰고 있으면, 그 경로의 Plan 문서·커밋·파일 활동을 읽지 않고 PR 만 메인 체크아웃에서 기록된 브랜치로 조회한다. 목록에서는 PR 이 병합됐으면 `종료`, 아니면 `중단` 이다. 이때 의도는 기록 디렉터리 이름, 범위 Step 은 `구현` 하나로 표시되고 Story·Issue 는 빠진다. 예전 형식(가져올 때 Plan·상태를 저장하던 때)의 기록은 이 경우 PR 이 병합되지 않았으면 저장된 Plan·상태를 보여 주고(단계는 PR 이 있으면 PR 상태, 없으면 `저장된 상태(worktree 없음)`), 병합됐으면 다른 기록처럼 `종료` 로 보인다.
- 마지막 활동 시각(`last_activity`)은 관찰한 Plan 문서·검증 스냅샷·handoff 수정 시각, 마지막 커밋, PR 생성·병합 시각 중 가장 늦은 것이다. 관찰한 가장 늦은 시각은 기록 디렉터리의 `seen.json` 에 남겨, worktree 가 사라진 뒤에도 그 시각을 쓴다. `prune` 은 이 시각으로 30일을 세고, 가져온 기록은 이번에 PR 조회에 성공했거나 만료 전(1분) 캐시가 있을 때만 고른다. 만료 여부와 마지막 활동은 PR 조회를 모두 기다린 뒤의 시각(실제 현재 시각)으로 다시 판정하고, 이때 같은 프로세스의 추정 메모를 쓰지 않고 worktree·git 을 다시 읽는다. 그래서 조회를 기다리는 동안 만료된 캐시나 그 사이 갱신된 Plan 산출물이 있으면 고르지 않는다. 조회 실패·시간 상한 때문에 만료된 캐시만 있으면(병합 뒤 같은 브랜치에 새 PR 이 생겼을 수 있음) 고르지 않는다.
- 에이전트가 `init` 으로 직접 등록한 기록은 덮어쓰지 않는다. 가져온 등록이 있는 worktree 에서 에이전트가 `init` 을 실행하면 `meta.json` 의 `source`·`imported_at` 만 지우고 정상 기록으로 시작한다(활동 기준 등은 유지). 등록과 `init` 은 같은 잠금을 써서 서로 덮어쓰지 않는다. `link` 만 하고 Plan 이 없는 상태도 가져오기로 등록할 수 있다.
- `list` 는 가져온 기록 뒤에 `[추정] <단계>` 를 붙인다. `list --json`·`show --json` 에는 `source: "imported"`, `phase` 가 들어간다. `import` 는 `tmp/plan-status` 링크를 만들지 않는다. 링크가 없는 worktree 에서 `show` 는 중앙 저장소에서 이 worktree(같은 경로·같은 브랜치)의 가져온 기록을 찾아 읽는다. 쓰기 명령(`step` 등)은 링크가 필요하다.
- `list --json`·`show --json` 의 Task 마다 `pull_request: { number, state, url }`(PR 이 없거나 확인하지 못하면 `null`)가 들어간다. 가져온 기록은 추정에 쓰는 PR 조회 결과를, hook 으로 기록한 Task 는 `meta.json` 에 `branch` 와 조회 위치(기록된 메인 체크아웃 `repo_path` 와 Git 공용 디렉터리가 같은 worktree, 아니면 메인 체크아웃)가 있을 때 같은 조회(`gh pr list --json number,state,url,createdAt,mergedAt`, 1분 캐시 `pr-cache.json`, 5초 제한, 실패하면 마지막 캐시)를 쓴다. `gh` 를 쓸 수 없으면 `null` 이다. `gh` 응답이 배열이 아니거나(빈 배열만 PR 없음), 첫 항목이 객체가 아니거나(`[null]` 등), 첫 항목의 `number` 가 양의 정수가 아니거나, `state` 가 `OPEN`·`CLOSED`·`MERGED` 가 아니거나, `createdAt` 이 유효한 날짜 문자열이 아니면 조회 실패로 보고(캐시의 마지막 성공 값을 지우지 않고, 성공한 적이 없으면 `null`), 조회에 실패하면(`gh` 비정상 종료 포함) 실패도 브랜치와 실제로 `gh` 를 실행한 위치(`failed_cwd`, 메인 체크아웃으로 대신 조회했으면 그 경로)별로 1분 기억해 그동안 그 위치에서 `gh` 를 다시 부르지 않고(같은 경로에 원래 worktree 가 복구되면 바로 다시 조회한다), 마지막으로 성공한 결과(`pr-cache.json`)가 있으면 그 값을 쓴다. 캐시의 `at`·`failed_at` 은 조회가 끝난 시각이고(조회기 줄에서 기다린 시간도 넣는다, 만료 판정에 씀), `started_at` 은 `gh` 를 시작한 시각이다(병합 순서에 씀). 캐시 쓰기는 잠금 없이, 쓰기 직전에 파일을 다시 읽어 병합한 뒤 임시 파일 + rename 으로 원자적으로 바꾼다. 실패 기록은 성공 값을 그대로 두고, 성공 기록은 이미 더 늦게(또는 같은 시각에) 시작한 조회의 성공(`started_at`, 없으면 `at`, 1분 이상 미래인 값은 제외)이 있으면 쓰지 않는다(늦게 끝난 조회가 더 최근에 관찰한 PR 상태를 덮지 않음). 조회 중에 기록이 교체되면(`init` 이 가져온 기록을 직접 기록으로 바꿈) 이전 기록의 조회 결과는 쓰지 않는다. `prune` 은 판정 시각보다 미래인 캐시(시계가 뒤로 보정됨)를 만료로 본다(표시는 1분 미만의 미래를 방금 조회한 것으로 본다). 중앙 저장소 밖의 기록 디렉터리는 파일에 쓰지 않고 그 프로세스의 메모리에만 둔다. 중앙 저장소 안이라도 파일 쓰기(임시 파일·rename)에 실패하면 이번 결과를 메모리에 둔다. 읽을 때는 파일과 메모리 중 확인 시각(성공·실패 중 늦은 것)이 더 새로운 쪽을 쓴다. 조회를 실행하지 않은 경우(시간 초과 뒤 1분 대기, CLI 전체 상한에 걸려 중단, 조회 위치 없음, 같은 저장소가 아닌 worktree)는 실패로 기억하지 않는다. 조회는 PR 을 가장 오래전에 확인한(확인한 적 없는 기록이 먼저) 기록부터 시작한다(출력 순서는 그대로). 같은 경로에 다른 저장소를 체크아웃했으면 그 worktree 에서 조회하지 않는다(hook 기록은 메인 체크아웃에서 조회하고, 가져온 기록은 그 worktree 를 이 기록의 것으로 보지 않는다). 추정에 쓰는 Git 공용 디렉터리 비교는 같은 프로세스에서 5초 기억하지만, `gh` 를 부르기 직전에는 기억 없이 비동기로 다시 비교한다. 캐시에 `url` 이 없으면(예전 캐시) `url` 은 `null` 이다. TUI 의 Task 줄은 `#이슈 PR #N` 을 붙이고(좁은 화면에서는 이름을 먼저 줄이고, 그래도 모자라면 이슈 번호를 빼고 `PR #N` 을 남긴다) Task 플랜 화면은 PR 상태와 URL 을 보여 준다.

## 제한 사항

- 저장 키는 `<메인 체크아웃 폴더 이름>/<worktree 폴더 이름>` 이다. 폴더 이름이 같은 서로 다른 저장소에서 같은 이름의 worktree 를 만들면 같은 기록 디렉터리를 함께 쓴다.
- Kiro 는 `setup-kiro.sh` 가 스크립트를 설치하지 않으므로 같은 PC 에 `setup.sh`·`setup-codex.sh` 설치본이 있어야 쓸 수 있다.
- `files` 활동 기준은 파일을 읽기만 하는 단계를 활동으로 보지 못한다.
- 같은 worktree 에서 브랜치 이름을 바꾼 뒤 `link` 를 다시 실행하면 다른 작업으로 보고 멈춘다. 같은 작업이면 `meta.json` 의 `branch` 를 고치거나 기록 디렉터리를 옮긴다.
- `branch` 가 없는 기존 기록(브랜치를 기록하기 전에 만든 것)은 같은 경로에 다른 브랜치로 만든 새 worktree 에서도 그대로 이어 쓴다. 이전 작업인지 구별할 근거가 없어서다. 그 경우 기록 디렉터리를 직접 옮기거나 지운다.
- 같은 저장소에서 다른 부모 폴더에 같은 이름의 worktree 를 만들면(`wt-add` 밖에서 직접 만든 경우) 두 번째 worktree 의 `link`·`import`·`init` 은 멈춘다. 다만 `tmp/plan-status` 링크를 직접 만들면 `touch` 는 링크 대상 기록의 worktree 를 확인하지 않아 활동이 섞여 정체 경고가 늦어질 수 있다.
- 가져온 기록은 Plan 문서·커밋·PR 로 매번 추정하므로 사람이 Step 을 직접 진행·막힘으로 바꿀 수 없다(바꾸려면 `init` 으로 직접 등록). worktree 가 사라진 뒤에는 PR 상태만 반영된다.
- 가져온 기록(`wbs import`)은 등록 정보와 캐시(`meta.json`·`pr-cache.json`·`seen.json`)만 담고 진행 상태는 매번 worktree·git·PR 에서 다시 계산한다. 그래서 `prune` 이 PR 조회 실패·캐시·활동 시각 추정 때문에 예상보다 일찍 고르더라도 잃는 진행 기록은 없고, 다시 `wbs import` 하면 된다. 마지막 활동 시각은 Plan 문서·검증 스냅샷·handoff·커밋·PR 시각만 보며(다른 소스 파일 수정 시각은 남기지 않음), `seen.json` 은 동시 조회에서 잠금 없이 쓴다. 브랜치 없이 가져온 기록(detached HEAD)은 PR 을 조회하지 않는다.
- TUI 의 그리기와 키 처리는 PR 캐시만 읽고 `gh` 를 기다리지 않는다. 대화형 TUI 는 1초 갱신마다 조회할 차례인 Task(만료됐고 1분 안의 실패 기억이 없음)를 백그라운드 조회기에 넘긴다. 조회기는 동시에 2건까지, Task 마다 진행 중 조회 1건만 실행하고, 끝날 때마다 화면을 다시 그린다. 실제로 조회를 실행해 캐시가 바뀐 경우에만 다시 그리고, 조회를 실행하지 않은 대상(`gh` 대기 중, 다른 저장소의 worktree 로 조회 위치 없음)은 그 조회가 끝난 시각부터 조회기 안에서 30초 동안 다시 넣지 않는다(파일에 기억하지 않음, 마지막 성공 값 유지). 조회 대상은 목록에 나오는 Task(가져온 기록, Plan 이 있는 hook 기록)뿐이고, `link` 만 한 기록은 조회하지 않는다. 조회 직전의 Git 공용 디렉터리 확인(`git rev-parse`)도 시간 초과·중단 때 SIGKILL 로 끊고, 하위 프로세스가 물려받은 출력 파이프를 닫은 뒤 EOF 를 기다리지 않고 끝낸다. 한 번의 예약에 같은 Task 가 여러 번 들어와도 조회는 하나만 넣는다. 그래서 캐시가 만료된 PR 은 조회가 끝날 때까지(최대 5초) 마지막으로 확인한 값으로 보인다. `tui --once`·파이프 출력과 CLI `list`·`show`·`import` 는 조회를 병렬(동시 4건)로 실행해 모두 끝나거나 전체 상한 10초가 지난 뒤 출력한다(상한에 걸린 조회는 중단하고 캐시로 출력). `import` 에 경로를 여러 개 주면 등록은 경로마다 하고 PR 조회는 한 번에 모아 같은 상한으로 처리한다. `prune` 은 hook 으로 기록한 Task 의 PR 을 조회하지 않고, 종료 여부가 PR 병합에서 나오는 가져온 기록만 조회한다.
- 캐시 쓰기에 잠금이 없어서, 두 프로세스가 같은 Task 의 `pr-cache.json` 을 거의 동시에 읽고 쓰면 나중에 rename 한 쪽의 병합 결과가 남는다(예: 조금 더 오래된 성공 값이나 실패 기억이 빠짐). 파일은 항상 완전한 JSON 이고, 빠진 값은 다음 조회(1분 안)에서 다시 채워진다.
- `prune --yes` 는 고른 뒤 지우기 전까지 기록을 다시 확인하지 않는다. 30일 넘게 멈춘 종료 기록이 그 짧은 사이에 개정되는 경우는 다루지 않는다.
- 담당 상태 파일명은 대소문자를 그대로 쓴다. 대소문자를 구분하지 않는 파일시스템(macOS 기본, Windows)에서 `QA`·`qa` 처럼 대소문자만 다른 담당을 한 Plan 에 함께 쓰면 두 번째 담당의 기록이 거부된다.
- 이미 시작했거나 끝난 Step 에 개정으로 미완료 선행 Step 을 더해도 그 Step 의 상태는 되돌리지 않는다. 선행 조건은 시작(`step start`) 때만 확인한다.
- 상태·개정 파일이 손상되면(직접 편집 등, 쓰기는 원자적) `list`·TUI 가 오류로 멈춘다. 오류에 나온 파일을 고치거나 그 기록을 지운다.
- TUI 는 방향키 등 이스케이프 시퀀스가 여러 입력 조각으로 나뉘어 도착하면(느린 원격 연결) 단독 Esc 로 처리할 수 있다.
- 저장소 `.gitignore` 가 `!/tmp/plan-status` 로 무시를 명시적으로 해제하면 `info/exclude` 가 적용되지 않아 링크가 미추적 파일로 남고 `wr` 이 삭제를 거부할 수 있다.
