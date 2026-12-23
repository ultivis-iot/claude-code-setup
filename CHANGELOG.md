# Changelog

## Unreleased

- 기본 검증을 의도(`intent-validator`)와 상태·테스트(`test-validator`)로 줄였다(#52). `security-validator` 는 권한·공유·외부 전송·입력 신뢰 경계가 바뀔 때, `doc-validator` 는 문서가 바뀔 때 실행하고, 실행하지 않으면 `SKIP` 과 사유를 남긴다(문서가 바뀌었는데 `SKIP` 이면 `ready` 거부). `code-simplifier` 는 요청 시에만 실행한다. `security-validator`·`test-validator` 는 `sonnet` 으로 바꾸고 권한·상태 관점의 확인 항목을 넣었으며, 실패 시나리오가 확인된 medium 이상은 FAIL 이다. 추가·수정한 통합 테스트는 PR 전에 통과해야 한다.
- `/review-cycle` 은 기계 리뷰 2라운드를 기본으로 한다. 2라운드 이상의 지적을 모두 처리했고 고친 지적이 1건 이상이며 모두 medium·low 이면 `review-findings.mjs` 가 현재 HEAD 의 로컬 검증(`ready`)과 CI 로 완료를 낸다(`local_only`). critical·high 를 고쳤으면 한 번 더 기다린다. 로컬 검증이 놓친 high 를 PR 코멘트에 적는다.
- 검증 게이트가 실제 테스트 실행을 요구한다. 문서 외 파일이 바뀐 `test-validator` PASS/WARN 은 `test_execution` 에 명령과 종료 코드가 있어야 `ready` 를 통과한다(이전 결과는 다시 검증). `test-validator`·`security-validator` 는 diff 를 끝까지 읽지 못하면 통과시키지 않고, 모의 객체만으로 확인한 DB 동시성·서버 계약을 실행으로 보지 않는다. draft PR 도 `ready` 통과 뒤에만 만든다.
- 로컬 완료는 현재 HEAD 에서 기록한 `fixed` 만 인정하고, 리뷰 status 와 이름이 같은 CI 작업은 제외하지 않는다(PR #53 리뷰).
- **업데이트 주의**: 저장소의 Git hook 에 복사된 게이트는 `--update` 로 바뀌지 않는다. `hooks/install-hooks.sh` 를 설치한 저장소는 다시 실행해야 한다(예전 게이트는 5종 결과를 요구해 push 를 거부한다).

- `ult-flow.mjs story-eval`(`ult-notion.mjs story-run`)이 Ready Task 마다 WBS(`plan-status`)를 등록한다. 표준 Task Plan(s1~s5 worker, s6·s7 main)을 `plans/<taskRunId>.json` 으로 쓰고 Task worktree 에 연결·등록하며(이미 Plan 이 있으면 `existing` 으로 두고, worktree 가 없으면 `pending`, 실패는 `error` 로 기록하고 계속), summary 의 `WBS` 열·`wbs` 필드와 프롬프트의 WBS 절(Step 갱신 명령)을 더했다. Story Task 실행에서 WBS 등록이 매번 빠지던 문제를 막는다. 리뷰 반영: worktree 브랜치가 Task 브랜치와 다르면 등록하지 않고 `error`, Plan 파일 쓰기 실패도 Task 별로 격리, `existing` Plan 의 프롬프트는 표준 Step 대신 그 Plan 을 따르게 하고, 프롬프트의 경로 인자는 작은따옴표로 감싸며, worktree 저장소·브랜치를 모두 확인하지 못하면 등록하지 않고(작업자는 시작 전에 보고), handoff 의 worktree 경로가 사라졌으면 브랜치로 다시 찾으며, `existing` Plan 프롬프트는 `--agent` 를 고정하지 않고 일부만 끝난 Plan 의 재개 방법을 안내하고, 메인 에이전트의 s6·s7 갱신 명령과 s6 시작 전 기록 누락 복구·도입 전 Review Task 처리 절차를 `ult-story-run.md`·`ult-notion.md` 에 더했다. 호출 위치가 아니라 Task 저장소에서 브랜치·worktree 를 찾고(ssh:// origin 도 인식), worktree 루트가 아니면 등록하지 않으며, `story-herdr` 는 등록이 확정 실패한 Task 의 세션을 열지 않는다. origin 호스트는 정확히 github.com 만 인정하고 저장소 이름 대소문자는 구분하지 않으며, 검색 루트를 만들 수 없어도 해당 Task 만 건너뛰고, `plans` 가 심볼릭 링크면 쓰지 않는다. 리뷰 단계에서 Plan 이 없거나 s6 선행 Step 이 끝나지 않았으면 상태를 추정해 기록하지 않고 사용자에게 알린다. `core-workflow.md`·`ult-notion.md`·`ult-story-run.md`·`plan-status.md` 에 필수 규칙을 반영했다.

- `review-findings.mjs` 가 GitHub Free 의 private 저장소에서 완료를 낼 수 있다. 요금제가 rulesets·브랜치 보호를 막는 403(`Upgrade to GitHub Pro or make this repository public`)은 조회 실패(`required_unknown`)가 아니라 그 출처를 건너뛰는 것으로 보고 `checks.required_unsupported` 를 참으로 둔다. 다른 출처에서 읽은 필수 check 는 그대로 기다리고, 리뷰 브리지 status(`ai-review`, `REVIEW_STATUS_CONTEXT`) 말고 다른 check 가 없으면(CI 미등록) 완료가 아니다. 그동안 이런 저장소에서는 `complete` 가 항상 거짓이라 `/review-cycle` 이 지적 0건에서도 사람에게 완료 여부를 물었다. 요금제 문구가 없는 403 과 다른 조회 실패는 이전처럼 모름이다.
- `plan-status` remove AI 리뷰 4라운드 반영(PR #49). `prune` 은 읽을 수 없는 저장소 디렉터리가 있으면 일부만 정리하지 않고 경로를 알린 뒤 종료 코드 1 로 끝난다(`listTasks`·TUI 목록은 계속 건너뜀). TUI 삭제 확인 중 터미널이 좁아져 질문이 잘렸으면 `y` 를 승인으로 받지 않고 취소하며 `좁아서 삭제 불가` 를 보인다.
- `plan-status remove [--force] [--json] <key>...` 와 TUI `d` 키로 사용자가 고른 Task·Story 기록을 지울 수 있다(`prune` 과 같은 삭제, `진행` Task 는 `--force`·TUI 이중 확인). 종료 판정 로직은 그대로다.
- `plan-status` CLI 인자 해석 변경: 값을 받는 옵션(`--store`·`--dir`·`--days`·`--file` 등, `--note`·`--reason` 제외)은 값이 없거나 다음 토큰이 `--` 로 시작하면 저장소를 열기 전에 사용법 오류(1)로 끝나고, `--` 단독 토큰 뒤는 모두 위치 인자다(옵션 종료).
- `plan-status prune` 도 기록 디렉터리를 같은 저장소 안 숨김 이름(`.removing-<무작위>`)으로 rename 한 뒤 지운다(`remove` 와 공용). rename 이 실패하면 기록이 그대로 남고, rename 뒤 정리 실패는 숨김 잔여물로 남겨 다음 삭제 때 정리한다.
- `plan-status` 비동기 PR 조회 AI 리뷰 2라운드 반영(PR #48). 캐시 병합 순서를 `gh` 를 시작한 시각(`started_at`)으로 정해 늦게 끝난 조회가 더 늦게 시작한 조회의 PR 상태를 덮지 않는다(`at` 은 끝난 시각으로 만료 판정에 그대로 쓴다). 조회기 예약에 같은 Task 가 여러 번 들어와도 하나만 넣는다. 실패 기억(`failed_cwd`)은 실제로 `gh` 를 실행한 위치를 남겨, 메인 체크아웃에서 대신 조회해 실패한 기억이 같은 경로에 복구된 worktree 의 조회를 막지 않는다. 조회 직전 Git 공용 디렉터리 확인은 `spawn` 으로 바꿔 시간 초과·중단 때 출력 파이프를 닫고 바로 끝낸다(하위 프로세스가 파이프를 물려받아도 EOF 를 기다리지 않음). 조회 시작 때 기록의 식별 정보(`meta.json` 의 `source`·`imported_at`·브랜치 등)를 잡아 두고, 조회 중 `init` 으로 기록이 교체되면 결과를 캐시에 쓰지 않는다. `prune` 은 판정 시각보다 미래인 캐시를 만료로 본다(시계가 뒤로 보정된 경우 fail-closed).
- `plan-status` 비동기 PR 조회 AI 리뷰 1라운드 반영(PR #48). `prune` 은 PR 조회를 모두 기다린 뒤 판정 시각을 다시 잡고(`now` 를 주입하지 않으면 실제 현재 시각) 추정 메모 없이 활동·캐시를 다시 읽어, 조회 대기 중 만료된 병합 캐시나 갱신된 Plan 산출물로 기록을 고르지 않는다. 조회기(`createPrLookups`)는 줄에서 기다린 시간을 기록 시각(`at`·`failed_at`)과 조회 생략 30초 기억에 넣는다. 중앙 저장소 밖 기록은 파일·메모리 캐시 중 확인 시각이 더 새로운 쪽을 읽고, 중앙 저장소 안에서 캐시 파일 쓰기에 실패하면 이번 결과를 메모리에 남긴다. `import` 의 여러 경로는 PR 조회를 한 번의 `refreshPullRequests`(동시 4건, 상한 10초)로 모은다(`importWorktrees` 추가). 조회 직전 Git 공용 디렉터리 확인은 시간 초과·중단 때 SIGKILL 로 끊는다(`execFile` 의 `signal` 중단은 `killSignal` 을 따르지 않아 직접 처리). PR 조회 대상은 Plan 이 있는 hook 기록과 가져온 기록만 모은다.
- `plan-status` PR 조회를 비동기로 바꿨다. TUI 의 그리기·키 처리는 PR 캐시(파일, 중앙 저장소 밖 기록은 메모리)만 읽고 `gh` 를 기다리지 않는다. 대화형 TUI 는 1초마다 조회할 차례인 Task 를 백그라운드 조회기(`createPrLookups`, 동시 2건, Task 마다 진행 중 1건, 확인 시각이 오래된 순)에 넘기고 조회가 끝나면 다시 그린다. `gh` 와 조회 직전의 Git 공용 디렉터리 비교는 비동기 자식 프로세스로 실행한다(5초 제한). CLI `list`·`show`·`import`·`prune` 과 `tui --once`·파이프 출력은 조회를 병렬로 실행해 끝나거나 전체 상한 10초가 지나면 출력한다(`main`·`importWorktree`·`prune` 은 Promise 를 돌려주고, 결과를 기다리는 `listTasksAsync`·`analyzeAsync` 를 더했다). `analyze`·`listTasks` 는 조회하지 않는다. 비동기로 필요 없어진 TUI 갱신 주기별 조회 한도·`maxPrLookups`·`prBudget`·`deadline`·키 처리용 캐시 전용 분기와 `pr-cache.json.lock` 잠금을 없앴다. 캐시는 쓰기 직전에 다시 읽어 더 새로운 성공·실패를 남기는 쪽으로 병합하고 임시 파일 + rename 으로 쓴다. 가져온 기록의 추정 메모(5초)에서 PR 을 빼고 PR 상태는 매번 캐시에서 읽어, `prune` 이 만료 직전에 기억한 PR 상태를 재사용하지 않는다. `prune` 은 hook 기록의 PR 을 조회하지 않고 가져온 기록만 조회한다. 키 여러 개가 한 번에 들어와도 목록(Git 상태)은 한 번만 만든다. 검증 지적 반영: TUI 는 실제로 조회를 실행해 캐시가 바뀐 경우에만 다시 그린다. 조회를 실행하지 않은 대상(`gh` 대기 중, 다른 저장소의 worktree 로 조회 위치 없음)은 조회기 안에서 30초 동안 다시 넣지 않고 파일에 기억하지 않는다. 캐시의 `at`·`failed_at` 은 조회가 끝난 시각이고, 한 틱에서 읽은 캐시를 조회 대상 판정과 정렬이 함께 쓴다. CLI 동시성은 `CLI_PR_CONCURRENCY`(4)이고 `runTui` 는 항상 Promise 를 돌려준다.
- `plan-status` `list --json`·`show --json` 에 Task 별 `pull_request: { number, state, url }`(없으면 `null`)를 더했다. 가져온 기록은 PR 추정에 쓰는 조회 결과를, hook 으로 기록한 Task 는 `meta.json` 의 브랜치·worktree 로 같은 조회(1분 캐시·5초 제한·실패 시 마지막 캐시)를 쓰고 `gh` 를 못 쓰면 `null` 이다. `gh pr list --json` 에 `url` 을 더했다. TUI 의 Task 줄에 `#이슈`(`/issues/N` 주소만)와 `PR #N` 을, Task 플랜 화면에 PR 상태·URL 을 보여 준다. 조회 실패(`gh` 비정상 종료, 쓸 수 없는 응답 포함)도 `pr-cache.json` 에 `failed_at`·`failed_cwd` 로 1분 기억해 TUI 갱신마다 `gh` 를 다시 부르지 않고, 마지막 성공 값은 유지한다.
- `plan-status` 간헐 실패 수정: `lookupPullRequest` 의 경과 시간 측정 시계를 `clock` 옵션으로 주입할 수 있게 하고, `listTasksAsync`·`analyzeAsync`·`prune` 이 `now` 를 주입받으면 경과 시간을 0 으로 재 가짜 시계 테스트가 실제 경과 시간에 흔들리지 않게 했다. `prTargetOf` 의 쓰지 않는 `store` 인자 제거, 진입점 `.catch` 추가, `refreshPullRequests` 옵션 전개를 헬퍼로 통일.
- `plan-status` PR 번호 리뷰 반영(PR #47). `gh` 응답이 배열이 아니면(`{}`) PR 없음이 아니라 조회 실패로 보고, PR 번호가 양의 정수가 아니거나 `createdAt` 이 유효한 날짜 문자열이 아닌 항목도 실패로 봐 직전 성공 캐시를 지키게 했다. 실패 기록은 쓰기 직전에 `pr-cache.json` 을 다시 읽어 다른 프로세스가 쓴 새 성공 값을 보존한다. 시간 초과 뒤 1분 대기·목록 조회 시간 상한(10초, `PR_LIST_BUDGET_MS`, 비동기 전환으로 제거)·조회 위치 없음으로 `gh` 를 실행하지 않은 Task 는 실패로 기억하지 않는다. worktree 경로를 다른 저장소가 다시 쓰면 Git 공용 디렉터리를 비교해 그 저장소에서 조회하지 않고 기록된 메인 체크아웃에서 조회한다(가져온 기록도 같음). `prune` 은 hook Task 의 PR 을 조회하지 않는다. 가짜 `gh` 셸 스크립트를 쓰는 CLI 검증은 Windows 에서 건너뛴다.
- `plan-status` PR 번호 리뷰 2라운드 반영(PR #47). `gh` 응답의 첫 항목이 PR 이 아니면(`[null]` 등) 조회 실패로 봐 직전 성공 값을 지킨다. `pr-cache.json` 쓰기를 잠금(`pr-cache.json.lock`) 안의 읽기-병합-쓰기로 바꿔 실패 기록이 다른 프로세스의 새 성공을, 오래된 성공이 더 새로운 성공을 덮지 않는다(잠금은 비동기 전환으로 제거). worktree 에서 `gh` 를 부르기 직전에 Git 공용 디렉터리를 기억 없이 다시 비교한다. 목록은 PR 을 가장 오래전에 확인한 기록부터 조회해 조회 상한에 걸린 기록이 계속 밀리지 않는다(조회 상한은 비동기 전환으로 제거). `prune` 은 가져온 기록을 이번 조회 성공이나 만료 전 캐시일 때만 고른다(만료된 병합 캐시로는 지우지 않음). TUI 는 갱신·키 처리마다 새 PR 조회를 1건만 시작해 키 입력 지연을 `gh` 한 건 이내로 줄인다(조회 한도는 비동기 전환으로 제거). 좁은 TUI 에서는 Task 이름을 먼저 줄이고 PR 번호를 남긴다. 저장소 비교를 `sameRepo` 로 묶고 쓰지 않는 export(`usablePullRequest`·`cachedPullRequest`·`gitCommonDir`)를 없앴다.
- `plan-status` PR 번호 리뷰 3라운드 반영(PR #47). 조회 위치(worktree·메인 체크아웃)가 없는 Task 와 `gh` 를 실행하지 않은 조회(시간 초과 뒤 1분 대기 등)는 조회 한도를 쓰지 않아, 그런 기록이 먼저 정렬돼도 다른 Task 의 PR 이 계속 밀리지 않는다(조회 한도는 비동기 전환으로 제거). `tui --once`·파이프 출력은 1건 제한 없이 CLI `list` 와 같은 예산을 쓴다. 대화형 TUI 는 1초 갱신 주기마다 1건의 조회 한도를 키 처리·다시 그리기가 함께 쓰고 키 처리용 목록은 캐시만 써서, 키 여러 개가 한 번에 들어와도 `gh` 는 한 건만 부른다. `pr-cache.json.lock` 을 확인·삭제할 수 없어도(디렉터리·끊어진 링크·권한 없음) 0.5초 대기 상한을 지키고 쓰지 않는다(비동기 전환으로 제거). 잠금 소유권과 추정 결과 메모(5초)의 캐시 만료 경계는 고치지 않고 문서 "제한 사항"에 적었다.
- Plan 진행 상태 기록 `plan-status` 추가(`scripts/plan-status.mjs`, `scripts/lib/plan-status.mjs`, `scripts/lib/plan-status-tui.mjs`, 스키마 `schemas/plan.schema.json`·`schemas/plan-status.schema.json`, 문서 `docs/references/plan-status.md`). 에이전트가 승인된 Plan 의 Step 을 JSON 으로 등록하고 시작·완료·막힘(`decision`/`dependency`/`external`/`error`)을 CLI 로 갱신한다. Plan 은 개정본(`plan.rN.json`)으로만 바뀌고 `intent` 는 개정할 수 없다. Step 추가·삭제·문구 변경은 사용자 승인 전까지 `proposed` 로 남고, 순서·의존성 변경과 분할(한 Step 을 2개 이상이 `replaces` 로 대신함)은 자동 승인하고, 1:1 대체·병합은 승인이 필요하다. 상태는 에이전트별 파일(`status/<agent>.json`)에 이벤트 이력과 함께 원자적으로 쓰고, 같은 worktree 의 변경은 잠금으로 직렬화해 병렬 에이전트가 동시에 써도 기록을 잃지 않는다. 파일은 `~/.local/share/plan-status/<저장소>/<worktree>/` 에 두고 worktree 의 `tmp/plan-status` 는 심볼릭 링크로 연결해(ux-review 와 같은 방식) worktree 를 지워도 기록이 남는다. `ult-flow.mjs wt-add` 가 링크를 만들고(실패해도 worktree 생성은 막지 않음, 출력에 `plan_status_dir`), `wr`(worktree 삭제)은 기록 위치를 안내한다. 메인 체크아웃에는 연결하지 않는다. `list`·`show` 는 진행률과 주의 필요(판단 필요·정체 10분·실패·막힘·장시간 30분, 기준은 저장소 루트 `.plan-status.json` 으로 변경)를 보여주고, 셸에서는 `wbs`(인자 없이 = TUI, `plan-status` 는 긴 이름)로 본다. TUI 는 시간축 간트 화면(기본, 완료·진행·막힘의 기록된 구간만 그림(예상 시간은 쓰지 않음), 지금 표시, 눈금 변경)과 `Story → Task → Step` 표 화면을 `t` 로 오간다(의존성 없는 ANSI TUI, 파이프에서는 한 화면 출력). 행마다 단계 진행 막대(칸 하나 = Step 하나)와 현재 단계 열이 있고, 하단에 선택한 Task 의 단계 흐름을, Step 에서 Enter 로 내용(`detail`)·완료 기준(`verify`)·막힌 사유·기록을 보여준다. Story 는 Plan 의 선택 필드 `story` 로 묶고, 상태를 바꾸지 않고 메모만 남기는 `step note` 가 있다. `core-workflow.md` 에 선택 사항으로 사용 절차를 더했다. 셸에서는 dev-tools 의 `wbs` 함수, 에이전트는 `node ~/.claude/scripts/plan-status.mjs` 로 실행한다. 정체 판정의 활동 기준은 두 가지다. Claude Code 는 `setup.sh`·`setup.ps1` 이 새 `install-settings.mjs --ensure-hook` 으로 넣는 `PostToolUse` hook(`node ~/.claude/scripts/plan-status.mjs touch`, 이미 있으면 그대로 두고 다른 hook 은 건드리지 않음)이 도구 호출마다 활동을 기록하고, 그런 hook 이 없는 에이전트는 `init --activity files` 로 worktree 의 바뀐 파일·마지막 커밋 시각을 활동으로 쓴다. 이미 진행 중인 worktree 는 `wbs import <경로...>` 로 등록하고, 진행 상태는 볼 때마다 Plan 문서·커밋·검증 스냅샷·PR 상태에서 추정한다(요청할 때만 실행, `source: imported` 표시, 직접 등록한 기록과 worktree 는 건드리지 않음). 오래된 `종료` 기록은 `prune`(`--yes` 일 때만 삭제)으로 정리한다. 저장소에 커밋된 다른 곳을 가리키는 `tmp`·`tmp/plan-status` 링크는 따라가지 않고, 출력 전에 제어 문자를 지운다. TUI 에 Story 플랜·Task 플랜 화면을 더했다. 표에서는 Story·Task 행 Enter 가 플랜 화면(→/← 펼치기·접기, Space 토글), 간트에서는 선택한 Step 기준 `p`(Task 플랜)·`s`(Story 플랜)이고, Task 플랜에서 Step 을 골라 Enter 로 Step 상세, Esc 로 이전 화면으로 돌아간다. Notion·GitHub 에는 쓰지 않는다.
- `plan-status` 리뷰 반영(PR #46). `--store` 상대 경로를 절대 경로로 바꿔 링크가 끊기지 않게 하고, 끊어진 `tmp/plan-status` 링크는 새 대상으로 바꾼다. 저장소별 디렉터리는 한 단계씩 만들며 중앙 저장소 밖을 가리키면 `link`·`import` 가 멈춘다. `tmp/` 를 무시하지 않는 저장소에서는 링크 경로만 `info/exclude` 에 넣어 `wr` 이 삭제를 거부하지 않게 했다. 개정 파일은 임시 파일에 다 쓴 뒤 하드 링크로 공개하고, `import` 의 등록은 `init` 과 같은 잠금 안에서 출처를 다시 확인한다(직접 등록한 기록을 가져온 기록으로 되돌리지 않음). 상태 기록에 잠금 안에서 늘리는 순번(`seq`)을 넣어 같은 밀리초 기록도 순서대로 병합하고, 시작 전에 막힌 Step 은 재개할 때 시작 시각을 채운다. Step id 를 프로토타입 없는 객체의 키로 다뤄 `__proto__`·`constructor` 도 저장된다. 담당 상태 파일명은 담당 이름을 일대일 인코딩하고(`review/api`·`review_api`, 한글 이름이 한 파일로 합쳐지지 않음) 다른 담당 파일에는 쓰지 않는다. Plan 검증에 `steps[].agent`·`task`·`task.title`·`task.issue_url` 자료형을 더하고 숫자 `depends_on` 이 예외 대신 검증 오류가 된다. TUI 는 그리기·키 처리 오류에서도 raw 모드·커서·대체 화면을 복구한다. `core-workflow.md` 에 `tmp/plan-status` 가 없는 worktree 는 `link` 먼저, 메인 체크아웃에서는 기록을 건너뛴다는 안내를 더했다.
- `plan-status` 리뷰 2라운드 반영(PR #46). `link`·`import` 가 `meta.json` 에 브랜치를 남긴다(같은 경로에 다른 브랜치로 만든 worktree 의 처리는 3라운드에서 오류로 멈추게 바꿨다). 브랜치가 없는 기존 기록은 그대로 쓴다. `import` 는 `tmp/` 아래 워크플로 산출물(Plan 문서 등)을 구현 변경으로 세지 않는다(`tmp/` 를 무시하지 않는 저장소에서 Plan 문서만 있어도 구현 중으로 보던 문제). 분할 판정은 제거된 Step 하나만 대신하는 새 Step 만 세어 중복 참조·병합 항목이 삭제 사유를 가리지 않는다. 다루지 않는 경우는 문서 "제한 사항"에 적었다.
- `plan-status` 리뷰 3라운드 반영(PR #46). `wbs import` 는 등록 정보(`meta.json`)만 쓰고, `list`·`show`·TUI 가 가져온 기록을 읽을 때마다 Plan 문서·커밋·검증 스냅샷·PR 상태로 Step 상태를 추정한다(`lib/plan-status-import.mjs` 의 `deriveImported`). 등록 뒤 커밋·검증·PR 변화가 다시 가져오지 않아도 보인다. PR 조회(`gh`)는 기록 디렉터리의 `pr-cache.json` 에 1분 캐시하고, `gh` 가 없거나 실패하면 PR 없음으로 본다. worktree 가 사라지면 메인 체크아웃에서 PR 만 조회해 병합됐으면 `종료`, 아니면 `중단` 으로 보인다. 그래서 2라운드의 가져온 기록 교체와 다른 브랜치 기록 보관(`<이름>.archived-<시각>`)을 없앴다. 같은 경로에 다른 브랜치의 기록이 있거나, 같은 저장소의 같은 이름 worktree 가 아직 있는 다른 경로의 기록이면 `link`·`import`·`init` 이 기록을 옮기지 않고 오류로 멈추며 기록 경로와 해결 방법을 알린다. `init` 은 가져온 등록을 만나면 `source` 표시만 지우고 정상 기록으로 시작한다. 가져오기의 변경 집계는 추적 파일 변경을 경로와 관계없이 세고 `tmp/` 아래 미추적 파일만 뺀다. handoff 의 문자열이 아닌 Story·Issue 값은 무시한다.
- `plan-status` 리뷰 4·5라운드 반영(PR #46). 가져온 기록은 기록된 브랜치와 지금 브랜치가 정확히 같을 때만(다른 브랜치·detached HEAD 는 아님) 그 worktree 를 읽고, 아니면 기록된 브랜치의 PR 만 본다. 마지막 활동 시각을 관찰한 파일 수정·마지막 커밋·PR 생성·병합 시각으로 정해 오래전에 등록하고 최근 병합한 기록을 `prune` 이 바로 지우지 않는다. `gh` PR 조회는 5초에 끊는다. 변경 집계는 추적 파일 변경(`git diff --quiet HEAD`, 수정 시각만 바뀐 파일은 세지 않음)과 `tmp/` 를 뺀 미추적 파일을 따로 봐서 산출물이 많아도 추적 파일 변경을 놓치지 않는다. 문자열이 아닌 `base_branch` 를 무시하고, `mergedAt` 이 비면 PR 생성 시각을 리뷰 종료로 본다. 예전 형식(Plan·상태를 저장하던) 가져온 기록은 worktree 를 읽을 수 없고 PR 이 병합되지 않았으면 저장된 Plan·상태를 보여 준다(병합됐으면 `종료`). `init` 이 가져온 등록을 바꿀 때 `pr-cache.json` 도 지운다. `ult-flow wt-add` 는 plan-status 연결 실패 사유를 표준 오류와 `plan_status_error` 로 알린다.
- `plan-status` 리뷰 6라운드 반영(PR #46). PR 조회에 실패하면(gh 없음·실패·5초 초과) 마지막으로 확인한 결과를 쓰고, 시간 초과는 SIGKILL 로 끊은 뒤 1분 동안 gh 를 부르지 않는다. PR 을 한 번도 확인하지 못한 가져온 기록은 `prune` 이 고르지 않는다. 관찰한 마지막 활동 시각을 `seen.json` 에 남겨 worktree 를 지운 뒤에도 쓴다. 스테이징된 변경도 센다. 저장된 상태를 보여 주는 예전 형식 기록의 단계는 PR 이 없으면 `저장된 상태(worktree 없음)` 로 표시한다. 링크 없이 가져온 worktree 에서 `show` 는 중앙 저장소의 그 worktree 기록을 읽는다. `prune` 이 PR 조회 함수를 받는다(테스트용). `test-ult-notion` 은 plan-status 저장소를 테스트 임시 디렉터리로 둔다.
- Graft CLI 고정 버전을 `0.18.0` 에서 `0.30.1` 로 올렸다(`scripts/graft.mjs`, `setup.ps1`, README). 설치기는 설치본이 고정 버전과 다르면 그 버전으로 바꾸자고 제안해서, 이미 0.30.1 을 쓰는 PC 에서는 0.18.0 으로 내려가는 다운그레이드를 제안하고 있었다. 0.30.1 에서도 `graft build <repo>` 가 같은 `graft/` 위치에 비-LLM 그래프를 만드는 것을 확인했다.
- Notion Story 페이지의 handoff 가 줄마다 quote 블록으로 펼쳐지던 문제를 고쳤다. v1.5.0 에서 코멘트를 페이지 본문으로 옮기면서 handoff markdown 과 JSON 의 줄마다 quote 블록이 생겨, 빈 줄은 "비어 있는 인용"으로, `#`·표는 글자 그대로 보였다. `story-create` 는 이제 handoff 본문(markdown 표 + JSON)을 code 블록 하나에 그대로 붙인다(`lib/notion.mjs appendHandoff`). 쓰지 않게 된 `appendNoteChunks` 와 `ult-flow.mjs handoff-comment` 는 지웠다. 짧은 메모를 남기는 `appendCommentNote` 는 빈 줄을 버리고, markdown 을 해석하지 않고, 블록마다 따로 보내던 요청을 한 번의 append 로 묶는다. 이미 줄마다 붙은 handoff 블록은 Notion 에서 직접 지워야 한다.
- `/ult-story-run` 실행 방식 개선. Task 실행 prompt(`ult-flow.mjs story-eval`)에 추천 모델(handoff Task `model`, 없으면 `sonnet`), 추론 강도(handoff Task `effort`, 없으면 지정하지 않음), Story 공통 맥락(handoff `story.context` 를 `<story-context>` 참고 자료 블록으로, Task worktree 의 `tmp/story-handoff.md` 경로)을 넣고, Task 실행자는 Task PR 생성까지만 한다. review-cycle 은 메인 에이전트가 PR마다 새 sonnet 서브에이전트로 실행한다. 실행 요약에 Model·Effort 열과 `all_done`(Task 가 모두 Done 이면 Story status 를 `완료`로 바꾸라는 안내)을 더했다. Ready Task 를 시작하기 전에 서브에이전트 병렬과 herdr thread 중 실행 방식을 묻는다. 새 `ult-flow.mjs story-herdr` 가 Ready Task 마다 herdr 에서 Task worktree 를 열고 claude 를 Task 모델·effort 로 시작한 뒤 prompt 를 보낸다. Task worktree 는 원본 저장소(main checkout)를 `--cwd` 로 열고(herdr 는 linked worktree 기준으로 열지 못한다), prompt 파일은 실행 요약의 `prompts/` 폴더 안에 있어야 한다(herdr CLI 0.9.x, `ULT_HERDR_BIN` 으로 교체 가능). Task prompt 파일명과 herdr agent 이름에 저장소 이름과 정확한 owner/repo·Issue 번호의 해시를 넣어 저장소가 다른 같은 Issue 번호가 겹치지 않게 하고(이름 정규화가 같아도), prompt 파일은 심볼릭 링크를 풀어 `prompts/` 폴더 안인지 확인한다. prompt 전송이 실패하면 시작한 pane 을 닫아 같은 Task 를 다시 시작할 수 있게 한다. herdr 서버에 연결할 수 없으면 오류로 끝내고 다른 방식으로 자동 전환하지 않는다.
- 전역 CLAUDE.md 템플릿(`templates/global-claude.md`)을 7.1KB에서 3.0KB로 줄였다. 매 세션 들어가는 곳에는 항상 필요한 규칙(기본 원칙, 응답·절대경로·아티팩트, 라우터 요약, 서브에이전트 모델 한 줄 기준, Plan 의도 섹션)만 남겼다. 단계별 지시는 `ultivis-flow` 참조 문서로 옮겨 필요할 때만 읽게 했다. Plan 질문의 최소 확인 항목, UI 목업 전·후 비교, `tmp/current-plan.md` 저장, Plan 승인 뒤 분류·응답 형식, Task 생성 제한은 `references/core-workflow.md` 로, 서브에이전트 모델 표는 새 `references/subagent-models.md` 로 옮겼다(Story Task 는 `/ult-story-run` 실행 요약의 Model·Effort 를 따르고, Codex 는 실행 환경 모델 설정을 따른다는 두 줄을 더함). 라우터 매핑은 이미 `references/overlay-routing.md` 와 같아서 템플릿에서 뺐다. 설치본에 직접 추가해 쓰던 응답 길이·파일 경로·아티팩트 규칙은 템플릿에 넣었다. `--update` 의 3-way 병합은 템플릿에서 빠진 절을 설치본에서도 빼고, 템플릿에 없는 개인 절은 남긴다.
- `install-claude-md.mjs`: 충돌을 정리해도 다음 `--update` 가 이전 템플릿을 base 로 다시 병합해 같은 자리에서 계속 충돌하던 문제를 고쳤다. 설치기는 정리 여부를 추측하지 않고, 사람이 `./setup.sh --update --resolved`(Windows `-Update -Resolved`)로 정리했다고 알릴 때만 충돌 때 기록한 새 템플릿(`claude-md-pending.json`)을 base 로 써서 현재 구역을 받아들인다. 충돌 표시가 남아 있으면 그대로 두고, 기록이 없거나 깨졌으면(버전·sha256 불일치, 빈 base) 평소처럼 병합한다. 충돌 기록이 열려 있는 동안에는 구역이 새 템플릿과 같거나 비어 있어도 `--resolved` 없이 받아들이지 않고, `--resolved` 로 비운 구역을 알리면 새 템플릿으로 다시 채우지 않는다. 줄 내용으로 정리 여부를 추측하던 앞선 시도는 리뷰에서 빈틈(중복 줄·삭제 충돌·복수 충돌)이 계속 나와 걷어냈다.

## v1.5.0 (2026-11-18)

- Notion Story/Task 기록을 코멘트 API 에서 페이지 본문(quote 블록)으로 전환. `lib/notion.mjs` 에 `appendCommentNote`(페이지 본문 끝에 quote 블록 append)와 `appendNoteChunks`(줄 경계 기준 1800자 분할)를 추가하고, `ult-notion.mjs` 의 story-create·task-create·task-note·task-status·story-run --publish·story-comment 에서 `addComment`(POST /comments) 호출을 `appendCommentNote` 으로 바꾼다. Notion 통합에 코멘트 쓰기 권한(403)이 없어도 페이지 작성 권한으로만 동작한다. `ult-flow.mjs handoff-comment` 는 `parts` 배열 대신 `body` 를 반환하고, `story-create` 는 `appendNoteChunks` 로 발행한다. 줄 경계 분할이라 JSON 마커가 chunk 경계에서 깨지지 않는다.

## v1.4.1 (2026-11-03)

- 머지 전 이해 확인 질문을 개념 수준으로 정한다. 질문이 SQL 문 예시·리뷰에서 고친 엣지 케이스처럼 코드를 다시 읽어야 답할 수 있는 세부로 흐르던 것을, 브리프만 읽은 사람이 답할 수 있는 의도·불변식·실패와 되돌리기·검사 한계·일하는 방식의 변화로 묻게 했다. 세부는 브리프의 "리뷰 중에 바뀐 것"·"검사가 놓칠 수 있는 것"에 적는다(`docs/references/merge-readiness.md`). 질문이 브리프 밖을 묻지 않게 브리프에 불변식을 지키는 곳, 실패하면 보이는 것, 일하는 방식의 변화를 더했다. 질문 수 기준은 그대로다.

## v1.4.0 (2026-10-30)

- Kiro 검증 위임(선택, 한시). `scripts/kiro-validate.mjs` 가 `/commit-and-verify` 의 검증 5개를 Kiro(`claude-opus-5.5`, 실패 시 `claude-opus-4.8`)로 판정하고 검증 계약의 리뷰 응답 입력 형식으로 쓴다. 기준은 설치본 agent 정의 그대로이고 게이트·스키마는 바꾸지 않았다. Kiro agent(`templates/kiro/claude-validator.json`)는 파일 읽기만 하며, 테스트는 실행기가 돌린다. 켜기는 `./setup-kiro.sh --validation-on`(스위치 `~/.claude/kiro-validation.json`), 끄기는 `--validation-off`. 기본 설치·`--update` 는 새로 켜지 않고, 설치본에 실행기가 없으면 `--validation-on` 도 켜지 않는다. diff·테스트 로그의 개인키·흔한 토큰은 가려서 넘기고, agent 설정은 읽기 도구별로 경계·금지 경로를 따로 확인한다. 테스트가 실패하거나 시간을 넘기면 Kiro 판정과 상관없이 FAIL 이고, 테스트 명령이 없으면 test 검증은 Claude 가 맡는다. 스위치가 없거나 꺼졌거나 kiro-cli·로그인이 없거나 저장소에 `.kiro/`·추적되는 심볼릭 링크가 있거나 비밀 파일로 보이는 경로가 바뀌었거나 Kiro 가 실패하면 원래 Claude subagent 로 검증한다. `merge-brief.mjs` 의 민감 스크립트에 `kiro-validate` 를 더했다.
- Kiro 설치 대상 추가. `setup-kiro.sh` 가 정본 스킬(`codex/skills/`)을 Kiro user-level 스킬 경로 `~/.kiro/skills/` 로 복사한다(`rm -rf` + `cp -R`, `setup.sh`/`setup-codex.sh` 의 스킬 루프와 같은 방식이라 멱등). Claude/Codex 와 달리 Kiro 대상은 스킬만 배포하고 commands/agents/hooks 는 포함하지 않는다. 대상 경로는 `KIRO_HOME` 으로 바꿀 수 있다. README 에 Kiro 설치·업데이트·설치되는 파일·사용 방법 섹션을, CLAUDE.md 프로젝트 구조·테스트에 `setup-kiro.sh` 를 추가했다.
- `review-findings.mjs record`: `--reason` 이 `--repo` 처럼 옵션 이름으로 시작하는 자유 서술을 받도록, 다음 인자가 있으면 항상 값으로 삼는다. 모든 옵션이 `--key=value` 형식도 받는다. 다른 옵션은 그대로 `--` 로 시작하는 다음 인자를 값으로 보지 않는다.

## v1.3.0 (2026-10-28)

- 머지 전 이해 확인 추가. agent 에게 위임한 변경을 사람이 이해하지 못한 채 머지하는 부채를 줄이려고, 머지 요청 시 최종 HEAD 기준 변경 브리프와 변경 범위에 따른 이해 확인 질문(0~5개)을 거치고 PR 코멘트로 기록한다(`docs/references/merge-readiness.md`). 질문 수는 새 `scripts/merge-brief.mjs tier` 가 바뀐 파일 경로(이름을 바꾼 파일은 이전 경로도)·줄 수로 정한다. 같은 PR 에서 원본이 바뀐 생성본은 분류·파일 수에서만 빼고 바뀐 줄로는 센다. GitHub 파일 목록이 잘리면 멈춘다. 도구가 실패하면 질문 4개로 본다. 머지 판단에는 이번 세션에서 직접 한 확인만 쓴다(PR 의 기존 기록으로 건너뛰지 않음). 브리프는 로컬 checkout 이 아니라 리뷰 완료를 확인한 head 와 같은 PR head SHA 의 diff(대상 브랜치 ref 를 갱신해 merge-base 계산)로 쓰고, 기록 직전에 head 를 다시 확인한다. checkout 의 `origin` 이 대상 저장소가 아니면(fork) 멈춘다. merge-brief CLI 는 모르는 옵션·위치 인수·중복 옵션·--pr 와 --input 동시 지정을 거부한다. PR 본문 필수 항목에 바뀐 불변식·결정, 검사가 놓칠 수 있는 것을 더했다. 전역 CLAUDE.md 템플릿에 머지 원칙 한 줄 추가.

## v1.2.1 (2026-10-28)

- README 에 기계 리뷰 진행 표시(`ai-review` commit status)와 리뷰가 도는 이벤트(열기·push·ready·다시 열기)를 적었다. 리뷰 브리지 패치 0019 와 n8n PR Review 워크플로 변경(브리지 직접 호출로 Notion Member DB 에 없는 작성자도 리뷰, `ready_for_review`·`reopened` 이벤트, 재시도, 파싱 실패 시 빈 보고서를 게시하지 않음)이 운영에 반영됐다(A0-3).
- `review-findings.mjs`: 봇 코멘트 본문에 인용·코드로 들어간 블록 하나만 있으면 그 블록을 보고서로 읽던 문제를 고친다. 줄 맨 앞에서 시작하고 뒤에 공백·`</details>` 만 있으며 닫히지 않은 코드 펜스 안이 아닌 블록만 읽는다(#23).
- `hooks/install-hooks.sh`: 설정 저장소 자신(worktree 포함)에 hook 을 설치하면 브랜치의 실행기가 아니라 설치본 `~/.claude` 의 실행기·스키마를 복사한다. 설치본이 없으면 설치를 멈춘다(#26).
- 문서: `legacy` 상태(가장 최근 보고서가 블록 없는 예전 형식), 자동 수정 조건의 `uncertain` 출처, 고치지 않는 지적의 '상관없음'(#23).

## v1.2.0 (2026-10-28)

- 호환성: 검증 상태(`validation-status.json`)에 필수 필드 `review_policy`(읽은 커밋·출처·해시·잘림)가 생겨 이전 버전에서 만든 검증 결과는 `ready`·pre-push 에서 다시 검증해야 한다. `validation-gate.mjs record` 는 `--policy` 가 필수이고, 정책 단계는 `origin/HEAD` 가 필요하다(없으면 `git remote set-head origin --auto`). 업데이트 뒤 `./setup.sh --update`(Codex 는 `./setup-codex.sh --update`)로 설치본을 갱신해야 새 검증 agent 정의·실행기가 적용된다.
- 기계 리뷰 지표 집계 `scripts/review-metrics.mjs` 추가. PR 코멘트의 `ocr-review:v1` 블록과 `tmp/review-findings-<PR>.json` 처리 기록을 읽어, 원인(id·별칭) 기준 지적 수, 사람 판정 비율과 오탐률, 리뷰 봇 오탐 비율, PR 별 라운드·상한 도달, 2라운드부터 새 지적 중 이미 리뷰한 코드에서 나온 비율을 낸다. 코드 리뷰 개선 계획의 '기록할 지표' 와 Phase 4 판단 근거용.
- `review-findings.mjs` 의 완료 판정이 대상 브랜치의 필수 status check 를 확인한다(#23). checks 가 하나도 없으면 완료로 보던 탓에 push 직후 CI 가 아직 등록되지 않은 순간에도 완료가 될 수 있었다. 이제 rulesets 의 `required_status_checks` 와 브랜치 보호의 필수 check 를 조회해, 그 check 가 현재 HEAD 에 있고 성공해야 완료다(`checks.required`·`missing_required`). 조회에 실패하거나 응답이 깨졌거나 규칙이 한 페이지(100개)를 채우면(브랜치 보호 404 는 '없음') `checks.required_unknown` 이 참이고 완료가 아니다. 라이브러리로 `assess()` 를 부를 때 필수 check 를 넘기지 않아도 모르는 것으로 본다. 필수 check 가 없는 저장소(CI 없음)는 이전과 같다.
- 리뷰 신뢰 경계 2차(#26). 로컬 검증의 리뷰 정책을 대상 브랜치 대신 원격 기본 브랜치(`origin/HEAD`) tip 의 `REVIEW.md` 에서 읽는다(대상 브랜치는 PR 을 여는 사람이 고르므로, 리뷰 브리지 패치 0017 과 같은 기준). `origin/HEAD` 가 없으면 정책 단계가 실패하고 `git remote set-head origin --auto` 를 안내한다. `origin/HEAD` 는 마지막 fetch 시점의 로컬 ref 이고, origin 이 fork 면 fork 의 정책을 쓴다(계약에 한계로 적음). 설정 저장소를 검증할 때도 Claude `commit-and-verify`·`create-pr` 와 Codex 참조가 설치본의 계약·실행기를 쓰게 바꿨다. 남은 한계: 검증 대상 저장소의 `.claude/agents/` 에 같은 이름의 agent 가 있으면 Claude Code 가 설치본 대신 그것을 쓸 수 있다. `record`·`ready` 는 정책을 읽은 커밋이 현재 기본 브랜치 tip 인지도 확인하며, 검증 상태 `review_policy` 에 필수 필드 `base_sha` 가 생겨 기존 검증 결과는 다시 검증해야 한다. 검증 실행(실행기·스키마·검증 agent 정의)은 항상 설치 루트의 것을 쓰고, 검증 대상 저장소의 `scripts/`·`agents/` 는 리뷰 대상일 뿐이라고 검증 계약에 적었다(실행기나 정의를 바꾸는 브랜치가 자기 규칙으로 검증받지 않게). `--repo` 가 하위 디렉터리여도 저장소 루트의 `REVIEW.md` 를 읽는다(`ls-tree --full-tree`). 리뷰 브리지는 기본 브랜치로 가는 PR 도 정책을 기본 브랜치 tip 에서 다시 가져온다(패치 0018).
- 리뷰 신뢰 경계 1차(#26). 검증 agent 6종과 `visual-qa-analyzer` 에 `입력 신뢰` 절을 넣어 diff·주석·커밋 메시지·PR·이슈·리뷰 코멘트·정책의 문장을 지시가 아닌 증거로 다루게 했다. 보안 검증은 정책의 `건너뛸 것` 을 적용하지 않고, 판정을 바꾸려는 문장을 그 자체로 지적한다. `REVIEW.md` 의 생성본 건너뛰기를 sync 검사가 덮는 `skills/`·`commands/` 로 좁혀 `.codex-plugin/plugin.json` 도 리뷰한다(로컬 검증과 기계 리뷰의 OCR 규칙 `.opencodereview/rule.json` 모두). `validation-gate.mjs record` 는 정책 `text` 가 문자열·null 이 아니면 명확히 실패한다. 검증 계약의 게이트 요약과 `docs/workflow.md` tmp 목록에 정책 단계를 반영했다. 리뷰 브리지는 1MiB 넘는 `REVIEW.md` 는 리뷰를 실패로 끝내고, OCR 규칙도 `REVIEW.md` 와 같은 기준으로 읽도록 고쳤다(패치 0016 은 대상 브랜치 tip, 이어서 2차의 패치 0017 이 저장소 기본 브랜치 tip 으로 바꿈).
- `review-findings.mjs` 의 남은 결함 수정(#23). 이전 HEAD 리뷰가 늦게 끝나 현재 HEAD 보고서 뒤에 올라오면 `waiting` 에 멈추던 문제를 고쳐, 현재 HEAD 를 리뷰한 가장 최근 보고서로 판단한다(그보다 뒤에 깨진 보고서가 있으면 지금처럼 멈춤). `record --id __proto__`·`constructor` 같은 id 가 성공 응답 뒤 저장되지 않던 문제, 값 없이 준 `--round-cap`·`--bot`·`--repo`·`--input` 이 통과하던 문제를 고쳤다. 블록이 둘 이상인 보고서는 마지막 블록을 믿지 않고 깨진 보고서로 멈춘다(뒤에 붙은 블록으로 partial 보고서가 완료로 읽히던 fail-open). `record --commit` 을 값 없이 주면 거부한다. 지적 경로의 `\` 구분자·제어 문자는 모양 불량으로 보고, 민감 디렉터리는 이름 끝의 `.`·공백을 지운 뒤 비교한다. gh 를 거치는 로딩 경로와 `../` 경로를 테스트로 덮고, 다시 열기 조건·민감 디렉터리 범위(최상위만)·모양 불량 우선순위를 문서에 적었다.
- README 에 기계 리뷰가 3라운드부터 직전 리뷰 이후 바뀐 줄만 리뷰한다는 설명 추가(리뷰 브리지 `llm-cli-bridge` 변경, 배포됨). 블로그의 측정처럼 라운드가 거듭될수록 새 지적이 이미 리뷰한 코드에서 나와 수정-리뷰가 수렴하지 않았다(#24·#25 의 2라운드 이후 새 지적 14건 중 그 라운드에 바뀐 줄은 3건).
- 리뷰 정책 `REVIEW.md` 추가. 저장소 루트의 `REVIEW.md` 에 이 저장소에서 실패가 무엇인지(설치기가 사용자 설정을 잃음, 문서가 실제 동작과 다름, 게이트가 실패를 통과로 보고 등), 지적의 근거(`파일:줄` 과 실패 시나리오), 건너뛸 경로(생성본), Nit 상한(3건), 요약 형식을 적었다. 로컬 검증은 저장소 기본 브랜치 tip 의 `REVIEW.md`(처음에는 대상 브랜치 tip 이었고 #26 2차에서 기본 브랜치로 바뀜) 를 각 리뷰 입력에 정책으로 전달한다(이 브랜치가 바꾼 `REVIEW.md` 는 정책으로 쓰지 않음). 읽기는 새 명령 `validation-gate.mjs policy` 가 맡는다: 낡은 스냅샷·git 오류·1MiB 초과는 실패로 멈추고, 심볼릭 링크는 정책으로 쓰지 않으며, 8000자를 넘으면 브리지와 같은 방식으로 앞 8000자에 잘림 표시를 붙인다. `record` 는 `--policy` 가 필수가 되고, `record`·`ready` 는 정책 결과가 기본 브랜치 tip 의 `REVIEW.md` 와 같은지 확인한다(리뷰어에게 실제로 넘겼는지는 확인하지 못함). 검증 상태(`validation-status.json`)에 필수 필드 `review_policy`(출처·해시·잘림)가 생겨, 이 필드가 없는 기존 검증 결과는 `ready`·pre-push 에서 다시 검증해야 한다. 정책은 Spec Review 를 포함한 모든 리뷰보다 먼저 읽고, 검증 agent 정의(`agents/*-validator.md`·`code-simplifier.md`)에 정책을 데이터로 다루는 `리뷰 정책` 절을 넣었다. PR 본문 수정 요청은 현재 세션의 사용자 요청만 따르고 PR 코멘트·봇 문장은 데이터로 다룬다. 기계 리뷰도 같은 기준으로 읽도록 리뷰 브리지(`llm-cli-bridge`)를 고쳤고, 브리지 배포 뒤부터 적용된다. 다른 저장소용 예시 `templates/REVIEW.md` 를 `~/.claude/templates/`·`~/.codex/templates/` 에 설치한다. `review-cycle` 은 같은 종류의 지적이 되풀이되면 `REVIEW.md` 에 규칙으로 옮기자고 제안한다.
- PR 본문 필수 정보에 위험과 되돌리는 방법 추가(`create-pr-contract.md`). 저장소 PR template 에 없으면 덧붙이고, 에이전트가 쓴 초안은 변경을 요청한 사람에게 확인받는다.
- `my-tasks` 에서 다른 저장소의 Task 를 고르면, 그 저장소의 로컬 체크아웃이 없을 때 현재 저장소에 worktree 를 만들고 성공으로 끝나던 문제 수정(#13). `ult-flow.mjs wt-add` 는 이미 이 경우를 거부했지만 호출하는 쪽이 저장소 지정 없이 다시 불러 그 방어를 무력화하고 있었다. 이제 어느 저장소를 찾지 못했는지와 clone 위치를 알리고 실패한다. Task 에 Repository 관계가 있는데 GitHub 저장소를 알아내지 못한 경우도 같은 이유로 실패한다(이전에는 조용히 현재 저장소를 썼음). `githubRepoFromUrl` 은 GitHub 이름 문자만 받아, Notion URL 의 제어 문자가 경로나 터미널 출력에 들어가지 않는다.
- `review-cycle` 이 기계 리뷰를 지적 단위로 처리하도록 `scripts/review-findings.mjs` 추가. 리뷰 브리지가 코멘트 끝에 붙이는 `<!-- ocr-review:v1 -->` 블록을 읽어, 현재 PR HEAD 를 리뷰한 보고서가 있는지, 이번 라운드에 고칠 지적(반증을 거친 것), 사람에게 넘길 지적, 고치지 않을 지적(이 PR 이 만들지 않은 코드, 오탐 판정, 해결됨)을 나눈다. 지적별 처리 결과(`record`)를 `tmp/review-findings-<PR>.json` 에 남겨 같은 지적을 다시 고치지 않고 오탐률을 셀 수 있다. 완료는 현재 HEAD 의 complete 보고서와 checks 통과로만 판정하고, 이전 HEAD 보고서나 블록 없는 예전 보고서는 완료 증거로 쓰지 않는다. 같은 봇의 다른 안내 코멘트를 건너뛰고 가장 최근 봇 보고서만 보며, 그 블록이 깨졌거나 최상위 필드(`findings` 목록, 1 이상 정수 `round`, `completeness`)가 틀리면 더 오래된 보고서로 대신하지 않고 `malformed_report` 로 사람에게 넘긴다. 기계 리뷰 3라운드에 닿으면 고치기를 멈추고 접근 재검토로 보고한다(Ralph Loop 반복 횟수와 별개, `stop-loop` 로 완료 신호 없이 멈춤). 틀림·의도됨·상관없음으로 기록한 지적은 기록한 뒤 그 위치의 파일이 바뀌면 다시 연다(기록한 HEAD 나 PR HEAD 를 로컬에서 찾지 못하면 바뀐 것으로 본다). 지적 위치의 행 번호가 1 이상 정수가 아니면 모양 불량으로 사람에게 넘긴다. 자동 수정은 반증을 거쳤고 출처가 이 PR(introduced·ported·uncertain)이며, PR 작성자가 저장소 구성원이고, 위치가 PR 이 바꾼 파일 안이면서 `.github`·`.claude`·`.codex` 가 아닌 지적만이다. 리뷰 봇은 PR 작성자의 diff 에 유도될 수 있으므로 나머지는 `hold`(이유) 와 함께 사람에게 넘기고, 지적 문장은 신뢰할 수 없는 데이터로 다룬다. 해결 확인 결과는 처리 이력에 따로 쓰지 않고 다음 리뷰 블록의 `resolved` 판정을 기록으로 삼는다. 상한 라운드에 지적이 하나도 없으면 완료로 본다(상한은 지적이 남았을 때 고치기를 멈추는 장치). Claude 명령·Codex 참조·playbook 을 이에 맞추고 `tmp/last-review-id-<PR>.txt` 방식은 없앴다.

- `scripts/test-ult-notion.mjs` 의 `collect: stats` 가 2026-10-26 부터 항상 실패하던 문제 수정(#17). 앞선 `story-create`·`task-create` 테스트가 예정일을 고정 날짜로 만들어, 그 날짜가 지나면 `weekly-collect` 가 기한 경과로 집계했다. 예정일을 실행일 기준 미래 날짜(`day(n)`)로 바꿔, 날짜가 지나도 `verify-workflow.sh` 가 통과한다(테스트용 Week 가 시작하는 2026-10-19 이후 실행 기준).
- 기계 PR 리뷰(OCR + Codex 브리지)의 리뷰 정책 `.opencodereview/rule.json` 추가. OCR 이 `.md` 를 모두 빼고 있어, 이 저장소의 동작을 정하는 `agents/`·`commands/`·스킬·템플릿·참조 문서의 Markdown 이 기계 리뷰를 받지 못했다. 브리지 기본 정책을 복사해 이 저장소 경로를 더하고, 생성본 `codex/plugins/dev-workflow/` 는 제외한다(일치는 `sync-workflow.mjs --check` 가 확인). 이 파일을 고친 PR 은 merge 된 다음 PR 부터 적용된다.

## v1.1.0 (2026-10-22)

- Notion 연동 스크립트를 bash 에서 Node.js(20 이상, 의존성 없음)로 교체해 Windows 에서도 bash·jq·curl 없이 동작하게 함. 새 `scripts/ult-notion.mjs`(Notion REST API 직접 호출)·`scripts/lib/notion.mjs`(클라이언트 공용 모듈)·`scripts/ult-flow.mjs`(gh/git/worktree/handoff/story 판정)·`scripts/graft.mjs`를 추가하고, `notion-api.sh`·`ult-my-tasks.sh`·`ult-task-note.sh`·`ult-task-status.sh`·`ult-task-link-issue.sh`·`ult-sync-task.sh`·`issue.sh`·`ult-weekly-collect.sh`·`ult-weekly-publish.sh`·`ult-story-create-exec.sh`·`ult-task-create.sh`·`ult-story-run.sh`·`ult-cache-refresh.sh` 13개를 제거. 각 스크립트는 `ult-notion.mjs` 의 서브커맨드(`my-tasks`·`task-note`·`task-status`·`task-link-issue`·`sync-task`·`issue`·`weekly-collect`·`weekly-publish`·`story-create`·`task-create`·`story-run`·`cache-refresh`)로 대응한다. 토큰 위치(`NOTION_TOKEN` 환경변수, `dev-tools/.env`, `~/.claude.json` 의 `notion-api` MCP 등록값)는 그대로.
- 위 변경에 맞춰 커맨드 11개(`issue`, `ult-my-tasks`, `ult-task-note`, `ult-task-status`, `ult-task-link-issue`, `ult-sync-task`, `ult-weekly-report`, `ult-story-create`, `ult-task-create`, `ult-story-run`, `ult-start-task`)가 `node ~/.claude/scripts/ult-notion.mjs ...` 를 호출하도록 바꾸고, `task-publishing-model.md`·`weekly-report-format.md`·`ultivis-flow` 의 `ult-notion.md`·`ux-review` 의 `capture-origin.mjs` 를 같이 갱신(`capture-origin.mjs` 는 bash·jq 대신 `ult-notion.mjs find-task-by-issue-url`/`find-story-by-issue-url` 을 호출). `codex/plugins/dev-workflow` 배포본은 `sync-workflow.mjs --write` 로 재생성.
- 설치기: `setup.sh`·`setup-codex.sh`·`setup.ps1` 이 `scripts/lib/*.mjs` 도 `~/.claude/scripts/lib/`(Codex 는 `~/.codex/scripts/lib/`)에 복사하고, 제거된 bash 스크립트 13개를 구버전 정리 목록에 추가(Codex 설치기에도 같은 정리 추가). 설치 중 Notion cache 준비는 `ult-notion.mjs cache-refresh --quiet` 로 바뀌었고, 토큰이 없으면 이전처럼 `SKIP` 으로 끝나 설치를 막지 않는다. `setup.ps1` 은 bash 대신 node 로 warm-up 하며, `Get-ChildItem -Include` 가 와일드카드 없는 경로에서 파일을 못 찾을 수 있어 경로를 `scripts\*` 로 바꿈. `scripts/verify-workflow.sh` 는 제거된 스크립트 검사를 지우고 Node 스크립트 존재·구문 검사와 `test-ult-notion.mjs` 를 추가.
- 동작 차이(의도된 변경): Task 조회는 Issue URL 정확 일치로만 한다(이슈 번호만으로 찾지 않음. 저장소마다 번호가 겹침). `my-tasks --week` 를 실제로 구현(이번 Week relation 에 속한 본인 Task, 완료 포함)했고 `--all` 은 모든 상태를 나열. 브랜치명의 topic 이 `Other` 이면 `chore` 로 만든다. `story-create` spec 은 `tag`·`priority`·`project_id` 가 필수이고 같은 spec 안의 선행 관계를 `parent_task_indexes`(tasks 배열 위치, 0부터)로 쓸 수 있다. `my-tasks` 는 stdin 이 터미널이 아니면 목록만 출력하고 `--select <번호>` 로 선택을 이어간다(커맨드가 AskUserQuestion 으로 번호를 받음).
- 같은 PR 에서 나머지 bash 도 Node 로 옮겨 hook·worktree·Graft·review-cycle 이 bash·jq·python3 없이 동작하게 함. `hooks/copy-plan-on-accept.sh` → `hooks/copy-plan-on-accept.mjs`, `plugins/security-guidance/hooks/security_reminder_hook.py` → `security-reminder.mjs`(`hooks.json` 의 command 도 `node "${CLAUDE_PLUGIN_ROOT}/hooks/security-reminder.mjs"` 로), `scripts/graft-refresh.sh`·`ensure-graft-cli.sh` → `graft.mjs refresh`/`ensure`, `scripts/ult-wt-add.sh` → `ult-flow.mjs wt-add`, `scripts/review-cycle-ralph-loop.sh` → `.mjs`. 호환 래퍼였던 `check-validation-status.sh`(`validation-gate.mjs check` 을 exec 할 뿐)와 더 이상 쓰는 곳이 없는 `workflow-env.sh` 는 삭제(`dev-commands.sh` 는 자체로 경로를 계산하고, 쓰던 `ult-wt-add.sh` 도 사라짐). Git hook(`pre-commit`·`pre-push`·`post-merge`)은 Git 이 `sh` 로 실행하므로 파일은 유지하고 `post-merge` 만 `node .../workflow/scripts/graft.mjs refresh` 를 부르는 얇은 `sh` 래퍼로 바꿈. `/review-cycle` 이 쓰는 ralph-loop 플러그인의 `setup-ralph-loop.sh` 는 그 플러그인의 bash 스크립트라 Windows 에서는 여전히 Git for Windows 가 필요.
- 기존 설치 마이그레이션(`scripts/test-install-settings.mjs` 로 검사): 새 `scripts/install-settings.mjs` 가 `setup.sh`·`setup.ps1` 의 settings.json 단계를 맡아(jq 제거) 파일이 없으면 만들고, `hooks` 가 없으면 Plan accept hook 만 추가하며, 이미 `hooks` 가 있으면 `copy-plan-on-accept.sh` 를 가리키던 command 만 `node ~/.claude/hooks/copy-plan-on-accept.mjs` 로 바꾼다(다른 사용자 hook 은 그대로, JSON 이 깨져 있으면 건드리지 않고 경고). 예전에는 `hooks` 가 이미 있으면 건너뛰어 옛 `.sh` 경로가 남았다. `setup.ps1` 에는 hook·settings 단계가 없었는데 같은 단계를 추가했다. 설치기는 제거된 bash 스크립트·옛 hook·옛 `security_reminder_hook.py` 를 구버전 정리 목록으로 지우고, `hooks/install-hooks.sh` 는 `graft.mjs` 를 복사하고 예전 `graft-refresh.sh` 를 지운다(저장소별 git hook 은 설치기를 다시 실행해야 새 방식이 되며, 안 해도 예전 hook 은 그대로 동작). Graft CLI 확인은 `node scripts/graft.mjs ensure`(Node 가 없으면 안내만 하고 계속).
- 동작 차이(worktree): `ult-flow.mjs wt-add` 의 기본 base 는 `origin/dev` 가 있으면 `dev`, 없으면 origin 의 기본 브랜치다(예전 `ult-wt-add.sh` 는 origin 의 기본 브랜치만 봄). `wa <branch>` 도 이를 따르며 `--base` 로 지정할 수 있다. `dev-tools/dev-commands.sh` 의 `wa` 는 `_wt_add` 로 JSON 의 `worktree` 를 node 로 뽑아 쓴다(`-r`/`--base` 유지, `--quiet` 는 무시).
- `scripts/test-ult-notion.mjs` 추가: 로컬 mock Notion 서버와 가짜 `gh`, 임시 HOME·git 저장소로 `ult-notion.mjs`·`ult-flow.mjs wt-add`·`dev-commands.sh` 의 `_wt_add` 139개 항목을 검사한다(네트워크·토큰 불필요, 저장소를 임시 HOME 의 `~/.claude` 로 설치한 뒤 그 설치본을 실행). 실제 Notion API 와 Windows 에서는 아직 실행해 보지 않았다.
- Matt Pocock 스킬 일부를 원본 `49dd158`(2026-10-09) 기준으로 다시 맞춤. `grilling`은 한 번에 한 질문 대신 design tree frontier를 라운드마다 최대 3개씩 번호·추천안과 함께 묻는다(`request-to-plan.md`도 같이 변경). 용어집 파일은 `GLOSSARY.md`가 기본이고 기존 `CONTEXT.md`만 있는 저장소는 그 파일을 그대로 쓴다(`domain-modeling`의 `CONTEXT-FORMAT.md` → `GLOSSARY-FORMAT.md`). `grill-with-docs`(grilling + domain-modeling)를 추가하고 `grill-me`와 함께 사용자 전용으로 둔다. `improve-codebase-architecture`는 원본 본문 기준으로 갱신하고 사용자 전용으로 바꿔, 라우터와 `diagnosing-bugs`는 호출을 제안만 한다. `tdd`는 테스트 환경이 있는 저장소의 버그 수정·로직·공개 인터페이스 변경에서 자동 선택되고, seam마다 잡는 것·놓치는 것을 적으며 인터페이스 모양이 불확실하면 `codebase-design`을 참조한다. `wayfinder`는 Plan 분해 단계에서 Task 목록을 아직 쓸 수 없는 다세션 작업에 지도 작성을 추천하고(`ult-start-task`·라우터·전역 CLAUDE.md 분류 표), 티켓 유형을 본문 `## Type`에서 읽으며 실제 id로 교차 참조한다. `writing-great-skills`의 frontmatter 규칙에 명시 호출 전용 스킬의 `disable-model-invocation: true`를 허용하는 내용을 추가.
- `setup.sh --update`/`setup.ps1 -Update`가 `~/.claude/CLAUDE.md` 설정 구역을 템플릿으로 통째로 덮어써 구역 안에 직접 넣은 개인 설정이 지워지던 문제 수정. 설치한 템플릿을 `~/.claude/.claude-code-setup/claude-md-base.md`에 남기고, 업데이트 때 현재 구역·이전 템플릿·새 템플릿을 `git merge-file`로 3-way 병합한다(`scripts/install-claude-md.mjs`). 양쪽이 같은 자리에 추가만 한 경우는 둘 다 남기고, 같은 줄을 서로 다르게 고친 충돌은 파일을 그대로 두고 충돌본을 남긴다. base가 없는 기존 설치는 저장소 git 이력에서 가장 가까운 템플릿을 base로 쓴다(얕은 clone이면 건너뜀). 교체 전 파일은 `backups/`에 백업. CRLF 설치본은 줄바꿈을 유지한 채 병합하고, 비어 있는 구역은 새 템플릿으로 채운다.
- Plan 질문의 최소 확인 항목에 비기능 제약(보안·성능·접근성/반응형·DB 마이그레이션/롤백)을 추가. 작업에 해당할 때만 확인하고, 기존 구현을 먼저 조사한 뒤 정책·목표치만 질문해 `결정사항`에 남긴다. Claude는 `templates/global-claude.md`, Codex는 `ultivis-flow` `core-workflow.md`에 반영.
- OpenCode 사내 배포 스크립트(`setup-opencode.sh`) 추가. README에 설치 안내 포함.
- 짧은 요청을 프로젝트·Graft 조사, 핵심 grilling, 범위·성공 사례 합의, 결과 중심 Task 분해로 연결하는 공통 Plan 방법론 추가. 시작·Story/Task 발행·스킬 라우팅에 연결하고 블루프린트 근거, 변경 경계와 결과 증거를 계획에 보존하도록 정리.

- `ultivis-flow`에 Claude Code·Codex 공통 Graft 코드맵 수명주기를 추가. 설치·업데이트 시 Node.js 20 이상과 `@nanonets/graft@0.18.0`을 확인해 대화형 설치를 제안하고, 누락·실패 시 권고 후 계속한다. `ult-wt-add.sh`는 worktree 생성·재사용 직후 로컬 그래프를 만들며 관리형 `post-merge` hook은 merge/pull 뒤 현재 worktree 그래프를 갱신한다. `graft/`는 worktree별 비공유 캐시로 유지하고 `DO_NOT_TRACK=1`, 비-LLM 기본 빌드만 사용한다. tree-sitter 네이티브 호환 문제가 생길 때만 LTS Node 24를 대안으로 권고한다.
- `ux-review` 뷰어가 `tailscale serve`/`funnel` 로 외부 포트에 물린 주소를 먼저 알리도록 함. 배너는 localhost·`.local`·LAN·tailscale IP 를 순서 없이 늘어놓기만 해서, 읽는 사람이 다른 기기에서 여는 링크를 건네야 하는데도 이 머신에서만 열리는 주소가 뽑히곤 했음. 이제 `tailscale serve status --json` 의 `Web` 핸들러 중 프록시 대상이 루프백의 뷰어 포트인 항목을 찾아 `https://<host>:<외부포트>` 를 맨 위에 `→` 로 표시하고(funnel 이면 그렇게 표기), 그런 항목이 있으면 그 주소를 전달하라는 문구를 덧붙임. `SKILL.md` 의 딥링크 템플릿도 `http://<host>:7830/...` 대신 고른 오리진 기준으로 바꿈.

## v1.0.0 (2026-09-09)

- 호환성 변경: 공통 검증에 Node.js가 필요하며 기존 v1 검증 결과는 재사용하지 않는다. 업데이트 후 검증을 다시 실행하고, 선택적 Git hook을 이미 사용하는 저장소는 hook 설치기도 다시 실행한다.
- 검증 결과 v2와 공통 `validation-gate.mjs` 추가: 검증 시작 스냅샷, 결과 집계, 근거 필수화, HEAD/base/Plan/CLI 설정 변경 및 필수 검증 생략 차단. 기존 결과는 재검증 필요.
- 커밋 전 검증을 요구하던 구형 hook을 staged diff 검사와 pre-push 검증 게이트로 분리. worktree/custom hooks 경로 지원, 기존 hook 백업 및 사용자 hook 보존. 실제 임시 Git 원격으로 회귀 테스트 추가.
- 커밋/PR 절차를 공통 계약 문서로 통합하고 세 설치기에 참조·템플릿·스키마 배포 추가. 자동 PR target도 `--base`로 명시. 원본에서 배포본을 생성하는 동기화 도구와 검사 추가.
- 전역 최신 Plan 자동 선택 제거, TDD 리팩터링 주체와 테스트 평가 기준 정리, 보안 검증의 재귀 command 의존 제거, 스킬 호출 정책 설명 및 자동 적용 범위 정정. 설치/실행 변경은 저장소에 반영하며 사용자 전역 설치본은 자동 변경하지 않음.

- 커맨드 9개(`issue`, `ult-my-tasks`, `ult-story-create`, `ult-story-run`, `ult-task-create`, `ult-task-link-issue`, `ult-task-note`, `ult-task-status`, `ult-weekly-report`)에 frontmatter 추가. `description` 이 비어 있어 저장소 규칙을 어겼고, 스킬 목록에 이름만 뜨는 탓에 라우터가 이 커맨드들을 고를 근거가 없었음. 기존 커맨드 규약대로 `allowed-tools`·`description`·`argument-hint` 를 쓰고(`name` 키는 이 저장소가 쓰지 않음), `allowed-tools` 는 각 커맨드가 실제로 부르는 스크립트로 좁힘. 발행 명령인 `ult-story-create`·`ult-task-create` 는 description 에 "사용자가 명시적으로 승인했을 때만 실행"을 넣어 라우터가 임의로 부르지 않게 함.
- `overlay-routing.md` 에 `visual-qa` 행 추가. 라우팅 표에는 `ux-review` 만 있어 라우터가 `visual-qa` 를 스스로 고를 수 없었음. 둘 다 브라우저를 열어 헷갈리므로 경계도 적음 — `visual-qa` 는 시나리오도 승인도 없이 라우트를 훑어 "이 변경이 깨뜨렸나"를 묻는 `commit-and-verify` 의 게이트이고, `ux-review` 는 승인된 시나리오가 있어야 Playwright 가 도는 의도 판정임. `visual-qa` 가 Claude 커맨드라 Codex 에는 설치되지 않는다는 점도 명시.
- 버전 정책을 커밋 단위에서 릴리스 단위로 변경. 문서는 "커밋 시 필수 작업: VERSION 증가"라고 적혀 있었지만 실제 이력은 커밋 88개에 태그 17개였고, `16f4fa1`~`3457055` 처럼 여섯 커밋이 버전 없이 이어지다 `f99e24a` 가 한꺼번에 정리한 사례가 있었음. 규칙을 곧이곧대로 따르면 커밋마다 번호가 붙어 `1c6a166`("앞 커밋의 버전을 0.10.0 에서 0.9.2 로 정정") 같은 사고가 남. 이제 커밋은 `## Unreleased` 에 쌓고 내보낼 때 한 번만 번호를 정한다. 규칙과 어긋나 있던 아래 예시 블록도 커밋용·릴리스용 두 단계로 고침.

## v0.9.3 (2026-09-09)

- `ux-review` 뷰어의 색·글꼴·컴포넌트를 HerdRabbit 의 공통 UI 킷으로 교체. 킷(`ui.css`·`tokens.css`·`base.css`·`components.css`)을 `assets/ui/` 에 복사하고 서버가 `/ui/` 로 서빙함. 기존 shadcn HSL 토큰(`hsl(var(--background))`)과 `.dark` 클래스 방식을 킷의 직접 색상값·`data-theme` 속성으로 바꾸고, 사이드바는 `ui-sidebar`, 시나리오 항목은 `ui-nav-item`+`ui-status`, 버튼은 `ghost-button`/`icon-button`/`ui-menu` 로 옮김. 브랜드색만 킷 뒤에서 핑크로 재정의(다크 `#ff9ecf`, 라이트 `#b01e5f`)해 원본 갱신 시 폴더만 교체하면 되도록 함. `.css` MIME 이 표에 없어 스타일시트로 읽히지 않던 것도 함께 고침.
- 페이지를 `PAGE` 상수에서 `assets/viewer-page.html` 로 분리하고 요청마다 읽음. 상수는 프로세스 메모리에 상주해 마크업·CSS 를 고칠 때마다 `--restart` 가 필요했음. 이제 새로고침만으로 반영되고 재기동은 서버 코드를 고칠 때만 필요함. `SKILL.md` 의 안내도 그에 맞게 정정.
- 페이지 전체가 스크롤되던 문제 수정. 킷의 `base.css` 는 body 높이를 정하지 않는데(그 처리는 HerdRabbit 앱 전용 `styles.css` 에 있어 가져오지 않음) `#main` 에 `min-height:0` 도 없어 그리드 항목이 콘텐츠 높이만큼 늘어났음. 목록과 본문이 각자 스크롤하도록 바꾸고, 본문도 제목·배지·pass·탭을 `.mainhead` 로 고정한 뒤 그 아래만 흐르게 함. 영상 탭의 `.vright` 자체 스크롤을 없애 이중 스크롤도 정리.
- 반응형을 HerdRabbit 과 같은 off-canvas 드로어로 교체(≤760px). 위아래 분할은 목록에 두 항목밖에 안 보였음. 목록을 화면 밖에 두고 떠 있는 토끼 버튼으로 열며, scrim·ESC·항목 선택으로 닫음. 모바일에서 머리가 12줄을 먹던 것은 배지·pass·탭을 각각 한 줄로 눕혀 가로 스크롤로 바꾸고 선택 항목을 가운데로 굴려 해결. `#app` 이 `display:block` 이 되면서 `#main` 의 그리드 열이 `auto` 로 잡혀 본문이 가로로 잘리던 버그도 같이 잡음.
- 사이드바를 최신순으로 정렬하고 날짜를 `오늘`·`어제`·`4일 전` 상대 표기로 바꿈. 저장소 순서가 디렉토리 읽는 순서라 어느 것이 최근인지 알 수 없었음. 마커는 P0·ready 상태 대신 그 저장소에서 가장 나중에 손댄 시나리오 하나만 알리고, 심각도는 옆의 pill 이 맡음. 기준을 전역 최대 날짜로 두면 어제 A 저장소에서 작업했다는 이유로 B~G 저장소는 자기 최신 항목에도 마커가 없어(7개 중 1개만 켜졌음) 저장소를 훑는 용도로 쓸 수 없었으므로 저장소마다 따로 잡음. 날짜 폴더 이름은 같은 날 안에서 순서를 못 가리고 사흘 전 시나리오에 오늘 pass 를 얹은 경우도 놓치므로, 인덱스에 `activeAt`(시나리오 직속 항목의 mtime 중 최댓값 — pass 디렉토리 mtime 은 그 안 마지막 파일이 쓰인 시각)을 넣고 정렬·강조·첫 진입을 모두 그 값으로 옮김. 목록 표기도 `오늘 06:10`·`어제 14:39` 처럼 시각을 드러내고 정확한 시각은 툴팁에 둠. `/api/index` 응답은 36건 기준 20ms 로 유지됨.
- 삭제·정리를 본문 머리에서 사이드바의 작업 메뉴(`ui-menu`)로 옮김. 위험한 조작이 제목 옆에 늘 펼쳐져 있었고 모바일에서는 두 줄을 차지했음.
- PWA 지원 추가: `manifest.webmanifest`(standalone), 서비스 워커, 아이콘 192/512/180. 산출물(WebM 수십 MB)과 `/api/` 는 캐시하지 않고 껍데기만 네트워크 우선으로 다룸 — 오래된 목록을 보여주는 쪽이 더 나쁨. 캐시 정리는 `ux-review-` 접두사 안에서만 하는데, 같은 오리진을 다른 앱과 나눠 쓸 때 남의 캐시를 지우기 때문. `.js` 가 MIME 표에서 `text/plain`(산출물을 소스로 보여주려는 의도)이라 `/sw.js` 만 `text/javascript` 로 따로 내보냄.
- 아이콘을 토끼 마크에 `UX` 를 넣은 형태로 통일. 글자를 `<text>` 로 두면 폰트 렌더링에 기대 서브픽셀 안티앨리어싱으로 파랑·주황 색 번짐이 생기므로 도형(path)으로 그림. PNG 는 4배로 렌더한 뒤 Lanczos 로 줄여 가장자리를 매끄럽게 함.
- 삭제·정리를 항목마다 붙였음. 처음엔 사이드바 머리에 메뉴 하나로 몰았는데, 그러면 목록의 다른 시나리오를 지우려고 먼저 선택해야 했음. HerdRabbit 의 `.session-row` 와 같은 `minmax(0,1fr) 26px` 그리드로 항목 옆에 두고, pass 정리·pass 삭제는 대상이 로드된 시나리오여야 계산되므로 본문 pass 줄 끝에 둠. 메뉴 아이콘은 `…` 글리프가 baseline 근처에 그려져 세로 가운데가 맞지 않아 도형으로 그림.
- PC 에서 목록 접기 추가. 토끼 마크로 토글하고 접힘은 `localStorage` 에 남김. HerdRabbit 의 레일(64px 남기고 아이콘만) 방식은 항목마다 아이콘이 있어야 성립하는데 이 뷰어의 상태 마커는 최신 항목에만 있어 레일이 비므로, 완전히 접고 떠 있는 버튼으로 여는 방식을 택함. 접기·펼치기 버튼은 같은 26×34 마크로 통일하고 hover 에 실루엣을 채우되(HerdRabbit 과 동일) 눈은 배경색으로 파냄.
- 테마 버튼이 현재 테마를 보여주던 것을 '누르면 될 테마'로 바꿈. HerdRabbit 은 `data-next-theme` 로 그렇게 하는데 반대로 만들어 두었음. 아이콘도 그쪽 `theme-icon` 도형으로 맞추고 `aria-label` 을 동작 문구로 바꿈.
- `manifest.id` 를 `/` 에서 `/?app=ux-review` 로 바꿈. HerdRabbit 과 같은 노드에서 Tailscale Serve 로 서비스할 때 두 앱의 `id` 가 모두 `/` 라, 포트가 갈리기 전이나 WebAPK 갱신 과정에서 같은 앱으로 묶일 여지가 있었음.
- 목록에서 시나리오를 연달아 지우면 화면이 갱신되지 않던 것 수정. `del()` 이 `SC.path` 를 무조건 읽는데, 앞서 열어 둔 시나리오를 지우면 `SC` 가 비워지므로 두 번째 삭제부터 `Cannot read properties of null` 로 끊겨 서버에서는 지워졌는데 목록에는 남아 있었음. 합성 저장소에 헤드리스 크로뮴을 붙여 수정 전/후를 나란히 확인(전 3→2→2 + 예외, 후 3→2→1).
- 시나리오 항목의 `aria-label` 에 pass 수와 심각도를 담음. `aria-label` 은 자식 텍스트를 통째로 덮으므로 옆의 P0·P1·P2 pill 이 스크린리더에 전혀 읽히지 않았음. 이 목록에서 심각도가 핵심 정보인데 눈으로 보는 사람에게만 있었음.
- 확대 보기를 Escape 로 닫도록 함. 기존 Escape 처리는 모바일 드로어만 맡아 키보드로는 닫을 수단이 없었음. 스크린샷 `<img>` 의 빠진 `alt=""` 도 채움 — 파일명이 읽히는데 같은 내용이 `figcaption` 에 이미 있음.
- `data-del` 두 곳과 pass 정리 버튼의 `title` 이 `esc()` 를 거치지 않던 것 수정. 나머지 삽입점은 전부 이스케이프하는데 여기만 원본이라 저장소·worktree 이름에 `"` 가 들어가면 마크업이 깨졌음.
- 해시 라우팅을 세그먼트마다 따로 디코드. 통째로 풀면 `enc()` 가 `%2F` 로 넣은 이름 속 슬래시가 구분자로 되살아났음. `go()` 도 대칭이 되게 인코딩해서 돌려줌.
- 목록을 못 읽으면 `불러오는 중…` 에 멈추던 것 수정. `loadIndex()` 실패가 잡히지 않아 초기화가 통째로 중단됐음. 이제 사유를 띄우고, `renderTree()` 도 인덱스가 없으면 그리지 않음.
- 영상 분기에서 바깥 `base` 를 가리던 같은 이름의 `const` 와, `<track>` 을 붙이지 않아 효과가 없던 `crossorigin` 제거.
- `viewer.mjs` 사용법 주석 정정. 기본 HOST 가 이미 `0.0.0.0` 인데 `--host 0.0.0.0  # LAN 공개` 라고 적혀 있어 옵트인처럼 읽혔음. 기본이 LAN 공개인 이유(휴대폰 열람)와 함께 인증 없는 `DELETE /api/entry`·`/api/passes` 도 같이 열린다는 점, `--host 127.0.0.1`·`--read-only` 로 좁히는 방법을 적음. 기본값 자체는 그대로 둠.
- `assets/ui/SOURCE.md` 의 "뷰어 고유 스타일은 `viewer.mjs` 의 `PAGE` 상수 안에" 안내를 `assets/viewer-page.html` 의 `<style>` 로 갱신. 페이지를 파일로 분리하면서 어긋나 있었음.
- 세부화면 pass 줄 끝의 `…` 작업 메뉴를 없애고 그 안의 `이전 pass 정리`·`pass 삭제` 를 목록 항목 메뉴로 옮김. 작업 메뉴가 목록과 본문 두 곳에 흩어져 있었음. pass 크기·승인 여부는 목록 인덱스에 없는 값이라 메뉴를 열 때 `/api/scenario` 를 읽어 항목을 채우고, 이미 읽은 시나리오는 캐시를 씀. 개별 pass 삭제는 대상이 정해져야 성립하므로 지금 보고 있는 시나리오의 행에만 붙고 나머지 행에는 정리만 나옴. 본문과 메뉴가 같은 pass 를 보도록 `currentPassName()` 으로 모음.
- `/visual-qa` 의 수집 계층을 claude-in-chrome 에서 헤드리스 Playwright 로 교체. 확장 연결과 사이트별 권한 승인이 매번 필요하고 사용자의 창을 점유하며 샌드박스에서는 로컬 개발 서버에 닿지 못해, 커밋 직전 게이트인데도 실제로 잘 안 쓰이고 있었음. `scripts/visual-qa-collect.mjs` 를 추가해 라우트 × 뷰포트마다 이동 결과·JS 예외·콘솔·4xx/5xx·DOM 요약·전체 페이지 스크린샷을 모아 `tmp/visual-qa/collected.json` 으로 남김. Playwright 는 이 저장소의 의존성으로 들이지 않고 `ux-review` recorder 와 같은 방식으로 대상 저장소의 `node_modules` 를 찾아 쓰며, 없으면 설치 명령을 안내하고 종료 코드 2 로 끝냄.
- 수집기는 이동과 읽기만 한다. 클릭·입력·제출이 없으므로 `[QA-TEST]` 접두어 규칙 없이도 데이터가 바뀌지 않고, 인증이 필요한 라우트는 사람이 만들어 둔 Playwright `storageState` 를 `--storage-state` 로 받는다(에이전트가 로그인을 대신 수행하지 않는다는 기존 규칙을 수단까지 갖춰 옮김).
- 페이지를 닫을 때 끊기는 미디어 preload 가 `net::ERR_ABORTED` 로 잡혀 오탐이 되던 것을 `abortedRequests` 로 분리하고 결함 집계에서 뺌. 실제 뷰어로 돌려 확인함. 같은 항목이 반복되면 `count` 로 묶음.
- 스크린샷 파일명이 `[^a-zA-Z0-9]` 를 전부 `-` 로 바꾸는 슬러그라 한글 라우트가 통째로 `root` 가 되어 앞 라우트의 스크린샷을 덮던 버그 수정. 유니코드 문자·숫자를 남기고 순번을 앞에 붙여 반드시 갈라 둠.
- `visual-qa-analyzer` 에서 Chrome MCP 도구를 걷어내고 `Read`/`Grep`/`Glob` 만 남김. 브라우저를 직접 몰지 않게 되면서 "screenshot 액션만 허용" 같은 금지 규칙이 필요 없어졌고, 대신 `collected.json` 의 필드별 의미와 FAIL/WARN/PASS 판정 기준을 명시함.
- `docs/references/visual-qa-playbook.md` 를 수집기 옵션표·인증 절차·판정 기준 중심으로 다시 씀.
- 설치 스크립트 세 개(`setup.sh`·`setup-codex.sh`·`setup.ps1`)가 `scripts/*.sh` 만 복사해 `.mjs` 가 설치되지 않던 것을 고침. 저장소 전용 테스트인 `test-*.mjs` 는 제외.
- 수집기에 스타일 지문을 추가해 화면 간 통일성을 잼. 라우트마다 실제로 쓰인 `color`·`backgroundColor`·`fontFamily`·`fontSize`·`fontWeight`·`borderRadius`·`boxShadow` 의 값별 사용 횟수와 종류 수, 컨트롤(button·link·input)의 높이·패딩·라운드·글자크기 규격을 모으고, 라우트를 다 모은 뒤 같은 뷰포트끼리 비교해 `consistency.onlyOnOneRoute`(한 화면에서만 나타난 값)와 `controlSpread`(화면별 규격 갈래 수)를 냄. 뷰포트가 다르면 값이 갈리는 게 정상이라 뷰포트를 섞지 않음. twin-studio 2개 라우트로 확인했고 `collected.json` 은 12KB.
- 지문 노이즈 두 가지 제거: 값이 많으면 자주 쓰인 순으로 잘라 `distinct` 로 종류 수만 남기고, Tailwind 계열이 `box-shadow` 앞에 붙이는 완전 투명한 ring 자리표시자를 정규화해서 뺌. 자리표시자 개수만 달라도 다른 값으로 세어져 종류 수가 부풀고 리포트가 읽히지 않았음.
- `visual-qa-analyzer` 의 description 이 "디자인 품질 평가"라고 과장돼 있던 것을 "라우트별 회귀 판정, 디자인 품질 평가는 하지 않는다"로 정정. 수집값으로 판정할 수 있는 범위를 넘어선 문구였음. `onlyOnOneRoute` 는 결함이 아니라 질문거리이므로 스크린샷에서 다를 이유를 찾지 못한 것만 WARN 으로 올리도록 명시.
- `code-simplifier`(Standards Review)에 디자인 시스템 미사용 검사 추가. `Button` 이 있는데 원시 `<button>` 을 손으로 만든 자리는 렌더 결과가 같아 브라우저로는 드러나지 않으므로 소스 검사 쪽에 둠. 실제로 twin-studio 에서 DS 가 `Button` 을 내보내고 앱이 19개 파일에서 쓰는데도 5개 파일이 원시 `<button>` 을 쓰고 있었음. 다만 캔버스 오버레이처럼 DS 가 맞지 않는 자리가 있으므로 후보로 올리고 근거를 함께 적도록 하고, export 를 확인한 뒤에만 지적하도록 규정.
- `ultivis-flow` 참조본을 커맨드 정본에 맞춰 동기화. Codex 는 커맨드를 설치하지 않아(`setup-codex.sh` 에 commands 단계가 없음) 같은 절차를 `commands/*.md` 와 `codex/skills/ultivis-flow/references/*.md` 두 벌로 유지하는데, 한쪽만 고쳐 온 탓에 갈라져 있었음. 대조해 보니 참조본이 얇은 쪽이 대부분이었지만 `create-pr` 의 Story PR 금지처럼 참조본에만 있는 것도 있어, 한쪽을 정본으로 삼고 맞춘 흔적이 없었음.
- `commit-and-verify` 참조본에 빠져 있던 것 보강: Plan 선택 절차(최근 5개 조회, 하나면 확인·여럿이면 선택·없으면 진행 여부와 intent 검증 품질 저하 고지), 커밋 메시지가 없을 때의 사용자 확인과 staged 없을 때 중단, `.cli-sync.json` 이 없거나 비활성일 때의 CLI 탐지·생성 확인 흐름, 검증 서브에이전트 제한(다른 커맨드 호출 금지·파일 쓰기 금지·JSON 텍스트만 반환·메인만 `validation-status.json` 생성), intent 실패 시 나머지 validator 를 `SKIP` 으로 기록.
- `create-pr` 참조본의 사전조건에서 모호하던 "summary indicates ready" 를 커맨드의 세 조건(`overall` 이 PASS 또는 WARN, `results.intent-validator` 가 PASS, FAIL 없음)으로 교체하고, `git push` 나 PR 생성 실패 시 원인을 한 줄로 요약하고 중단하는 규칙을 추가.
- `review-cycle` 참조본에 빠져 있던 것 보강: `gh` 명령의 순차 단독 실행, AI 리뷰 필터링 기준(comments → reviews → unresolved threads 우선순위, bot 계정이나 명확한 AI 헤더·패턴만 대상, 이미 해결된 thread 제외), Ralph Loop 반복 상한 15회와 `REVIEW_CYCLE_MAX_ITERATIONS`, 마지막 처리 리뷰 ID 경로 `tmp/last-review-id-{PR}.txt`.
- `commit-and-verify` 커맨드에서 "Issue 에 연결된 Notion Task 에 검증 요약 코멘트를 남긴다" 8단계를 삭제해 절차가 7단계가 됨. 참조본에는 원래 없어 양쪽이 갈라져 있던 항목인데, 참조본에 넣는 대신 커맨드에서 빼는 쪽으로 정리함. `ult-task-note`·`ult-sync-task`·`ult-story-create` 등 코멘트가 목적인 커맨드는 그대로 둠.

## v0.9.2 (2026-09-04)

- `ux-review` 뷰어 페이지에 favicon 추가. 탭 표시가 기본 아이콘이라 여러 pass 를 띄워 두면 어느 탭이 뷰어인지 구분이 안 됐음. 뷰어는 표준 라이브러리만 쓰는 단일 페이지라 파일·라우트를 늘리지 않도록 인라인 SVG data URI 로 심었음: 파란 라운드 사각형(`#175DCF`, 뷰어의 `--link` 토큰값) 위에 흰 소문자 `ux`. 소문자는 어센더·디센더가 없어 16px 박스 높이를 꽉 채울 수 있고 로고 표기와도 맞음. 실제 16/32/64px 로 렌더해 비교한 뒤 `font-size` 를 22 로 잡음(19 는 여백 과다, 25 는 박스에 붙음). 라이트/다크 탭바 양쪽에서 보이도록 배경을 유채색으로 잡음.
- `viewer.mjs` 에 `--restart` 추가. 페이지 HTML 이 `PAGE` 상수로 프로세스 메모리에 상주해서 파일을 고쳐도 떠 있는 인스턴스는 옛 페이지를 계속 서빙하는데, `--ensure` 는 이미 떠 있으면 주소만 출력하고 끝나 재기동 수단이 없었음. 실제로 favicon 을 넣고도 반영이 안 되는 걸로 드러남.
- 끌 대상은 PID 파일(`$TMPDIR/ux-review-viewer-<포트>.pid`)로만 특정. `pgrep -f viewer.mjs` 류의 패턴 매칭은 다른 포트에서 도는 뷰어까지 죽이므로 쓰지 않음. PID 파일은 listen 성공 시 쓰고 `exit`/`SIGINT`/`SIGTERM`/`SIGHUP` 에서 자기 PID 일 때만 지움. PID 파일이 없는 예전 인스턴스가 떠 있으면 조용히 실패하지 않고 직접 종료하라는 메시지와 함께 종료 코드 1 을 냄.

## v0.9.1 (2026-09-03)

- `ux-review` 자막을 좁은 뷰포트(768px 이하)에서 가운데 알약 대신 좌우 폭을 다 쓰는 밴드로 그림. 자막 박스가 1920 기준(최대 폭 `100vw-32px`, 18px)으로만 튜닝돼 있어 `390×844` 에서는 텍스트 폭 326px 에 줄당 18자, 하단 28px 틈까지 남기며 탭바·CTA 자리를 덮었음. 밴드는 `bottom: 0` 에 붙고 `box-sizing: border-box` 로 앱 CSS 와 무관하게 가로 스크롤이 생기지 않음. 데스크톱 알약은 그대로.
- 자막이 두 줄을 넘으면 글꼴을 줄이는 대신 어절 경계에서 여러 큐로 나눠 순차 재생. recorder 가 그 페이지에 숨은 프로브를 띄워 실제 렌더 높이로 재므로 폰트·언어와 무관하게 정확하고, 스텝의 자막 시간(`dwell ?? readingTime`)을 글자 수 비율로 나눠 쓰므로 녹화 길이는 변하지 않음. 가이드는 첫 큐 → 1.8초 리드 → 액션 → 나머지 큐가 결과 유지 중 이어지고, 리뷰는 큐마다 `dwell ?? 1200` 을 온전히 줌. 큐 최소 노출 `minCaptionSegmentMs: 900`.
- 아티팩트 계약 변경: SRT 큐와 스텝의 1:1 을 1:N 으로 완화. 관찰의 `captionSegments` 로 매핑하고 큐를 공백 하나로 이어 붙인 결과가 승인 자막과 다르면 거부. 챕터는 스텝당 하나로 첫 큐 시각에 걺. `normalizeCaption`/`captionSegmentsMatch` 를 `scenario-contract.mjs` 에 두어 recorder 와 validator 가 같은 규칙을 씀. `captionSegments` 가 없는 기존 번들은 예전 규칙으로 통과시켜 `approve-review-decision` 재검증이 깨지지 않음.
- `scripts/test-ux-review-skill.mjs` 에 분할 경로 케이스 추가: 자막을 반으로 쪼갠 가이드 번들은 통과, 큐를 승인되지 않은 문장으로 바꾼 번들은 거부.

## v0.9.0 (2026-09-03)

- `ux-review` 산출물을 중앙 저장소 `~/.local/share/ux-review/<부모 저장소>/<worktree>/<날짜>/<NN.시나리오>/`로 옮기고 저장소 쪽 `tmp/ux-review`는 심볼릭 링크로 남김. 산출물 5곳 중 3곳이 worktree 였고 `tmp/`가 gitignore 대상이라 `git worktree remove` 한 번에 증거 237MB 가 사라질 수 있었음. 경로 문자열과 `pathBase: "repository-root"`가 그대로 유효해 기존 매니페스트와 해시 검증은 손대지 않음. `UX_REVIEW_STORE`로 위치 재정의 가능.
- `scripts/store-link.mjs` 추가: `allocate-output.mjs`가 시나리오를 할당할 때 링크가 없으면 만들어 새 worktree 도 처음부터 중앙에 저장. `scripts/migrate-store.mjs` 추가: 기존 산출물 이관(`--dry-run` 기본, `--apply` 로 실행), 같은 파일시스템이면 `rename`, 아니면 복사 후 삭제로 폴백.
- `scripts/capture-origin.mjs` 추가: 시나리오 할당 시 `origin.json`(저장소·worktree·브랜치·리비전·GitHub Issue·Notion Task 링크)과 `plan-snapshot.md` 를 남김. Plan 은 `ult-story-create-exec.sh`가 Notion Story blocks 에만 넣고 GitHub Issue 본문에는 올리지 않으므로 로컬 파일을 복사함. GitHub·Notion 조회는 best-effort 라 실패하면 해당 필드만 비우고 저장은 성공.
- `scripts/viewer.mjs` 추가: 표준 라이브러리만 쓰는 HTTP 뷰어. `python3 -m http.server`가 Range 요청을 무시하고 전체를 재전송해 영상 seek 이 불가능하므로 206 을 직접 구현. 해시 라우팅(`#/<저장소>/<worktree>/<날짜>/<시나리오>/<pass>/<탭>/<여정>`), 여정별 영상과 시나리오 단계 병렬 표시, SRT 타임코드로 단계 클릭 시 해당 시점 이동, Plan·리뷰 결과·시나리오 렌더, 스크린샷 갤러리, 다운로드, pass·시나리오 삭제, 이전 pass 일괄 정리, 다크/라이트 전환. `--ensure` 는 떠 있으면 재사용하고 없을 때만 기동하며 접근 가능한 주소(localhost, `.local`, LAN, Tailscale)를 출력.
- 색·간격·형태 규격을 `@ultivis-iot/react` 의 light/dark 토큰과 button/badge 규격에서 가져오고 아이콘은 lucide 를 따름. 라이브러리를 의존성으로 들이지 않고 값만 이식. 심각도(P0/P1/P2)와 링크 색은 `--chart-*` 에서 분리했는데, light 의 chart-5 가 연주황이고 dark 는 핑크여서 같은 토큰이 테마마다 다른 의미가 되어 대비가 무너졌기 때문.
- 데스크톱 시나리오 기본 뷰포트를 `1920 × 1080` 으로 통일. 기존 기본값 `1440×1000`(1.44:1)과 변형 `1600×1000`(1.60:1)은 실제 화면 비율과 맞지 않고 시나리오마다 달라 같은 화면을 비교하기 어려웠음. 뷰포트가 곧 녹화 크기라 WebM 이 1.44배가 됨. 모바일은 기기 실제 비율(`390×844`)을 유지. 승인된 시나리오는 뷰포트가 `scenarioHash` 에 묶여 있어 바꾸지 않음.
- 시나리오 작성의 기본 입력을 `plan-snapshot.md` 로 지정. 전역 Plan 형식이 의도 섹션을 요구하므로 그 의도를 `job.outcome` 과 `successCriteria` 로 옮기면, 리뷰가 화면 반응이 아니라 승인된 의도의 충족 여부를 답하게 됨. Plan 이 없거나 다른 작업을 다루면 기존대로 요청과 제품에서 추론. 승인 화면에서 각 성공 기준의 출처를 밝히도록 하고 스키마는 바꾸지 않음.
- `SKILL.md` 와 `references/scenario-workflow.md` 의 `~/.codex/skills/...` 하드코딩 15곳을 `$UX` 로 정리해 설치 위치와 무관하게 동작하도록 하고, 결과 보고를 파일 절대경로 대신 뷰어 딥링크로 변경.
- 뷰어 자신을 대상으로 `ux-review` 를 수행해 P2 4건을 찾아 수정(준비도 ready, 하드 게이트 6/6): 세로 영상에서 좌측 컬럼이 비고 단계 목록이 눌리던 문제, pass·여정 버튼의 접근성 이름이 `review-017.1MB` 처럼 붙어 읽히던 문제, 정리된 리뷰 링크 진입 시 콘솔에 404 가 남던 문제, 녹화가 끝나지 않아 크기가 0인 WebM 을 재생하려다 416 이 나던 문제.

## v0.8.1 (2026-09-03)

- `ux-review` 가이드 녹화에 interaction helper 도입: action 콜백이 `(expectedStep, ui)`를 받고 `ui.fill`/`click`/`selectOption`/`check`/`uncheck`가 대상 스크롤, 앰버 펄스 하이라이트, 한 글자씩 타이핑, 감속 클릭, 결과 홀드, 스크린샷 전 하이라이트 제거를 담당. 보이는 조작은 헬퍼를 쓰고 직접 Locator 조작은 녹화 대상 밖 setup에만 허용.
- 가이드 페이싱 기본값과 계약 명문화: 타깃 인지 900ms, 클릭 220ms, 타이핑 90ms/자, 캡션 1.8초 선행. `interactionPacing`으로 연장만 허용하고, 증거 스크린샷은 캡션뿐 아니라 타깃 하이라이트도 없어야 하며 실행 메타데이터에 pacing과 헬퍼 호출 수를 기록.
- `ult-story-run.sh`에 남아 있던 Story 브랜치 모델 잔재 제거: handoff에서 더 이상 생성되지 않는 `story.github_issue_url`/`pr_url`/`branch`/`worktree` 조회를 걷어내고, 산출물 경로를 현재 worktree 기준 `tmp/story-run/<Notion Story id>/`로 고정. 기존에는 `run_key`가 항상 `story`로 고정돼 Story가 여러 개일 때 summary/prompts를 서로 덮어썼음.
- Story 브랜치·Story GitHub Issue 모델을 v0.6.4에서 제거한 이유(Story 브랜치는 단일 repository 안에만 존재할 수 있어 cross-repo Story에서 Task PR의 target이 성립하지 않음)를 `docs/workflow.md`, `docs/references/task-publishing-model.md`, `ult-notion.md`의 Cross-Repo 절에 명시.
- 문서-스크립트 드리프트 정리: `/ult-task-create`에 `--project`, `/ult-task-link-issue`에 `--auto`/`--yes`, `/ult-weekly-report`에 발행용 `--template` 옵션을 문서화하고, `ult-notion.md`의 Global scripts 목록에 `ult-story-run.sh`/`ult-wt-add.sh`/`ult-cache-refresh.sh` 추가.
- `verify-workflow.sh`가 `ult-weekly-collect.sh`, `ult-weekly-publish.sh`도 문법 검사하도록 확장.

## v0.8.0 (2026-08-28)

- `ux-review` 스킬 추가: 사용자 업무 시나리오 승인 → Playwright WebM·스크린샷·SRT 증거 수집 → ISO 9241/WCAG 2.2/ARIA APG/Nielsen 기준의 LLM UI/UX 평가 → 개선 반복 → 사용자 승인 교육 영상 제작 흐름을 제공.
- 시나리오 승인과 가이드 제작 승인을 SHA-256 기반의 별도 계약으로 분리하고, 반복 리뷰 증거와 최종 문서용 스크린샷을 같은 시나리오 단계에 연결.
- Codex 직접 설치, Codex `ult` 플러그인, Claude Code 스킬 설치 경로에 동일한 `ux-review` 번들을 배포하고 `ultivis-flow` 자연어 라우터에 UX 리뷰 신호를 추가.

## v0.7.2 (2026-07-19)

- `setup.sh`/`setup.ps1`에 구버전 파일 정리 단계 추가: 과거 이 저장소가 설치했다가 isaac → ult rename으로 사라진 commands 6개, scripts 7개를 설치/업데이트 시 `~/.claude`에서 제거. 명시적 목록 기반이라 사용자가 직접 만든 로컬 전용 파일은 건드리지 않음.

## v0.7.1 (2026-07-19)

- 설치본(`~/.claude`)에서만 수정되어 있던 `wayfinder` 티켓 모델 변경을 repo로 백포트: decision ticket을 해소 즉시 닫는 대신, 티켓 하나가 조사 → 확정 스펙 → 구현 전 과정을 담고 확정된 작업은 같은 티켓의 issue-keyed branch로 구현에 핸드오프 ("One ticket, plan through build"). `codex/skills/`와 `codex/plugins/dev-workflow/skills/` 두 사본 모두 갱신.
- `/ult-start-task`에 기존 Task/Issue가 지목된 경우의 분기 백포트: 새 Task/Issue/Story를 만들지 않고 해당 이슈 기준 브랜치(`ult-wt-add.sh`)에서 바로 구현하며, 이슈 코멘트의 확정 스펙을 Plan으로 사용.

## v0.7.0 (2026-07-16)

- `ultivis-flow`를 상시 기반으로 유지하면서 자연어 질의를 13개 독립 오버레이 스킬로 자동 라우팅하는 기본 라우터 추가.
- 경로가 명확하면 자동 선택하고, 결과를 바꾸는 복수 경로에서는 추천안을 먼저 둔 2~3개 선택지로 사용자 결정을 받도록 정리.
- Matt Pocock의 `tdd`, `diagnosing-bugs`, `research`, `domain-modeling`, `codebase-design`, `improve-codebase-architecture`, `wayfinder`, `resolving-merge-conflicts`와 productivity 스킬을 고정 커밋 기준으로 도입.
- `wayfinder`를 Notion Story → Notion Task + GitHub Issue 구조와 `Parent Task` dependency에 맞게 조정.
- `code-review`의 Spec Review/Standards Review를 `commit-and-verify`의 intent-validator/code-simplifier에 흡수.
- Claude/Codex 설치 스크립트와 Codex plugin이 전체 스킬 세트를 설치하도록 확장.

## v0.6.7 (2026-07-13)

- Codex skill에만 있던 Weekly Review 규칙(직전 Week 기본 대상, `마케팅` 템플릿 3섹션, 제목 규칙, 명시적 발행 요청 시에만 publish)을 `/ult-weekly-report` 명령과 Codex plugin 명령, `weekly-report-format.md`에 백포트.
- `ult-weekly-collect.sh`에서 Story/Project 캐시 파일이 없을 때 `jq` glob 확장 실패로 매핑이 깨지던 문제 수정.
- Codex 설치/문서를 현재 plugin/skill 구조에 맞춰 정리하고, 기본 사용법을 `/ult:...` slash command 대신 `ultivis-flow` skill과 자연어 요청 중심으로 수정.
- Codex plugin 설치 위치를 `~/.codex/plugins/ult`로 정리하고 marketplace entry가 해당 plugin을 가리키도록 수정.

## v0.6.6 (2026-05-04)

- `/review-cycle` 기본 실행이 Ralph Loop를 자동으로 시작하고, 내부 반복 라운드는 `/review-cycle ... --once`로 수행하도록 명령 프롬프트와 문서를 수정.
- Ralph Loop 완료 감지에 맞춰 review-cycle 완료 신호를 `<promise>REVIEW COMPLETE</promise>` 형식으로 정리.

## v0.6.5 (2026-04-30)
- `/review-cycle`을 한 라운드 처리 명령으로 정리하고, 자동 반복은 Ralph Loop가 `REVIEW COMPLETE` 완료 신호를 기준으로 담당하도록 문서와 설치본 프롬프트를 통일.
- Story/Task 선택 시 완료/미완료/취소된 과거 Story를 재사용하지 않도록 필터와 검증을 강화하고, 오래된 branch base나 과거 worktree 기반 Story 추론을 제거.
- PR 생성 target을 `origin/dev` 또는 repository default branch로 고정하고, local handoff/branch config/과거 PR에서 작업 브랜치를 target으로 추론하지 않도록 명시.
- `ult-my-tasks.sh`와 `ult-wt-add.sh`가 이슈 번호 포함 브랜치나 기존 worktree 경로를 잘못 재사용하지 않도록 방어 로직 추가.

## v0.6.4 (2026-04-29)
- Story는 Notion 조율 단위로 유지하고 GitHub Issue/PR은 Task 단위에만 만들도록 Story 생성, Task 추가, Story runner, PR/review 문서를 정리.
- workflow 스크립트와 Notion cache를 전역 설치 경로(`~/.codex`/`~/.claude`) 기준으로 해석하도록 강화해 작업 repo-local `scripts/` 탐색을 피하도록 수정.
- 브랜치/worktree 생성 전에 항상 `git fetch origin --prune`로 원격 refs를 최신화하고, 새 브랜치를 최신 원격 base 기준으로 만들도록 `ult-wt-add.sh`와 workflow 문서를 강화.
- Notion Story/Task 생성 시 template block 복사 대신 Notion template API를 사용하고, markdown body를 `설명` block 뒤에 삽입하도록 수정.
- Task 실행 중 사용자 승인 없이 후속 Task/Issue/branch/worktree를 생성하지 않고 carryover로 기록하도록 Story runner prompt와 workflow 문서를 강화.
- Story 기반 agent/worktree flow, cross-repo Story, `Parent Task` dependency 규칙을 workflow 문서와 Codex skill/plugin reference에 반영.
- Plan 작성/발행 전에 blocking question을 먼저 묻고, 사용자가 스스로 판단할 수 있도록 decision tradeoff를 제시하는 규칙을 추가.
- Story 생성 시 GitHub Story Issue와 Story branch/worktree를 만들지 않고, Task별 Issue/branch/worktree와 Task worktree handoff만 생성하도록 수정.
- `ult-story-run.sh` / `/ult-story-run`을 추가해 Story의 Ready/Blocked Task를 분석하고 subagent 실행 프롬프트를 생성하도록 지원.
- Story 생성 시 Task worktree별 `tmp/story-handoff.json`을 함께 만들고, `ult-story-run.sh`이 로컬 handoff를 먼저 사용한 뒤 Notion은 fallback으로 조회하도록 개선.
- `ult-task-create.sh`가 기존 Story를 GitHub Task Issue URL, current branch, local handoff에서 더 안정적으로 찾고 최신 원격 base를 기본 base로 사용하도록 개선.
- `ult-cache-refresh.sh`를 추가하고 `setup.sh`, `setup-codex.sh`, `setup.ps1` 설치 시 사용자별 `~/.claude/notion-cache` / `~/.codex/notion-cache`를 자동 준비하도록 개선.
- `verify-workflow.sh`가 Claude Code 설치본과 Codex 설치본을 구분해 검증하도록 수정.
- branch ancestry를 `gh-merge-base`, Notion Story comment, Task worktree handoff에 기록하고 review-cycle은 Task PR 기준으로 수행하도록 문서화.
- Notion Story/Task 생성 시 template 적용 실패를 감지하고, markdown body를 heading/list/todo Notion block으로 변환하도록 개선.
- `ult-task-create.sh`가 `--parent-task` 옵션으로 선행 Task relation을 설정할 수 있도록 확장.
- Codex skill display name/path renamed from `dev-workflow` to `ultivis-flow`.
- `setup-codex.sh --update` now removes the legacy `~/.codex/skills/dev-workflow` directory before installing `~/.codex/skills/ultivis-flow`.
- `ult-task-create.sh` now supports `--project` as an explicit recovery path when a Notion Repository has no Project relation.
- Ultivis task branch creation now prefers `origin/dev` when available instead of blindly following the remote default branch.

## v0.6.2 (2026-04-20)
- Codex command discovery 실험 정리:
  - `setup-codex.sh`가 Codex용 로컬 plugin marketplace와 workflow plugin 설치를 함께 처리하도록 확장
  - Codex용 workflow plugin 번들을 `codex/plugins/dev-workflow`에 추가
  - README에 Codex command/plugin 제약과 현재 설치 구조를 반영

## v0.6.1 (2026-04-20)
- Codex rules 안전성 정리:
  - `codex/rules/dev-workflow.rules`를 유효한 최소 Starlark 파일로 정리해 startup parse error 방지
  - Codex 워크플로우의 실제 책임이 `dev-workflow` skill에 있음을 README와 설치 안내에 명시
  - `setup-codex.sh` 출력 문구를 skill 중심 흐름에 맞게 조정

## v0.6.0 (2026-04-20)
- Codex 지원 추가:
  - `setup-codex.sh` 신설 — `~/.codex/rules`, `~/.codex/skills`, `~/.codex/dev-tools` 설치
  - `codex/rules/dev-workflow.rules` 추가 — 개발 플로우를 Codex 규칙으로 적용
  - `codex/skills/dev-workflow` 추가 — commit/validate/PR/review/Ultivis 흐름을 Codex skill로 제공
- Ultivis 명령 프리픽스 및 문서 정리:
  - `isaac-*` 명령/스크립트를 `ult-*`로 정리
  - Plan 승인 후 흐름을 `AI 제안 + 사용자 확인 + 실행` 방식으로 재구성
  - README와 workflow 문서의 진입점/온보딩 문구 정리
- 워크플로우 명령 슬림화 및 검증 보강:
  - `commit-and-verify`, `create-pr`, `review-cycle`, `visual-qa`, `ult-story-create` 문서 토큰 최적화
  - validation contract/reference 및 `verify-workflow.sh` 기반 검증 추가

## v0.5.0 (2026-04-17)
- **Notion MCP 연동** — setup.sh/ps1에 Internal Integration Token 등록 단계 추가 (user scope)
- **Isaac 스킬 6개 추가**:
  - `/isaac-my-tasks` — 본인 Task 조회 + worktree 자동 생성
  - `/isaac-story-create` — Plan → Story + Task N + Issue N + worktree N 일괄
  - `/isaac-task-create` — 기존 Story에 Task 추가
  - `/isaac-task-note` — Task에 메모 코멘트
  - `/isaac-task-status` — 비정형 상태 변경 (취소/재개)
  - `/isaac-weekly-report` — 주간 작업 정리 + 발행
- **공통 헬퍼**:
  - `scripts/notion-api.sh` — 토큰/캐시(members/projects/repos/schemas/templates)/lookup
  - `scripts/isaac-wt-add.sh` — repo abbr 기반 worktree 생성
- **기존 스킬 확장**:
  - `/issue` — Notion Task/Story/Project 컨텍스트 추가
  - `/commit-and-verify` — 검증 결과를 Task 코멘트로 자동 동기화
- **dev-tools 리팩터**:
  - `MAIN_PROJECT` 제거, `WORKTREE_ROOT`로 통합 (다중 프로젝트 지원)
  - repo 이니셜 축약 기반 폴더명 (`pm` / `ub` / `url` / `ccs` 등)
  - `dw` 2-tier hook 조회 (`.isaac/dw.sh` → `~/.claude/dev-tools/hooks/<repo>.sh` → 레거시)
  - `isaac-init` 명령어 신설 (status/setup/check/dw-hook)
- **Plan 승인 hook**: worktree 감지 + Plan 성격별 스킬 분류 추천

## v0.4.0 (2026-04-02)
- Docker 멀티유저 격리 지원 — 사용자명 해시 기반 포트 자동 할당 및 COMPOSE_PROJECT_NAME 자동 설정
- dev-commands.sh에서 하드코딩된 포트 제거, 사용자별 자동 계산으로 대체
- dw 명령어에 사용자별 --env-file 지원 추가
- setup.sh .env 생성 시 Docker 멀티유저 격리 안내 포함

## v0.3.0 (2026-02-06)
- visual-qa 커맨드 추가 — Chrome MCP 브라우저 자동화로 React 프론트엔드 UI/UX 검증
- visual-qa-analyzer 에이전트 추가 — 수집 데이터 기반 디자인 품질 평가 및 이슈 판정
- commit-and-verify에 visual-qa 선택적 3단계 통합 — 프론트엔드 변경 감지 시 사용자에게 제안
- validation-status.schema.json에 visual-qa 필드 추가

## v0.2.1 (2025-01-25)
- commit-and-verify에서 Plan 파일 선택 기능 추가 - 최근 5개 Plan 중 사용자가 직접 선택
- 동시 세션 환경에서 정확한 Plan 선택 지원

## v0.2.0 (2025-01-25)
- test-validator 추가 - 테스트 커버리지 및 테스트 통과 여부 검증
- test-validator를 검증 플로우(commit-and-verify)에 통합

## v0.1.2 (2025-01-25)
- Plan 복사 hook 수정 - `~/.claude/plans/`에서 최신 Plan 파일 복사 방식으로 변경
- ExitPlanMode 도구에 plan 파라미터가 없는 문제 해결

## v0.1.1 (2025-01-18)
- 버전 정책 도입 및 문서화
- setup.sh에 버전 비교 및 업데이트 내역 출력 기능 추가
- VERSION 파일 추가

## v0.1.0 (2025-01-18)
- Plan 복사 hook 개선 - tool_input.plan에서 직접 추출 방식으로 변경
- .gitignore 추가

## v0.0.x (2025-01-08 ~ 2025-01-15)
- subagent 결과 취합 방식 개선 - 메인에서 validation-status.json 생성
- templates/ 디렉토리 분리, 업데이트 검증 문서화
- 업데이트 시 원격 저장소 자동 pull 기능 추가
- security-validator commit-and-verify 호출 금지 강화
- Plan 승인 시 자동 복사 hook 추가
- --update 옵션 추가
- 커밋 메시지 컨벤션 문서화
- validation-status 스키마 및 브랜치별 검증 추가
- 서브에이전트 제한사항 명시
- PowerShell 한글 인코딩 수정
- Windows PowerShell 설치 스크립트 추가
- 최초 릴리스
