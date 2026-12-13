# 断箭沙盘 · VPS 部署指南

给负责 VPS 运维的人（或 agent）看的。按顺序做完就能上线；遇到和这里不一样的环境（已有的网关、端口占用等），以"不影响 VPS 上已有服务"为第一原则调整。

## 1. 这是什么

一个纯前端的 3D 战术沙盘网页，加一个很小的房间同步服务。两个容器：

| 容器 | 镜像 | 作用 | 端口 |
| --- | --- | --- | --- |
| `web` | `nginx:1.27-alpine` | 提供 `site/` 静态网页；把 `/ws/` 转给 `sync` | 宿主机 `${BIND}:${PORT}`，默认 `127.0.0.1:8080` |
| `sync` | 本地构建 `./server`（`node:22-alpine`） | 多人房间的实时同步（Yjs / y-websocket 协议），房间数据存盘 | 只在 compose 内部网络，`1234` |

- 没有数据库，没有账号系统。房间靠链接里的随机密钥进入，服务器只校验密钥的哈希。
- 资源占用很小：空闲时两个容器各约 15–20 MB 内存。静态文件约 110 MB（地图和模型），大部分请求是静态文件。
- **这个版本带游戏里提取的单位标牌，不要做成公开可搜索的站点**：建议加 Basic Auth（见第 6 节），或者至少不要放到搜索引擎能收录的地址上。

## 2. 前置条件

- Linux VPS，已装 Docker Engine 和 Docker Compose v2（`docker compose version` 能用）。
- 一个域名（或子域名）指向这台 VPS，用来上 HTTPS。**多人房间需要 HTTPS 页面 + WSS**，纯 HTTP 也能跑，但浏览器的剪贴板等功能会受限。
- VPS 上的网关 / 反向代理（Caddy、nginx、Traefik 都行）负责 TLS，并把流量转到 `127.0.0.1:8080`。如果没有网关，见第 5 节最后。

## 3. 发布包里有什么

拿到的是 `ba-sandbox-<日期>-<提交>.tar.gz`（由开发机上的 `scripts/package.sh` 生成），解开后：

```
ba-sandbox-<版本>/
├── VERSION              版本号
├── DEPLOY.md            本文件
├── docker-compose.yml   两个容器的定义
├── nginx.conf           web 容器的站点配置（含 /ws/ 的 WebSocket 转发）
├── .env.example         端口和限额配置示例
├── site/                构建好的网页（index.html、assets/、maps/、models/、game/ …）
└── server/              同步服务：Dockerfile、server.mjs、package.json、package-lock.json
```

部署目录里还会有两样东西不在包里、**更新时不能删**：

- `data/` — 房间数据（每个房间一个 `<roomId>.ydoc` 文件）。
- `.env`、`htpasswd` — 你自己的配置。

## 4. 首次部署

以部署到 `/srv/ba-sandbox` 为例：

```bash
sudo mkdir -p /srv/ba-sandbox && sudo chown "$USER" /srv/ba-sandbox
tar -xzf ba-sandbox-*.tar.gz -C /tmp
rsync -a /tmp/ba-sandbox-*/ /srv/ba-sandbox/
cd /srv/ba-sandbox

cp .env.example .env          # 按需改端口和限额
mkdir -p data
sudo chown 1000:1000 data     # sync 容器以 uid 1000（node）运行，必须能写 data/

docker compose up -d --build
docker compose ps             # 两个容器都应是 running，sync 过一会儿变 healthy
```

自检（在 VPS 上）：

```bash
curl -sI http://127.0.0.1:8080/ | head -1                 # HTTP/1.1 200 OK
curl -s  http://127.0.0.1:8080/ws/health                  # {"ok":true,"activeRooms":0,...}
curl -s  http://127.0.0.1:8080/maps/index.json | head -c 80
curl -sI http://127.0.0.1:8080/models/index.json | grep -i content-type   # application/json
ls site/game/labels | wc -l                                              # 游戏兵牌：约 670 个文件
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" http://127.0.0.1:8080/game/labels/index.json   # 200 application/json
```

**网页一定要用发布包里的 `site/`，不要在 VPS 上从 git 仓库构建。** 游戏兵牌（`site/game/labels/`）是在开发机上从游戏里提取的，不进 git；从仓库构建出来的站点没有兵牌。

`/ws/health` 能返回 JSON，说明 nginx → sync 的转发通了。

