# Zebby（泽比）

多模型评审室：把几个大模型拉进同一张桌子，由人主持讨论、随时插话与中止。适合技术方案评审、决策讨论这类「需要几个不同视角互相挑刺」的场景。

当前版本：`0.6.1`

## 三种交付形态

| 形态 | 适用场景 | 产物 |
|---|---|---|
| Windows 安装包 | 个人电脑，双击安装 | `Zebby_<版本>_x64-setup.exe` |
| Windows 绿色包 | 解压即用，不写注册表 | `zebby-windows-x64.zip` |
| Docker | Linux 服务器私有化部署 | 本仓库的 `Dockerfile` / `docker-compose.yml` |

安装包与绿色包在发行版页面下载；Docker 部署见下。

桌面版的数据保存在用户目录（`%APPDATA%\com.zebby.desktop`），升级或覆盖安装只替换程序文件，不会清除已有房间、消息与工作区文件。

## Docker 三步启动

前置：Docker Engine 24+（含 Compose v2），`linux/amd64`。

```bash
cp .env.example .env                 # 需要改端口、时区时编辑 .env
docker compose up -d --build         # 首次构建镜像并启动
```

打开 `http://<服务器地址>:45321`，按页面提示完成首次管理员设置，然后即可新建房间。

常用操作：

```bash
docker compose ps                    # 状态，healthy 表示服务正常
docker compose logs -f zebby         # 跟踪日志
docker compose restart               # 重启
docker compose down                  # 停止并删除容器（数据卷保留）
```

`.env` 中可调项：`ZEBBY_HOST_PORT`（宿主端口，默认 45321）、`ZEBBY_BIND`（默认 `0.0.0.0`，局域网可访；只允许本机访问改为 `127.0.0.1`）、`TZ`、`ZEBBY_COOKIE_SECURE`。

## 数据与备份

容器内所有持久化数据都在命名卷 `zebby-data` 的 `/data` 下：

| 路径 | 内容 |
|---|---|
| `/data/meet.db` | SQLite 主库（含账号、房间、消息、配置） |
| `/data/config/master.key` | 模型 API key 的加密主密钥 |
| `/data/files` | 头像与房间文档 |
| `/data/backups` | 迁移前自动生成的整库备份 |

**`master.key` 必须与数据库一起备份**，单独拿走数据库无法解开已存的 API key。

备份（先停服，保证 WAL 已合并）：

```bash
docker compose stop zebby
docker run --rm -v zebby-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/zebby-data-$(date +%F).tar.gz -C /data .
docker compose start zebby
```

恢复（目标卷必须是空的）：

```bash
docker compose down
docker volume rm zebby_zebby-data        # 实际名称用 docker volume ls 确认
docker volume create zebby_zebby-data
docker run --rm -v zebby_zebby-data:/data -v "$PWD":/backup alpine \
  sh -c "tar xzf /backup/zebby-data-<日期>.tar.gz -C /data && chown -R 10001:10001 /data"
docker compose up -d
```

卷名默认是 `zebby_zebby-data`（Compose 项目名取目录名并转小写）；恢复时必须把属主改回 `10001:10001`，否则容器内用户无法写入。

## 升级

Docker：

1. 按上面的方式备份数据；
2. 拉取新代码，改 `.env` 里的 `ZEBBY_VERSION`；
3. `docker compose up -d --build`。

桌面版：运行新版安装包覆盖安装即可；数据在用户目录，不受影响。

数据库迁移在启动时自动执行，迁移前会先把整库复制到 `/data/backups`。迁移只进不退，回滚必须同时恢复数据快照和旧镜像。

## HTTPS（可选）

有域名且已解析到本机：

```bash
# .env 中设置 ZEBBY_DOMAIN 与 ZEBBY_COOKIE_SECURE=1
docker compose -f docker-compose.yml -f deploy/docker-compose.https.yml up -d
```

Caddy 自动申请并续期证书，同时透传 WebSocket。反向代理会把 `zebby` 的端口收回宿主机回环，外部只经 80/443 进入。

只有局域网、没有域名时，改 `deploy/Caddyfile` 使用注释里的 `tls internal` 写法，浏览器需信任 Caddy 自签根证书。

## 离线交付

在联网机器上导出镜像：

```bash
docker save zebby:0.6.1 -o zebby-0.6.1.tar
```

拷到目标服务器后导入并启动（镜像已存在时 Compose 不会重新构建）：

```bash
docker load -i zebby-0.6.1.tar
docker compose up -d --no-build
```

## 注意事项

- SQLite 单实例：只跑一个副本，不要 `--scale`，不要把数据卷放在 NFS/SMB 上。
- 桌面版与绿色包默认监听 `0.0.0.0`，以便手机扫码进桌；只想本机访问可设 `ZEBBY_HOST=127.0.0.1`。首次开放局域网时需在 Windows 防火墙中允许本程序，否则外部设备连不上。
- 停止容器会中断正在进行的流式生成；停止宽限期 30 秒用于收尾。
- 默认只发布 `linux/amd64` 镜像。
- 对外暴露到公网时建议加 HTTPS 覆盖文件，并只开放 80/443。

## 开发

需要 Node 24、pnpm 12.9.1、Bun 1.4.2：

```bash
pnpm install
pnpm dev:server      # 后端，默认 http://127.0.0.1:45321
pnpm dev:web         # 前端，默认 http://localhost:5173
pnpm typecheck
bun test
```
