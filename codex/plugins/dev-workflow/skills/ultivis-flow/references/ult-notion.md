# Ultivis / Notion Flow

Use this reference when the user asks for issue lookup, Task/Story handling, or weekly Ultivis workflow that originally lived in Claude slash commands.

## Scope

- issue lookup from branch name or issue number
- Ultivis task creation and status updates
- Story/task note publishing
- weekly report collection and publishing

## Working rule

Use the globally installed workflow scripts, not repository-local `scripts/`.

- Resolve the scripts directory as `${WORKFLOW_SCRIPTS_DIR:-${CODEX_HOME:-$HOME/.codex}/scripts}`.
- Do not try `./scripts/...` or `scripts/...` in the target repository unless the user explicitly points at this setup repository.
- The Notion cache is global per install under `${WORKFLOW_CACHE_DIR:-${CODEX_HOME:-$HOME/.codex}/notion-cache}`. Do not create repository-local Notion caches.

Global scripts (Node.js >= 20 only; no bash, jq or curl needed, so they also run on Windows):

- Notion: `node <scripts-dir>/ult-notion.mjs <subcommand> ...`
- gh / git / worktree / handoff helpers used by it: `node <scripts-dir>/ult-flow.mjs <subcommand> ...` (shared module: `<scripts-dir>/lib/notion.mjs`)
- The Notion token is resolved from `NOTION_TOKEN`, then `<install-home>/dev-tools/.env`, then the `notion-api` MCP registration in `~/.claude.json`.
- The install home is the parent of the scripts directory (`~/.claude` or `~/.codex`), so the Notion cache and `dev-tools/.env` follow the install.

Former bash script -> `ult-notion.mjs` subcommand:

| Former script | Subcommand |
|---|---|
| `issue.sh` | `issue` |
| `ult-my-tasks.sh` | `my-tasks [--week\|--all] [--select N]` |
| `ult-task-status.sh` | `task-status` |
| `ult-task-note.sh` | `task-note` |
| `ult-task-link-issue.sh` | `task-link-issue` |
| `ult-sync-task.sh` | `sync-task` |
| `ult-weekly-collect.sh` | `weekly-collect` |
| `ult-weekly-publish.sh` | `weekly-publish` |
| `ult-story-create-exec.sh` | `story-create` |
| `ult-task-create.sh` | `task-create` |
| `ult-story-run.sh` | `story-run` (Notion fallback input: `story-run-fetch`) |
| `ult-cache-refresh.sh` | `cache-refresh` |
| `ult-wt-add.sh` | `ult-flow.mjs wt-add --branch <b> [--repo-path <p>] [--base <b>]` (prints JSON; the path is its `worktree` field) |

Task and Story lookup uses the exact GitHub Issue URL only; an issue number alone is never used to guess a Task because numbers collide across repositories.

If the Notion token is missing or the integration is not shared with the Task/Story/Project/Repository/Week/Member databases, the script says so in Korean; relay that to the user instead of promising automation.

## Weekly Review Rules

Use these rules when the user asks for `weekly-review` or asks to review the weekly work.

- `weekly-review` means review/draft only. Do not publish to Notion unless the user explicitly says `publish` or asks to create the Notion page.
- The default target is the previous Week DB row. Resolve the current Week from Week DB first, then choose the immediately preceding Week by `DateFrom`.
- Use `ult-notion.mjs weekly-collect --week <previous-week-DateFrom>` to collect all tasks assigned to the current user for that Week. Do not filter to one Project unless the user explicitly asks for a Project-specific review.
- Format the review to match the Weekly Review `마케팅` template, with these sections: `새로 추가된 기능`, `기타 업데이트 내용`, and `Task 보기`. If multiple Projects appear, group or label the content by Project only when it improves readability.
- `새로 추가된 기능` should contain only feature/new-capability items that are meaningful to users.
- `기타 업데이트 내용` should contain user-facing fixes, updates, refactors, UX improvements, and operational changes. Do not fill this section with raw stats.
- Use totals, status split, commit count, and topic counts only as internal context for judging scope unless the user explicitly asks for metrics.
- Keep the review concise and short-phrase oriented. Weekly Review bullets should read like brief Notion bullets, not explanatory sentences. Include only important follow-up/overdue items when they affect completion or next-week action.
- `Task 보기` is the template's linked database/view area. Do not manually duplicate the full task list in the written review unless the user asks for it.
- For Project-specific Weekly Review titles, use `<ProjectShort>-YY-MM-WW`, where `ProjectShort` comes from the selected Project and `WW` is the week-of-month from the Week DB `DateFrom` date. Example: Project `Ultivis CRM` and Week `2026-05-18 ~ 2026-05-24` becomes `CRM-26-05-03`. For all-task reviews spanning multiple Projects, use `Weekly-YY-MM-WW` unless the user asks for a different naming rule.
- If publishing is explicitly requested, use `ult-notion.mjs weekly-publish`. The default template is `마케팅`; allow `--project <Project name|Notion page id|URL>` when the Project should differ from the template default.
- The `Task 보기` linked database filter belongs to the Notion template/view. Current Notion API tooling can create the page and set `❤️‍🔥 Week`/`🛡️ Project` relations, but should not claim it can patch the linked view filter unless verified in the current environment.

