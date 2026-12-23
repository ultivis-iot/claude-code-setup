#!/bin/bash

# Codex 개발 플로우 설치 스크립트
# 사용법: ./setup-codex.sh [--update|-u]

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"
SKILLS_SOURCE="$SCRIPT_DIR/codex/skills"
LEGACY_SKILL_NAME="dev-workflow"
RULE_NAME="dev-workflow.rules"
PLUGIN_SOURCE_DIR="dev-workflow"
PLUGIN_NAME="ult"
LEGACY_PLUGIN_NAME="dev-workflow"
PLUGIN_ROOT="$CODEX_DIR/plugins"
PLUGIN_DEST="$PLUGIN_ROOT/$PLUGIN_NAME"
MARKETPLACE_PATH="$HOME/.agents/plugins/marketplace.json"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

UPDATE_MODE=false
if [ "$1" = "--update" ] || [ "$1" = "-u" ]; then
    UPDATE_MODE=true
fi

echo "==================================="
if [ "$UPDATE_MODE" = true ]; then
    echo "Codex 개발 플로우 업데이트"
else
    echo "Codex 개발 플로우 설치"
fi
echo "==================================="
echo ""

echo "0-1. Graft CLI 확인..."
if command -v node > /dev/null 2>&1; then
    node "$SCRIPT_DIR/scripts/graft.mjs" ensure || true
else
    echo "[graft] Node.js가 없어 Graft 설치를 건너뜁니다. Node.js 20 이상을 설치하세요."
fi
echo ""

echo "1. 디렉토리 생성..."
mkdir -p "$CODEX_DIR/rules"
mkdir -p "$CODEX_DIR/skills"

echo "2. Minimal rules 설치..."
cp "$SCRIPT_DIR/codex/rules/$RULE_NAME" "$CODEX_DIR/rules/$RULE_NAME"
echo -e "${GREEN}   ✓ ~/.codex/rules/$RULE_NAME${NC}"
echo -e "${YELLOW}     실제 워크플로우 동작은 skill이 담당하고, rules는 안전한 최소 파일입니다.${NC}"

