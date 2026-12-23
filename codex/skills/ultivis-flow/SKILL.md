---
name: ultivis-flow
description: Baseline workflow and query router for repositories using this setup. Use for planning, implementation, GitHub/Notion Story and Task work, validation, commits, PRs, reviews, or whenever a focused engineering overlay should be selected from the user's natural-language request.
---

# Development Workflow

This is the lifecycle baseline when selected or required by repository instructions. Its description enables discovery; installing a skill alone does not enforce execution. The shared validation runner and optional Git pre-push hook enforce the publication checks. Focused skills supply the working method.

## Default behavior

1. Make the plan explicit before implementation.
2. Keep the user's intent visible and validate against it after code changes.
3. Treat commit, validation, PR creation, and review follow-up as separate gates. Do not push or open a PR, drafts included, before the validation gate's `ready` passes for the current head.
4. Prefer the repository's existing scripts, docs, and temp artifacts over inventing a new process.
5. Route the request to at most one primary overlay before doing specialized work.

## Which reference to read

- For the overall flow, read [references/core-workflow.md](references/core-workflow.md). Plan 작성(UI 목업 포함), Plan 승인 뒤 분류, Task 생성 제한도 여기에 있다.
- 서브에이전트를 띄울 때는 [references/subagent-models.md](references/subagent-models.md)로 모델을 고른다.
- 짧은 요청을 조사·합의·Plan·Task로 구체화할 때는 같은 설치 루트의 `docs/references/request-to-plan.md`를 읽는다. 설정 저장소에서는 해당 저장소의 문서를 사용한다. 확정된 Issue는 필요한 부분만 확인하고 재발행하지 않는다.
- For codebase navigation and Graft lifecycle behavior, read [references/graft-code-map.md](references/graft-code-map.md).
- For natural-language overlay selection, read [references/overlay-routing.md](references/overlay-routing.md).
- For commit and validation behavior, read [references/commit-and-verify.md](references/commit-and-verify.md).
- For PR creation, read [references/create-pr.md](references/create-pr.md).
- For AI review handling, read [references/review-cycle.md](references/review-cycle.md).
- For merging a PR, read [references/merge-readiness.md](references/merge-readiness.md).
- For issue lookup and Ultivis/Notion task support, read [references/ult-notion.md](references/ult-notion.md).

Load only the reference that matches the user's current request.
