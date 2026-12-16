# CloudSite 软件资源库

[浏览软件库](https://cloud.netioi.com/) · [容器镜像](https://github.com/users/nathanxiangang-web/packages/container/package/cloudsite) · [Apache-2.0](LICENSE)

CloudSite 把 OpenList 上的软件目录整理成可搜索、可分享的资源库。访客可以按分类、版本或文件名查找软件，从详情页获取八位短链接。下载时，CloudSite 校验资源并返回 302，浏览器直接从 115 CDN 获取文件。应用服务器只处理目录和跳转请求。

## 日常使用

| 操作 | 说明 |
| --- | --- |
| 查找软件 | 首页支持本地搜索、分类筛选和按时间、名称、大小排序。点开详情后可用浏览器后退或“返回软件库”回到原来的页码和位置。 |
| 立即下载 | 详情页和分享页都可以直接下载。文件由 115 CDN 传输，进度可在浏览器下载列表中查看。 |
| 分享资源 | 详情页的“分享”生成 `/s/<八位短码>`。下架后，原分享页和下载入口同时失效。 |
| 快速同步 | 从后台递归读取软件目录，默认复用 10 分钟以内的空目录记录。 |
| 全量复核 | 跳过 CloudSite 的空目录缓存，适合刚向空目录添加文件的情况。OpenList 自身的缓存仍然生效。 |
| 管理条目 | 可以编辑名称、分类、版本与说明。手动下架的条目不会因再次同步自动上架。 |

默认开启自动上架。上线前请确认软件目录内的文件均可公开分发。需要逐项审核时，在首次同步前设置 `CLOUDSITE_AUTO_PUBLISH=false` 并重新创建容器。

## 获取 Docker 镜像

GitHub Container Registry 提供 `linux/amd64` 镜像。生产环境可指定版本，`latest` 指向最近一次发布的镜像。

```sh
docker pull ghcr.io/nathanxiangang-web/cloudsite:1.1.0
```

镜像只包含应用和前端静态文件。OpenList 凭据、后台密码和软件目录需要在部署时配置。维护者可以在 GitHub Actions 中手动运行 [Publish CloudSite image](https://github.com/nathanxiangang-web/cloudsite/actions/workflows/publish-image.yml)。默认从 `main` 构建。发布预构建镜像时，请先将 `cloudsite-<版本>-linux-amd64.tar.gz` 作为 `v<版本>` 的 Release 附件上传，再在工作流的 `archive_sha256` 输入构建机计算的 SHA-256。工作流会校验附件、架构、来源、版本和提交号。在镜像中运行测试通过后，发布完整版本、次版本和 `latest` 三个标签。

也可以从 [v1.1.0 发布页](https://github.com/nathanxiangang-web/cloudsite/releases/tag/v1.1.0) 下载离线镜像和 `SHA256SUMS`。将两者放到同一目录，执行以下命令校验并导入。

```sh
sha256sum -c SHA256SUMS
docker load -i cloudsite-1.1.0-linux-amd64.tar.gz
```

## 部署到已有 Traefik

生产配置只运行一个 Node.js 容器。Traefik 负责 HTTPS，通过共享 Docker 网络访问 `cloudsite-software-hub:8787`。应用不向宿主机发布端口，目录索引和分享码保存在本地，无需另外部署数据库。

### 1. 准备环境

- Linux、Docker Engine、支持 `env_file.format: raw` 的 Docker Compose v2 和 Python 3。
- 现有 Traefik 已开启文件配置提供程序，可通过共享网络内的 `traefik` 服务名访问。公网入口应覆盖客户端自带的 `X-Real-IP`。
- 当前 115 原生下载和自动登录适配 `https://pan.netioi.com`。软件根目录固定为 `/115网盘/CloudSite/软件`。使用具备目录读取和下载权限的专用 OpenList 账号。

### 2. 初始化并启动

将示例中的域名、网络名和账号替换为实际值。默认账号根目录为 `/115网盘/CloudSite`。若账号以 `/` 为根，请在初始化前将 `deploy/.env` 中的 `OPENLIST_ACCOUNT_BASE` 留空。

```sh
git clone https://github.com/nathanxiangang-web/cloudsite.git
cd cloudsite/deploy
sudo install -m 600 .env.example .env
sudo python3 configure-traefik.py https://cloud.netioi.com proxy-network your-openlist-user
echo 'CLOUDSITE_IMAGE=ghcr.io/nathanxiangang-web/cloudsite:1.1.0' | sudo tee -a .env >/dev/null
sudo docker compose -f compose.traefik.yml up -d --pull always --no-build --wait
```

如需从源码构建，跳过设置 `CLOUDSITE_IMAGE` 的步骤，改用 `sudo docker compose -f compose.traefik.yml up -d --build --wait`。已有部署请直接编辑 `.env`，避免重复添加同名配置。

脚本在终端内提示输入 OpenList 密码，验证账号能读取软件目录，再生成独立的后台密码。首次安装才需要复制 `.env.example`。更换 OpenList 密码后，重新运行配置脚本，并执行 `sudo docker compose -f compose.traefik.yml up -d --force-recreate --wait`。

### 3. 接入域名

将下面的路由和服务合并到 Traefik 已加载的动态配置中。保留其他站点的配置，入口和证书解析器名称按现有环境调整。

```yaml
http:
  routers:
    cloudsite:
      rule: Host(`cloud.netioi.com`)
      entryPoints: [websecure]
      service: cloudsite
      tls: {certResolver: public}
  services:
    cloudsite:
      loadBalancer:
        servers:
          - url: http://cloudsite-software-hub:8787
```

公开页面不显示后台入口。管理员直接访问 `/admin`，使用服务器 `deploy/.env` 中的 `ADMIN_PASSWORD` 登录，首次执行“全量复核”。大型目录可能需要数分钟。若中间代理超时，先查看同步日志和后台列表，再决定是否重试。

## 登录、限流和数据

- **页面和目录**。页面随 HTML 返回至多 256 KiB 的公开数据，超出时改用接口加载。目录在当前页面内复用，超过 60 秒后返回列表或搜索时后台刷新。管理端编辑和同步会清除服务端目录快照。只有带内容版本号的静态文件长期缓存。
- **下载准备**。打开详情或分享页时，服务端可以提前解析 115 地址。结果只保存在内存中，按访客 IP、浏览器标识和文件隔离，30 秒内可用一次。每个 IP 每分钟最多预备 6 次，全站最多同时预备 3 次。预备请求不返回地址，也不消耗下载额度。点击时仍会检查上架状态和额度。若 OpenList 已返回有效的 115 CDN 临时地址，直接使用该地址，否则沿用原生跳转。

- **OpenList 会话**。应用按需登录，令牌只保存在进程内。上游返回 401 后，应用合并并发登录请求，取得新令牌再重试一次。当前实例的令牌有效期为 48 小时，期限由上游决定。登录失败后会限制重试频率。上游不可用时，已同步的目录仍可浏览。
- **登录凭据**。`deploy/private/openlist-login.json` 保存可用于登录的摘要，务必按密码保护。该文件以只读方式挂入容器。不要提交 `.env`、`private/`、`state/`、生成的代理配置或带签名的下载地址。
- **下载额度**。每个访客 IP 在滚动 60 秒内共用 3 次站内下载请求。超额返回 429 和 `Retry-After`。只有来自 Traefik 的请求才使用其转发地址。若上一跳属于 [Cloudflare 公布的地址段](https://www.cloudflare.com/ips/)，再读取 `CF-Connecting-IP`。
- **持久化目录**。`deploy/state/` 保存资源索引、下架记录、短码映射、空目录缓存和下载计数。目录权限为 `0700`，归容器 UID/GID `1000:1000` 所有。迁移时保留整个目录，避免已有分享码失效。建议单实例运行。

## 排查与测试

在 `deploy/` 目录检查服务和最近的同步进度。

```sh
sudo docker compose -f compose.traefik.yml ps
sudo docker compose -f compose.traefik.yml logs --tail 80 software-hub
curl -fsS https://cloud.netioi.com/api/admin/session
```

未登录时，最后一条命令应返回 `{"authenticated":false}`。若下载失败，分开检查站点和 CDN。站点返回 302 表示已签发跳转，最终 CDN 返回 200 或 206 才表示文件可读。同步失败时会保留上次成功的目录。

在仓库根目录使用 Linux 和 Node.js 22.24 或兼容版本执行 `npm test`。测试使用临时目录和模拟上游，无需真实网盘凭据。也可以直接在构建后的镜像中运行测试。

```sh
docker run --rm --network none --read-only --tmpfs /tmp:mode=1777 \
  -v "$PWD/test:/opt/software-hub/test:ro" ghcr.io/nathanxiangang-web/cloudsite:1.1.0 node --test
```

<details>
<summary>局域网部署方式</summary>

原有局域网方案使用独立的 HTTP 入口，仅适合受信任的私网。在单独的部署目录中，将 `.env.example` 复制为权限 `0600` 的 `.env`，填入 `OPENLIST_TOKEN`，再根据实际私网地址执行以下命令。此模式使用手工配置的令牌，过期后需更新并重建应用容器。

```sh
sudo install -d -m 700 -o 1000 -g 1000 state
sudo python3 configure-lan.py 192.168.1.50 192.168.1.0/24
sudo docker compose -p cloudsite-software-hub -f compose.yml -f compose.private.yml up -d --build
sudo docker compose -p cloudsite-lan -f compose.lan.yml up -d
```

</details>
