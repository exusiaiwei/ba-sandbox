#!/usr/bin/env bash
# 直接从本机部署到自己的 VPS：
#   DEPLOY_HOST=你的ssh主机别名 DEPLOY_DIR=/srv/ba-sandbox scripts/deploy.sh
# 前提：本机能 ssh 到 VPS，VPS 上装了 Docker 和 docker compose。
# 游戏标牌（public/game/labels）要先在本机提取：../.venv/bin/python scripts/extract_labels.py
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DEPLOY_HOST:?请设置 DEPLOY_HOST（ssh 主机）}"
DEPLOY_DIR="${DEPLOY_DIR:-/srv/ba-sandbox}"

if [ ! -f public/game/labels/index.json ] && [ ! -f public/game/enamel/index.json ]; then
  echo "提示：未安装经典或珐琅剪影，这次部署会只用北约军标。" >&2
fi

source scripts/server-files.sh
npm run build
ssh "$DEPLOY_HOST" "mkdir -p '$DEPLOY_DIR/site' '$DEPLOY_DIR/server' '$DEPLOY_DIR/data'"
rsync -az "${server_files[@]}" "$DEPLOY_HOST:$DEPLOY_DIR/server/"
rsync -az deploy/docker-compose.yml deploy/nginx.conf deploy/.env.example "$DEPLOY_HOST:$DEPLOY_DIR/"
# 同步服务以 uid 1000 运行；data 目录归属不对时修一下
ssh "$DEPLOY_HOST" "cd '$DEPLOY_DIR' && { [ \"\$(stat -c %u data)\" = 1000 ] || chown 1000:1000 data || sudo -n chown 1000:1000 data || echo '请手动 chown 1000:1000 data'; } && docker compose up -d --build --wait sync"
# 新服务已兼容旧客户端。构建或健康检查未通过时保留旧站静态文件。
rsync -az --delay-updates --delete-delay --info=stats1 dist/ "$DEPLOY_HOST:$DEPLOY_DIR/site/"
ssh "$DEPLOY_HOST" "cd '$DEPLOY_DIR' && docker compose up -d --no-build && docker compose ps"
echo "完成：$DEPLOY_HOST:$DEPLOY_DIR（默认 127.0.0.1:8080，网关需转发 /ws/ WebSocket）"
