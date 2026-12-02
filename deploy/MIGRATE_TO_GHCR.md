# 断箭沙盘（ba-sandbox）迁移至 GHCR 自动构建 + GitOps 指南

> 2026-12-02 备忘。目前 `ba-sandbox` 的线上运行配置已迁入 `meta-infra` 的 [`hosts/hetzner/ba-sandbox/compose.yaml`](../../../meta-infra/hosts/hetzner/ba-sandbox/compose.yaml)，由 Hetzner 上的 `doco-cd` 接管容器生命周期。

## 当前过渡态（怎么先继续跑）

目前 `doco-cd` 沿用原有的发布包资产：
- 前端静态目录挂载宿主机 `/opt/docker/ba-sandbox/site:/usr/share/nginx/html:ro`（含不进 Git 的 `game/` 游戏标牌）；
- 同步后端沿用 Hetzner 本地镜像 `ba-sandbox-sync:latest`（`pull_policy: never`）；
- 房间数据存放在原有命名卷 `ba_sandbox_data`。

因此**在完成下面改造前，仍需按 `deploy/DEPLOY.md` 的 `./scripts/package.sh` + `scp` 更新线上代码**。

---

## 目标形态：推代码 → 自动构建 GHCR 镜像 → Hetzner 自动上线

等你开始下一轮功能改进时，只需一次性做下面 **4 步**，之后在当前仓库 `git push` 就能自动出镜像、由 `meta-infra` / `doco-cd` 接管部署，彻底告别 `package.sh` 和 `scp`：

### 1. 给前端补一个 `Dockerfile.web`
在仓库根目录新增 `Dockerfile.web`（参考 `novelai-proxy-hub/Dockerfile` 的多阶段构建）：
```dockerfile
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . ./
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
# robots.txt（若需禁止收录，可直接 COPY 进 /usr/share/nginx/html/robots.txt）
```
> 注意：`public/game/`（游戏标牌）不进 Git，因此构建出的前端镜像里不包含 `game/` 目录，上线时通过宿主机只读目录单独挂载进去。

### 2. 加一个 GitHub Actions 自动推送两个 GHCR 镜像
新增 `.github/workflows/docker-publish.yml`，在推送 `main`（或打 `v*` tag）时自动构建并推送：
- `ghcr.io/exusiaiwei/ba-sandbox-web:latest`（使用 `Dockerfile.web`）
- `ghcr.io/exusiaiwei/ba-sandbox-sync:latest`（使用 `server/Dockerfile`）

平台按需构建 `linux/amd64`（若未来可能迁 Oracle ARM64，可填 `linux/amd64,linux/arm64`）。

### 3. 把不进 Git 的游戏标牌固定到宿主机独立目录（一次性）
在 Hetzner 上把当前标牌目录挪到一个干净、不会随发布包删掉的稳定路径（例如 `/srv/ba-sandbox/game`）：
```bash
ssh Hetzner 'sudo install -d -o exusiai -g exusiai /srv/ba-sandbox && cp -a /opt/docker/ba-sandbox/site/game /srv/ba-sandbox/game'
```
后续只有新增游戏标牌时才需要 `rsync` 一次 `public/game/` 到 `/srv/ba-sandbox/game/`。

### 4. 更新 `meta-infra/hosts/hetzner/ba-sandbox/compose.yaml`
把两个服务的 `image` 切到 GHCR，并只挂载标牌子目录（去掉 `pull_policy: never` 和旧 `site` 挂载）：
```yaml
services:
  web:
    image: ghcr.io/exusiaiwei/ba-sandbox-web:latest
    container_name: ba-sandbox-web
    restart: unless-stopped
    volumes:
      - /srv/ba-sandbox/game:/usr/share/nginx/html/game:ro
    depends_on:
      - sync
    networks:
      - default
      - edge   # 切完 Caddy 后为 edge（切换前为 npm_proxy）

  sync:
    image: ghcr.io/exusiaiwei/ba-sandbox-sync:latest
    container_name: ba-sandbox-sync
    restart: unless-stopped
    # 其余环境变量与 ba_sandbox_data 卷保持不变
```

> **提示**：`doco-cd` 仅在 `meta-infra` 仓库有新提交（或镜像 tag/digest 变更）时触发拉取更新。如果想做到推送 `broken_arrow/sandbox` 后全自动触发上线，建议采用两种方式之一：
> 1. **最稳（推荐）**：GitHub Actions 推送镜像带 `sha-xxxxxx` 标签，并顺手更新 `meta-infra` 里的镜像 tag（或手动改一行 tag 推送）；
> 2. **最省事**：沿用 `:latest`，改完代码推完镜像后由 Renovate 或在 Hetzner 轻触 `doco-cd` 拉取即可。
