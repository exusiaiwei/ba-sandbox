#!/usr/bin/env bash
# 打一个发布包：
#   scripts/package.sh            → release/ba-sandbox-<日期>-<提交>.tar.gz
# 包里：site/（构建好的网页）、server/（同步服务源码）、docker-compose.yml、nginx.conf、.env.example。
# 自己部署的版本带游戏标牌，要先在本机提取：../.venv/bin/python scripts/extract_labels.py
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f public/game/labels/index.json ] && [ ! -f public/game/enamel/index.json ]; then
  echo "提示：未安装经典或珐琅剪影，这个包只带北约军标。" >&2
fi

source scripts/server-files.sh
npm run build
name="ba-sandbox-$(date +%Y%m%d)-$(git rev-parse --short HEAD)"
out="release/$name"
rm -rf "release/$name" "release/$name.tar.gz"
mkdir -p "$out/server"
cp -r dist "$out/site"
cp "${server_files[@]}" "$out/server/"
cp deploy/docker-compose.yml deploy/nginx.conf deploy/.env.example "$out/"
echo "$name" > "$out/VERSION"
tar -C release -czf "release/$name.tar.gz" "$name"
rm -rf "$out"
du -h "release/$name.tar.gz"