## Story and Project Rules

Story is not a loose label. A Story belongs under a specific Notion Project, and that Project relation is the primary boundary for selecting or creating the Story.

Before selecting or creating a Story:

1. Confirm the target repository and its Notion Repository entry.
2. Resolve the Notion Project(s) connected to that Repository.
3. Consider only Story candidates connected to those Project(s).
4. If no candidate is clearly correct, ask the user before selecting or creating a Story.
5. If creating a Story, confirm Project, Story title, Tag, and Priority before creation.

Never pick a Story from an unrelated Project just because the title, topic, or broad category seems close. If Project mapping is unavailable or ambiguous, pause and ask the user rather than guessing.

Do not attach new work to old closed context by inference. Completed, canceled, or failed Story/Task records are not valid candidates unless the user explicitly reopens that record first. Current local handoff and current GitHub issue are stronger evidence than title similarity. Stale branch base config, old worktree names, and old PR targets are not valid Story/Task selection evidence.

## Story-Based Agent Worktree Flow

Use this model for multi-task Story work. These rules are the operating checklist:

- Story is the orchestration unit. Task is the execution unit.
- Main agent owns the Story: Notion Story, dependency map, handoff, integration, and final review.
- Each subagent owns exactly one Task: Notion Task, GitHub Issue, Task branch, Task worktree, implementation, verification, and Task PR.
- Task branches are created from the latest remote base. Task PRs target `dev` or the repository default branch. Do not create Story GitHub Issues or Story PRs.
- `Parent Task` means prerequisite/dependency, not hierarchy. Only dependency-ready Tasks may run in parallel.
- Task `Repository` relation is the source of truth for repo ownership. Cross-repo references must use `repo#issue` or Issue URL, never bare issue numbers.
- Maintain `tmp/story-handoff.md` and `tmp/story-handoff.json` in each Task worktree. Publish the initial handoff to the Notion Story page body (quote blocks), then record execution updates in the local handoff and Notion Story page body.
- Run review-cycle for each Task PR. After all Task PRs are merged, run Story-level integration validation without creating a Story PR.
- Story/Task Notion pages must use configured templates; appended markdown must render as Notion blocks, not raw markdown.
- Before assigning Task work, run the global `ult-notion.mjs story-run` to classify Ready/Blocked Tasks and generate subagent prompts.
- `story-run` registers a WBS (`plan-status`) Plan for every Ready Task (standard Task Plan s1~s7, saved as `<output_dir>/plans/<taskRunId>.json`) in the Task worktree and puts the Step update commands in the Task prompt. If you start Task owners by hand instead of using the generated prompts, register the Plan before starting them. WBS registration is required for Story Task execution (the user follows Story progress in the `wbs` TUI).
- During Task execution, do not create additional Notion Tasks, GitHub Issues, branches, or worktrees unless the user explicitly approves that new Task creation. Record out-of-scope follow-up work as Story carryover instead.

Branch flow:

```text
dev
├── Task branch -> PR to dev
├── Task branch -> PR to dev
└── Task branch -> PR to dev
```

Additional rules:

- Do not create a GitHub Story Issue or Story PR. Notion Story `Issue URL` and `PR URL` are not authoritative for Story flow.
- Store Task PR URLs on the Notion Task `PR URL`.
- Preserve branch ancestry with git `branch.<name>.gh-merge-base`, Notion Story page body, and Task worktree handoff.
- Branch names do not need `story/` or `task/` prefixes. Story/Task identity is determined by Notion relation, GitHub issue relation, branch base, and PR target.
- Agents must not edit another agent's worktree.

## Story Handoff Rules

For Story-based work, maintain `tmp/story-handoff.md` and `tmp/story-handoff.json` in each Task worktree. Publish the initial content to the Notion Story.

The handoff should include:

- Story title, Notion Story URL, and base branch.
- Task issue, branch, base branch, worktree, status, and owner.
- Cross-repo dependencies and review carryover.

After creation, the local handoff files and Notion Story page body are the mutable handoff sources.

