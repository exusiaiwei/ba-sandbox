# 从仓库根目录加载。打包和直接部署只携带同步服务的构建输入，避免复制本机数据。
server_files=(
  server/Dockerfile server/.dockerignore server/LICENSE
  server/package.json server/package-lock.json
  server/server.mjs server/room-directory.mjs server/room-chess.mjs server/room-battle.mjs server/room-files.mjs server/map-pack.mjs
)
for file in "${server_files[@]}"; do
  if [[ ! -f "$file" ]]; then
    echo "缺少同步服务文件 $file" >&2
    exit 1
  fi
done
