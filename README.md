# CloudSite 软件资源库

[浏览软件库](https://cloud.netioi.com/) · [历史镜像](https://github.com/users/nathanxiangang-web/packages/container/package/cloudsite) · [Apache-2.0](LICENSE)

CloudSite 把 OpenList 目录整理成可搜索、可分享的软件库。访客可以直接下载、复制八位短链接，或点击名称查看版本和文件信息。应用只处理目录和跳转，不转发文件正文。

**首次打开站点，用管理密码登录即可连接 OpenList。** 完成后首页只显示软件库，之后访问 `/admin` →「网盘设置」修改。新安装默认只收录软件包、压缩包和镜像，新文件需手动上架。

## 从源码启动

使用 Linux、Docker 和支持 `env_file.format: raw` 的 Docker Compose。以下命令在本版本源码的 `deploy/` 目录执行。历史镜像 `1.1.0` 不含网页引导，请使用当前源码构建。

### 本机试用

```sh
sudo install -d -m 700 -o 1000 -g 1000 state
(umask 077 && set -C && sed "s/^ADMIN_PASSWORD=$/ADMIN_PASSWORD=$(openssl rand -hex 24)/" .env.example > .env)
sudo docker compose up -d --build
```

第二条命令只在新安装时执行，使用 OpenSSL 生成管理密码并防止覆盖已有配置。在服务器私密终端查看 `deploy/.env` 中的 `ADMIN_PASSWORD`。站点仅监听 [127.0.0.1:8787](http://127.0.0.1:8787/)。若服务运行在远端，在本机执行 `ssh -NT -L 127.0.0.1:8787:127.0.0.1:8787 user@server` 后打开同一地址。

### 已有 Traefik 的 HTTPS 站点

使用独立的部署目录。脚本需要 Python 3.9+，只询问域名和共享网络名，自动生成管理密码。也可传入两个参数，如 `sudo python3 configure-traefik.py https://cloud.example.com proxy-network`。旧版第三个用户名参数已移至网页。

```sh
sudo python3 configure-traefik.py
sudo docker compose -f compose.traefik.yml up -d --build --wait
```

把路由合并到已有的 Traefik 动态配置中。按实际域名、入口和证书解析器修改，确保应用和 Traefik 在同一个 Docker 网络内，网关覆盖客户端传入的 `X-Real-IP`。

```yaml
http:
  routers:
    cloudsite:
      rule: Host(`cloud.example.com`)
      entryPoints: [websecure]
      service: cloudsite
      tls: {certResolver: public}
  services:
    cloudsite:
      loadBalancer:
        servers:
          - url: http://cloudsite-software-hub:8787
```

## 首次连接和后续修改

1. 打开首页，用独立的管理密码登录。输入 OpenList 的 HTTPS 地址、账号、密码，点击「检查连接」。可直接填域名，站点会补齐 HTTPS。账号需要有列目录和下载权限。检查不会保存配置。
2. 选择账号根目录或其中一个子目录。默认识别账号根路径。需要指定深层目录时，在上一步「高级设置」填写登录后可见的路径，如 `/软件`。只有自动识别失败时才需要填写账号实际根路径。
3. 确认收录范围，点击「保存并同步」。可仅收录软件、排除 Markdown 或收录全部文件。开启自动上架前先确认所有匹配文件均可公开。文件扩展名只用于筛选，无法判断内容是否安全或是否有分发许可。
4. 在「资源管理」中编辑名称、分类、版本和说明。手动审核时勾选「上架到软件库」并保存。下架会同时关闭站内详情、分享和下载入口，已签发的外部下载地址可能仍可使用。

在「网盘设置」中，同一站点和账号的密码可以留空。更换站点或账号时必须重新输入密码。换源时先完整扫描新目录，成功后才切换，失败保留原软件库。切回原映射可复用未变化文件的编辑记录和短码。同一目录只改设置无需重建容器，更改收录或上架规则后执行同步。手动下架的文件不会因再次同步自动上架。

## 日常使用

| 操作 | 行为 |
| --- | --- |
| 搜索 | Ctrl / ⌘ + K 聚焦搜索。支持分类、名称、版本、文件名、介绍、常用别名和轻微英文拼写错误。Esc 清空关键词。返回列表时保留筛选、页码和位置。 |
| 下载与分享 | 软件卡片底部可直接下载或复制短链接。一般网盘跳转到已配置站点的签名 `/d/` 链接，兼容的 115 路径可直达 CDN。分享请使用本站 `/s/<八位短码>`。 |
| 同步 | 快速同步默认复用 10 分钟内的空目录记录。空目录刚新增文件时用「全量复核」。两者都尊重 OpenList 自身缓存。同步过程中刷新后台可继续看进度。 |
| 登录与限流 | 令牌只驻留在内存，过期后自动续登。开启下载限流时，每个访客 IP 在滚动 60 秒内共享 3 次下载额度。超额返回 429 和 `Retry-After`。 |

## 升级、数据和故障排查

- 升级前备份并保留原 `.env`、`private/` 和整个 `state/`。不要用示例覆盖。使用旧镜像的实例应先移除 `CLOUDSITE_IMAGE` 的历史版本固定值，再从源码构建。旧 Traefik 部署使用 `private/openlist-login.json` 时先重跑两参数配置脚本，让容器能读取改为整目录挂载的凭据。
- 已有账号文件和令牌配置仍可读取，后台保存后优先使用 `state/openlist-settings.json`。旧版登录文件迁移到同一账号和目录时继续使用原索引。旧令牌没有账号信息，改用账号登录时会建立独立索引。
- `state/` 由 UID/GID 1000 持有，权限为 0700，包含索引、下架记录、分享码和限流数据。账号文件为 0600，含可用于登录的密码摘要，应按密码保护。不要提交这些文件、令牌或签名地址。单实例运行，不要让多个写入进程共用状态目录。
- `curl -fsS http://127.0.0.1:8787/api/admin/session` 在本机模式未登录时返回 `{"authenticated":false}`。Traefik 模式改用实际 HTTPS 域名。同步故障时检查 `docker compose logs --tail 80 software-hub`，使用 Traefik 时加 `-f compose.traefik.yml`。站内 302 只说明已经跳转，最终存储返回 200 或 206 才能确认文件可读。
- 原有私网 Nginx 入口仍支持 `configure-lan.py` 和 `compose.lan.yml`。仅在受信任的私网使用，管理操作请优先经 HTTPS 或 SSH 隧道完成。

## 开发与发布

使用 Linux 和 Node.js 22.24 或兼容版本，在仓库根目录执行以下命令。测试使用临时目录和模拟上游，无需真实账号。

```sh
npm test
python3 -B -m unittest discover -s test -p 'test*.py'
```

维护者可在 [Publish CloudSite image](.github/workflows/publish-image.yml) 手动构建或校验预构建的 Linux amd64 镜像。工作流通过容器测试后发布完整版本、次版本和 `latest` 标签。已发布的 [v1.1.0 离线镜像](https://github.com/nathanxiangang-web/cloudsite/releases/tag/v1.1.0) 仅适用于旧版部署。