Use the global `ult-notion.mjs story-run` to generate a current run summary and Ready Task prompts. It reads local handoff first and falls back to Notion when no handoff is available. For each Ready Task it also registers the standard Task Plan in the Task worktree's `plan-status` (an existing Plan is kept as is; with no worktree the state is `pending` and the prompt tells the owner to run `plan-status init --file <plan_file>` after creating the worktree) and adds a WBS section to the prompt so the owner runs `plan-status step start|done` per Step (s1~s5 by the Task owner, s6 review-cycle and s7 merge by the main agent; an `existing` non-standard Plan is followed as it is, and the prompt then names no standard Step ids). The main agent updates s6/s7 itself in the Task worktree: `plan-status step start s6 --agent main` before review-cycle, `step done s6` and `step start s7` when review-cycle is clear, `step done s7` once the user-approved merge is confirmed and before the worktree is cleaned up. A Task is registered only when its worktree's repository and branch both match the Task's; otherwise (or when they cannot be confirmed, or the Plan file cannot be written) that Task alone is `error` with `wbs.no_manual`, its prompt tells the owner to stop before the Task work and report, and the main agent fixes the cause and re-runs `story-run` before starting it. A handoff worktree path that no longer exists is looked up again by branch, else the Task is `pending`. `story-herdr` does not open a session for such a Task. A Task already in review (open PR) before this feature has no registered Plan and is not registered retroactively (the main agent skips its WBS updates and tells the user); if the Plan is missing or an s6 prerequisite Step is not DONE (for example the owner ended before recording s5), the main agent does not guess or record the state: it skips that Task's WBS updates and tells the user (see `ult-story-run.md`). The summary table's `WBS` column shows `registered`/`existing`/`pending`/`error`. This script does not spawn subagents by itself. Before starting Ready Tasks, the main agent asks the user to choose subagents in parallel (recommended) or herdr threads (`ult-flow.mjs story-herdr --summary <summary.json>`). Each Task prompt carries the recommended model (handoff Task `model`, default `sonnet`), the optional effort (handoff Task `effort`: `low`/`medium`/`high`/`xhigh`/`max`; pass it as the subagent `effort` or `claude --effort` only when set) and the optional `story.context` (wrapped as reference data in a `<story-context>` block), and ends after the Task PR is created; the main agent then runs review-cycle per PR in a fresh `sonnet` subagent. When every Task is Done (`all_done`), set the Story status to `완료`.

When adding a Task to an existing Story, prefer passing the Notion Story URL or running from a Task worktree with local handoff. The global `ult-notion.mjs task-create` resolves Story context from local handoff, the current GitHub Task Issue, and then active Notion title search. It must not resolve Story context from stale branch base config or old worktrees. New Task branches should base on the latest remote base, and new Tasks should be appended to Story handoff when available.

## Task Dependency Rules

In this workflow, Notion `Parent Task` means prerequisite/dependency, not ownership hierarchy.

- A Task with no Parent Task is ready to start.
- A Task with Parent Task is blocked until every parent is complete or merged into the target base branch.
- Only ready Tasks may be started in parallel.
- Do not parallelize Tasks that are likely to modify the same files.
- Cross-repo dependencies must also be represented with `Parent Task`.

## Cross-Repo Story Rules

A Story may span multiple repositories.

An earlier model gave the Story its own GitHub Issue and branch, with Task branches cut from it and Task PRs targeting it. That model breaks here: a Story branch can only exist inside one repository, so a cross-repo Story has no branch for its Task PRs to target. v0.6.4 therefore kept Story as a Notion-only coordination unit and moved every GitHub Issue, branch, and PR down to the Task level. Do not reintroduce a Story branch or Story Issue.

- Do not require a direct Repository relation on Story.
- Task `Repository` relation is the source of truth for repository ownership.
- Derive Story repositories from the Story's Tasks.
- Do not create Story GitHub Issues or Story PRs. Track cross-repo status through the Notion Story and Task-level Issue/PR URLs.
- Bare GitHub issue numbers are not valid cross-repo identifiers. Use `repo#issue` or Issue URL.
- A consuming repo Task may start only after the producer Task is complete, merged into its target base branch, or otherwise available for consumption.
- The Story is complete only when every Task PR is merged and cross-repo validation is done.

## Notion Template Rules

When creating Notion Story or Task pages:

- Always create pages with the configured Notion template ID.
- Do not create blank pages with properties only.
- If the template ID is missing or template application cannot be confirmed, stop instead of silently creating a blank page.
- Insert markdown body after the template's `설명` block when present; fall back to appending at the end.
- Convert appended markdown body to real Notion blocks; raw markdown headings, bullets, or checkboxes should not remain as plain text.

## Story Review Cycle Rules

Story-based work runs review-cycle at the Task PR layer.

- Run review-cycle on each Task PR until AI review and CI are clear, then merge the Task PR into `dev` or the repository default branch.
- After all Task PRs are merged, run Story-level integration validation without opening a Story PR.
- If Task PR feedback belongs to Story-wide design or another Task scope, do not expand the Task PR. Record it in `tmp/story-handoff.md` and the Notion Story.
- Do not mark the Story complete until every Task PR is merged, review-cycle is clear, and cross-repo validation is done.

## Repository Project Relation Gaps

If `ult-notion.mjs task-create` fails with `Repository에서 Project relation을 찾을 수 없습니다`, do not continue with an unscoped Story guess.

Use this recovery order:

1. Confirm the GitHub repository slug reported by the script is the intended repo.
2. If the correct Project is known from the current Story/plan, rerun with `--project <Project name|Notion page id|URL>`.
3. If the Project is not clear, ask the user to choose the Project before creating issues/tasks.
4. After creating the Task, mention that the Notion Repository DB still needs its Project relation fixed so future automation works without `--project`.

When using `--project`, the script narrows Story selection to that Project and still validates the selected Story's Project relation. This is a temporary explicit override, not permission to attach work to an unrelated Project.