房间聊天复用原有 WebSocket。发布时先更新 `sync`，再更新 `web`。用两个浏览器窗口加入同一测试房间，确认互发文字、快捷语和未读数正常。旧版同步服务不支持聊天，旧网页仍能正常同步标绘。重启 `sync` 会清空临时聊天和讲解师席位。

## 5. 网关配置（TLS + WebSocket）

关键只有一条：**`/ws/` 路径要按 WebSocket 转发**（带 `Upgrade` / `Connection` 头，读超时要长）。其余路径普通转发即可。整站转发给 `127.0.0.1:8080`，不需要分路径转发。

**Caddy**（自动 HTTPS，WebSocket 默认就支持）：

```
sandbox.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:8080
}
```

**宿主机上的 nginx**：

```nginx
server {
    listen 443 ssl http2;
    server_name sandbox.example.com;
    # ssl_certificate / ssl_certificate_key 按现有方式配置（certbot 等）

    client_max_body_size 64m;  # 与容器内 /ws/ 的回放上传限制保持一致

    location /ws/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

**Traefik**：给 `web` 容器加路由标签即可，Traefik 默认透传 WebSocket；此时可以删掉 compose 里的 `ports`，改为接入 Traefik 的网络。

**Cloudflare 代理** 建议让 `/ws/*` 绕过共享缓存。保留静态资源查询参数 `?v=` 作为缓存键的一部分，首页和 JSON 清单遵循源站的 `no-cache`。

**没有网关、直接对外**：在 `.env` 里设 `BIND=0.0.0.0`、`PORT=80`，此时只有 HTTP。推荐还是在前面放一个 Caddy 拿证书。

上线后在浏览器里验证：打开站点 → 右上角"房间"按钮 → 新建房间，状态应变成"已连接"；把分享链接在另一个浏览器（或无痕窗口）打开，两边画的东西实时同步、能看到对方光标。

## 6. 访问密码（Basic Auth，建议开）

```bash
cd /srv/ba-sandbox
# 没有 htpasswd 命令时：docker run --rm httpd:2.4-alpine htpasswd -nbB 用户名 密码 > htpasswd
htpasswd -cB htpasswd 用户名
```

然后：

1. `docker-compose.yml` 里取消 `- ./htpasswd:/etc/nginx/htpasswd:ro` 这一行的注释；
2. `nginx.conf` 里取消 `auth_basic` 两行的注释；
3. `docker compose up -d`（或 `docker compose restart web`）。

`/ws/` 已经写了 `auth_basic off`：房间连接靠密钥校验，不再要求网页密码（有些浏览器发起 WebSocket 时不带 Basic Auth，会连不上）。也可以改在网关上做认证，效果一样，注意同样放行 `/ws/`。

## 7. 配置项（`.env`）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `BIND` | `127.0.0.1` | 网页监听地址 |
| `PORT` | `8080` | 网页监听端口 |
| `MAX_ROOMS` | `500` | 最多保存多少个房间；满了以后不能新建，已有房间照常 |
| `MAX_CONN_PER_ROOM` | `20` | 单个房间同时在线上限 |
| `MAX_CONN_TOTAL` | `300` | 全站同时在线上限 |
| `MAX_MESSAGE_BYTES` | `1048576` | 单条消息上限（超过直接断开） |
| `MAX_ROOM_BYTES` | `4194304` | 单个房间数据上限；超过后该房间只读 |
| `MAX_REPLAY_BYTES` | `67108864` | 单个回放上传上限。调大时还要同步修改内外两层 nginx 的 `client_max_body_size` |
| `ROOM_TTL_DAYS` | `30` | 多少天没人进的房间自动删除（启动时和每天检查一次） |

改完 `docker compose up -d` 生效。

## 8. 日常运维

- **状态**：`curl -s http://127.0.0.1:8080/ws/health` → `activeRooms`（内存里的）、`storedRooms`（磁盘上的）、`connections`（在线连接数）。
- **日志**：`docker compose logs -f sync`（房间超限、出错会记录；日志里只有 roomId，没有密钥）；`docker compose logs -f web` 是 nginx 访问日志。sync 的日志限制在 3×10 MB。
- **备份**：只需备份 `data/`。文件是原子写入（先写 `.tmp` 再改名），直接 `tar` / `rsync` 运行中的目录即可，比如每天：
  ```bash
  tar -czf /var/backups/ba-sandbox-data-$(date +%F).tar.gz -C /srv/ba-sandbox data
  ```
  恢复：停 `sync`，把文件放回 `data/`（属主 1000:1000），再启动。
- **删掉某个房间**：停 `sync` 或等它从内存卸载（房间没人 60 秒后），删除 `data/<roomId>.ydoc`。
- **重启**：`docker compose restart`。`sync` 收到停止信号时会先把未保存的改动写盘；改动本来也会在 2 秒内落盘。

## 9. 更新到新版本

```bash
tar -xzf ba-sandbox-新版本.tar.gz -C /tmp
cd /srv/ba-sandbox
rsync -a --delete /tmp/ba-sandbox-新版本/site/ site/
rsync -a /tmp/ba-sandbox-新版本/server/ server/
cp /tmp/ba-sandbox-新版本/{docker-compose.yml,nginx.conf,.env.example,DEPLOY.md,VERSION} .
docker compose up -d --build
```

- 不要动 `data/`、`.env`、`htpasswd`。
- 如果之前改过 `docker-compose.yml` 或 `nginx.conf`（比如打开了 Basic Auth），覆盖前先 `diff`，把自己的改动合回去。
- 更新挂载的 nginx.conf 后执行 `docker compose up -d --force-recreate web`，让容器读取新配置。
- 首页和数据清单每次校验。地图、单位库和模型按内容生成版本号。共享回放使用私有缓存，每次进房由同步服务校验权限和文件，内容相同可返回 304。

开发机上也有 `scripts/deploy.sh`（`DEPLOY_HOST=… DEPLOY_DIR=…`）可以直接 rsync 到 VPS，目录布局和发布包一样。

## 10. 安全说明

- 房间链接形如 `https://站点/#black-coast;room=<32 位密钥>`。密钥在 `#` 后面，浏览器不会把它放进 HTTP 请求；连接同步服务时，密钥放在 WebSocket 子协议头里，服务器校验 `sha256(密钥)` 的前 32 位是否等于网址里的 roomId。**访问日志里只会出现 roomId，拿到 roomId 也进不了房间**。不过子协议头在网关的调试日志里可能被记录，不要对 `/ws/` 开请求头级别的日志。
- 拿到房间链接的人都能读写这个房间，没有更细的权限。
- `sync` 不对外开端口，只通过 `web` 的 `/ws/` 访问；容器以非 root 用户运行。
- 防滥用靠第 7 节的限额。需要更严时可以在网关上对 `/ws/` 限速（每 IP 并发连接数），或者整站加 Basic Auth。

## 11. 常见问题

| 现象 | 原因 / 处理 |
| --- | --- |
| 房间已连接但没有回放 | 看“回放未同步”提示。下载中断自动重试一次，之后可点“重新同步”。过期文件需重新上传。用浏览器网络面板检查 /ws/replays/ 请求的状态码，避免分享带房间密钥的请求头 |
| 仅本机，文件超过上传上限 | 逐层检查网关、web 和 sync 的上传限制，默认 64 MiB。上传失败不会改变房间播放进度 |
| 房间一直"连接中…" | 网关没转发 WebSocket（缺 `Upgrade`/`Connection` 头），或 `/ws/` 被网关的认证拦了。先在 VPS 上测 `curl http://127.0.0.1:8080/ws/health`，通了就是网关的问题 |
| 连上后过一会儿断开、重连 | 网关读超时太短（默认 60 s），把 `/ws/` 的 `proxy_read_timeout` 调到 3600s；服务器每 30 s 发一次心跳 |
| `sync` 不停重启，日志 `EACCES` | `data/` 不归 1000:1000，`sudo chown -R 1000:1000 data` |
| `web` 起不来，日志 `host not found in upstream "sync"` | `sync` 没起来（看 `docker compose logs sync`），或者只单独启动了 `web` |
| 地图 / 模型加载失败，`.glb` 被当成下载 | 别在 `nginx.conf` 里加全局 `types {}` 块；`.json`、`.png` 的 `Content-Type` 应是正常的 |
| 新建房间提示失败 / 403 | 403 = 密钥和 roomId 对不上（链接被截断）；503 = 触发了限额，看 `sync` 日志 |
| 单位图标是空白的 | `site/game/labels/` 不全：`index.json` 在但图片缺失或 404。用发布包里的 `site/` 整个覆盖（`rsync -a --delete`） |
| 单位图标是北约军标而不是游戏兵牌 | 没有 `site/game/labels/`，多半是从 git 仓库构建的站点；改用发布包 |
| 网页一片空白 | 浏览器不支持 WebGL 2 或被禁用；换浏览器或开硬件加速 |