echo "3. Skill 설치..."
rm -rf "$CODEX_DIR/skills/$LEGACY_SKILL_NAME"
for skill_dir in "$SKILLS_SOURCE"/*/; do
    if [ -d "$skill_dir" ] && [ -f "$skill_dir/SKILL.md" ]; then
        skill_name=$(basename "$skill_dir")
        rm -rf "$CODEX_DIR/skills/$skill_name"
        cp -R "$skill_dir" "$CODEX_DIR/skills/$skill_name"
        echo -e "${GREEN}   ✓ ~/.codex/skills/$skill_name${NC}"
    fi
done

echo "4. Plugin 설치..."
mkdir -p "$PLUGIN_ROOT"
rm -rf "$PLUGIN_ROOT/$LEGACY_PLUGIN_NAME"
rm -rf "$PLUGIN_DEST"
cp -R "$SCRIPT_DIR/codex/plugins/$PLUGIN_SOURCE_DIR" "$PLUGIN_DEST"
mkdir -p "$(dirname "$MARKETPLACE_PATH")"
python3 - "$MARKETPLACE_PATH" "$PLUGIN_NAME" "$LEGACY_PLUGIN_NAME" "$PLUGIN_DEST" <<'PY'
import json
import sys
from pathlib import Path

marketplace_path = Path(sys.argv[1]).expanduser()
plugin_name = sys.argv[2]
legacy_plugin_name = sys.argv[3]
plugin_dest = Path(sys.argv[4]).expanduser()
home = Path.home()
try:
    rel_plugin_path = plugin_dest.relative_to(home)
    source_path = f"./{rel_plugin_path.as_posix()}"
except ValueError:
    source_path = str(plugin_dest)
entry = {
    "name": plugin_name,
    "source": {
        "source": "local",
        "path": source_path,
    },
    "policy": {
        "installation": "INSTALLED_BY_DEFAULT",
        "authentication": "ON_INSTALL",
    },
    "category": "Coding",
}

if marketplace_path.exists():
    with marketplace_path.open() as handle:
        payload = json.load(handle)
else:
    payload = {
        "name": "local",
        "interface": {"displayName": "Local Plugins"},
        "plugins": [],
    }

plugins = payload.setdefault("plugins", [])
plugins = [
    item for item in plugins
    if not (isinstance(item, dict) and item.get("name") == legacy_plugin_name)
]
for index, existing in enumerate(plugins):
    if isinstance(existing, dict) and existing.get("name") == plugin_name:
        plugins[index] = entry
        break
else:
    plugins.append(entry)
payload["plugins"] = plugins

marketplace_path.parent.mkdir(parents=True, exist_ok=True)
with marketplace_path.open("w") as handle:
    json.dump(payload, handle, indent=2)
    handle.write("\n")
PY
echo -e "${GREEN}   ✓ ~/.codex/plugins/$PLUGIN_NAME${NC}"
echo -e "${GREEN}   ✓ ~/.agents/plugins/marketplace.json${NC}"
echo -e "${YELLOW}     Codex에서는 plugin이 ultivis-flow skill을 제공하며, /plugins에서 설치 상태를 확인할 수 있습니다.${NC}"

echo "5. Scripts 설치..."
mkdir -p "$CODEX_DIR/schemas" "$CODEX_DIR/docs/references" "$CODEX_DIR/templates" "$CODEX_DIR/agents"
cp "$SCRIPT_DIR"/schemas/*.json "$CODEX_DIR/schemas/"
cp "$SCRIPT_DIR"/docs/references/*.md "$CODEX_DIR/docs/references/"
cp "$SCRIPT_DIR/templates/cli-sync.json" "$SCRIPT_DIR/templates/REVIEW.md" "$CODEX_DIR/templates/"
# Review instructions are read as references; these files do not register Codex agents.
cp "$SCRIPT_DIR"/agents/*.md "$CODEX_DIR/agents/"
SCRIPTS_DEST="$CODEX_DIR/scripts"
mkdir -p "$SCRIPTS_DEST"
for file in "$SCRIPT_DIR/scripts"/*.sh "$SCRIPT_DIR/scripts"/*.mjs; do
    if [ -f "$file" ]; then
        filename=$(basename "$file")
        # test-*.mjs 는 저장소 전용 테스트라 설치하지 않는다
        case "$filename" in test-*) continue ;; esac
        cp "$file" "$SCRIPTS_DEST/$filename"
        chmod +x "$SCRIPTS_DEST/$filename"
        echo -e "${GREEN}   ✓ ~/.codex/scripts/$filename${NC}"
    fi
done
# Node 스크립트가 쓰는 공용 모듈 (scripts/lib/*.mjs)
mkdir -p "$SCRIPTS_DEST/lib"
for file in "$SCRIPT_DIR/scripts/lib"/*.mjs; do
    if [ -f "$file" ]; then
        filename=$(basename "$file")
        cp "$file" "$SCRIPTS_DEST/lib/$filename"
        echo -e "${GREEN}   ✓ ~/.codex/scripts/lib/$filename${NC}"
    fi
done
# Node 로 대체되어 제거된 구버전 bash 스크립트 정리 (이 저장소가 설치했던 파일만)
for stale in issue.sh notion-api.sh ult-my-tasks.sh ult-task-note.sh ult-task-status.sh ult-task-link-issue.sh ult-sync-task.sh ult-weekly-collect.sh ult-weekly-publish.sh ult-story-create-exec.sh ult-task-create.sh ult-story-run.sh ult-cache-refresh.sh graft-refresh.sh ensure-graft-cli.sh ult-wt-add.sh review-cycle-ralph-loop.sh check-validation-status.sh workflow-env.sh kiro-validate.mjs; do
    if [ -f "$SCRIPTS_DEST/$stale" ]; then
        rm "$SCRIPTS_DEST/$stale"
        echo -e "${GREEN}   ✓ 제거: ~/.codex/scripts/$stale${NC}"
    fi
done

echo "6. Dev-tools 설치..."
DEV_TOOLS_DEST="$CODEX_DIR/dev-tools"
mkdir -p "$DEV_TOOLS_DEST"

cp "$SCRIPT_DIR/dev-tools/dev-commands.sh" "$DEV_TOOLS_DEST/dev-commands.sh"
cp "$SCRIPT_DIR/dev-tools/.env.example" "$DEV_TOOLS_DEST/.env.example"
echo -e "${GREEN}   ✓ ~/.codex/dev-tools/dev-commands.sh${NC}"
echo -e "${GREEN}   ✓ ~/.codex/dev-tools/.env.example${NC}"

if [ ! -f "$DEV_TOOLS_DEST/.env" ]; then
    if [ "$UPDATE_MODE" = false ]; then
        echo ""
        echo -e "${YELLOW}   dev-tools 환경 설정이 필요합니다.${NC}"
        DEFAULT_ROOT="$HOME/Git"
        read -p "   WORKTREE_ROOT 경로 (worktree 루트, 기본: $DEFAULT_ROOT): " WORKTREE_ROOT_PATH
        WORKTREE_ROOT_PATH="${WORKTREE_ROOT_PATH:-$DEFAULT_ROOT}"

        cat > "$DEV_TOOLS_DEST/.env" << ENV_EOF
# Codex dev-tools 환경 설정
WORKTREE_ROOT="$WORKTREE_ROOT_PATH"

# Notion API 직접 호출 스크립트용 토큰 (Codex 단독 설치 시 필요)
# export NOTION_TOKEN="ntn_..."

# Docker 멀티유저 격리 (자동 설정)
# dev-commands.sh가 사용자명 기반으로 포트/COMPOSE_PROJECT_NAME을 자동 계산합니다.
# 오버라이드 필요 시 아래 주석 해제:
# export COMPOSE_PROJECT_NAME="pm-$(whoami)"
# export PM_PORT_OFFSET=0
ENV_EOF
        echo -e "${GREEN}   ✓ ~/.codex/dev-tools/.env 생성 완료${NC}"
    else
        echo -e "${YELLOW}   .env 파일 없음. ~/.codex/dev-tools/.env.example 참고하여 수동 생성 필요${NC}"
    fi
else
    echo -e "${GREEN}   ✓ ~/.codex/dev-tools/.env 유지${NC}"
fi

BASHRC="$HOME/.bashrc"
SOURCE_LINE="source \"\$HOME/.codex/dev-tools/dev-commands.sh\""
if [ -f "$BASHRC" ]; then
    if ! grep -qF '.codex/dev-tools/dev-commands.sh' "$BASHRC" 2>/dev/null; then
        echo "" >> "$BASHRC"
        echo "# Codex 개발 환경 명령어" >> "$BASHRC"
        echo "$SOURCE_LINE" >> "$BASHRC"
        echo -e "${GREEN}   ✓ ~/.bashrc에 Codex dev-tools source 추가${NC}"
    else
        echo -e "${GREEN}   ✓ ~/.bashrc에 이미 Codex dev-tools 설정됨${NC}"
    fi
else
    echo "$SOURCE_LINE" > "$BASHRC"
    echo -e "${GREEN}   ✓ ~/.bashrc 생성 및 Codex dev-tools source 추가${NC}"
fi

echo "7. Notion cache 준비..."
CACHE_REFRESH_OUTPUT=$(node "$SCRIPTS_DEST/ult-notion.mjs" cache-refresh --quiet 2>&1 || true)
if printf '%s\n' "$CACHE_REFRESH_OUTPUT" | grep -q '^DONE:'; then
    echo -e "${GREEN}   ✓ ~/.codex/notion-cache 준비 완료${NC}"
elif printf '%s\n' "$CACHE_REFRESH_OUTPUT" | grep -q '^SKIP:'; then
    echo -e "${YELLOW}   건너뜀. Notion token 설정 후 첫 Notion 명령 실행 시 cache가 생성됩니다.${NC}"
else
    echo -e "${YELLOW}   ⚠ Notion cache 준비 실패. 첫 Notion 명령 실행 시 다시 시도됩니다.${NC}"
fi

echo ""
echo "==================================="
echo -e "${GREEN}설치 완료!${NC}"
echo "==================================="
echo ""
echo "설치된 파일:"
echo "  ~/.codex/rules/$RULE_NAME"
echo "  ~/.codex/skills/*/SKILL.md"
echo "  ~/.codex/plugins/$PLUGIN_NAME/.codex-plugin/plugin.json"
echo "  ~/.codex/plugins/$PLUGIN_NAME/commands/*.md (legacy compatibility)"
echo "  ~/.codex/plugins/$PLUGIN_NAME/skills/*/SKILL.md"
echo "  ~/.agents/plugins/marketplace.json"
echo "  ~/.codex/scripts/*.sh, *.mjs, lib/*.mjs"
echo "  ~/.codex/dev-tools/dev-commands.sh"
echo "  ~/.codex/dev-tools/.env"
echo "  ~/.codex/notion-cache/ (Notion token 사용 가능 시 자동 준비)"
echo ""
echo "사용 방법:"
echo "  1. 새 Codex 세션 시작"
echo "  2. 필요하면 /plugins에서 Ult plugin 설치/활성 상태 확인"
echo "  3. 자연어 요청은 \$ultivis-flow가 라우팅하고, 필요하면 개별 skill을 명시 호출"
echo "  4. Plan 작성 시 Intent를 명확히 문서화"
echo "  5. PR 리뷰 자동 반영은 'PR <번호> review cycle 돌려줘'처럼 요청"
