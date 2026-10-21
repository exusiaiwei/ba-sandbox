#!/usr/bin/env bash
# 构建并部署到自己的 VPS（带游戏标牌的版本）。
#   DEPLOY_HOST=你的ssh主机别名 DEPLOY_DIR=/srv/ba-sandbox scripts/deploy.sh
# 前提：本机能 ssh 到 VPS（建议用 ~/.ssh/config 里的别名 + 密钥），VPS 上装了 Docker 和 docker compose。
# 游戏标牌（public/game/labels）要先在本机提取：../.venv/bin/python scripts/extract_labels.py
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DEPLOY_HOST:?请设置 DEPLOY_HOST（ssh 主机）}"
DEPLOY_DIR="${DEPLOY_DIR:-/srv/ba-sandbox}"

if [ ! -f public/game/labels/index.json ]; then
  echo "提示：没有游戏标牌（public/game/labels），这次部署会只用北约军标。" >&2
fi

npm run build
ssh "$DEPLOY_HOST" "mkdir -p '$DEPLOY_DIR/site'"
# 静态文件：只传有变化的，删掉远端多余的旧文件
rsync -az --delete --info=stats1 dist/ "$DEPLOY_HOST:$DEPLOY_DIR/site/"
rsync -az deploy/docker-compose.yml deploy/nginx.conf "$DEPLOY_HOST:$DEPLOY_DIR/"
ssh "$DEPLOY_HOST" "cd '$DEPLOY_DIR' && docker compose up -d && docker compose ps"
echo "完成：$DEPLOY_HOST:$DEPLOY_DIR（容器端口见上，默认 127.0.0.1:8080）"
