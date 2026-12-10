<p align="center">
  <img src="apps/web/src/assets/logo/logo.png" alt="Zebby" width="96" />
</p>

<h1 align="center">Zebby（泽比）</h1>

<p align="center">把几个大模型拉进同一张桌子，由人主持讨论、随时插话与中止。</p>

<p align="center">
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-0.6.2-green.svg">
</p>

<p align="center">简体中文 | <a href="README.en.md">English</a></p>

<p align="center">如果这个项目对你有用，欢迎点个 <a href="https://github.com/XingTuLink/Zebby">Star</a> 支持一下。</p>

## 这是什么

Zebby 是一个开箱即用的**多模型评审室**。你建一个房间，把不同的模型（分身）拉上桌，它们围绕同一份材料各自发言、互相质疑，你作为主持人可以随时插话、中止、要求收敛，最后把结论落成决策卡与会议纪要。

它适合技术方案评审、产品决策讨论、文档交叉校对这类「需要几个不同视角互相挑刺」的场景，也可以当作本地优先的 AI 工作台使用：文档解析与检索、工作区文件读写、定时任务、语音输入输出都在同一个房间里完成。

房间里也可以有真人。发一条邀请链接，同事、客户或外部评审人就能进场，和分身共享同一条时间线、同一份工作区、同一批在席分身——AI 不再只服务一个人，而是把整桌人的上下文接在一起。

## 功能特性

- **多模型同席**：同一房间内多个分身并行发言，支持闲聊隔离与 `auto / debate / split` 三种协作编排。
- **真人与分身同席**：一条邀请链接把同事拉进同一个房间，共享完整上下文、工作区文件与在席分身；真人可 @ 点名、插话、收回席位，分身会接住真人的发言继续推进。
- **人主持会议**：随时插话、点名、中止；会议可产出决策卡与纪要，并支持导出 Markdown / PDF / DOCX。
- **模型配置中心**：LLM / ASR / TTS / 图像 / 视频五类配置统一管理；内置 20+ 家供应商预设，选中后自动带出地址与协议，支持动态拉取模型列表、供应商图标与密钥加密存储。
- **文档与检索**：上传文档后解析、切块、向量化，分身回答时可引用原文；房间工作区支持文件树管理、在线预览与编辑，也能让 AI 生成文档后确认落盘。
- **技能（Skills）**：用 `SKILL.md` 描述「怎么做」，支持常驻注入与按需加载，可导入、归档、绑定到分身。
- **MCP 与工具调用**：接入 MCP 服务器，原生 function calling 优先、文本围栏兜底；命令执行、文件操作等工具受房间开关与权限约束。
- **沙箱与富文本**：代码在受限沙箱内执行，命令与写入边界受房间权限约束；消息原生渲染 Markdown 表格、Mermaid 流程图、chart 图表与沙箱 HTML 预览。
- **定时任务**：按 cron 在房间内定时执行任务，可配置执行人、审阅方式、补跑策略与产出要求，报告落盘并上墙。
- **成本治理**：房间预算、prompt 缓存命中记录与成本看板，让 token 与费用可见、可控。
- **语音与互动**：语音转写与语音合成模型可插拔，支持扔番茄等轻量互动。
- **管理与隔离**：账号、部门树（拖拽排序、逐级新增）、角色、房间可见性、邀请链接、房间密码；管理后台集中配置。
- **三种交付形态**：Windows 安装包、Windows 绿色包、Docker 私有化部署。

完整的功能说明与更多截图见 [FEATURES.md](FEATURES.md)。

## 界面

| 房间主界面 | 会议模式与决策卡 |
|---|---|
| ![房间主界面](assets/screenshots/workspace.png) | ![会议模式与决策卡](assets/screenshots/meeting-decision-card.png) |

| 模型配置 | 技能库 |
|---|---|
| ![模型配置](assets/screenshots/model-config.png) | ![技能库](assets/screenshots/skills.png) |

更多截图（新建分身、外部连接器、定时任务、成本看板、账号管理、主题切换、互动）见 [FEATURES.md](FEATURES.md)。

## 三种交付形态

| 形态 | 适用场景 | 产物 |
|---|---|---|
| Windows 安装包 | 个人电脑，双击安装 | `Zebby_<版本>_x64-setup.exe` |
| Windows 绿色包 | 解压即用，不写注册表 | `zebby-windows-x64.zip` |
| Docker | Linux 服务器私有化部署 | 本仓库的 `Dockerfile` / `docker-compose.yml` |

安装包与绿色包在[发行版页面](https://github.com/XingTuLink/Zebby/releases)下载；Docker 部署见下。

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
docker save zebby:0.6.2 -o zebby-0.6.2.tar
```

拷到目标服务器后导入并启动（镜像已存在时 Compose 不会重新构建）：

```bash
docker load -i zebby-0.6.2.tar
docker compose up -d --no-build
```

## 注意事项

- SQLite 单实例：只跑一个副本，不要 `--scale`，不要把数据卷放在 NFS/SMB 上。
- 桌面版与绿色包默认监听 `0.0.0.0`，以便手机扫码进桌；只想本机访问可设 `ZEBBY_HOST=127.0.0.1`。首次开放局域网时需在 Windows 防火墙中允许本程序，否则外部设备连不上。
- 停止容器会中断正在进行的流式生成；停止宽限期 30 秒用于收尾。
- 默认只发布 `linux/amd64` 镜像。
- 对外暴露到公网时建议加 HTTPS 覆盖文件，并只开放 80/443。

## 本地开发

前置：Node.js 24+、pnpm 12+、Bun 1.4+。

```bash
pnpm install
pnpm dev:server      # 后端，默认 http://127.0.0.1:45321
pnpm dev:web         # 前端，默认 http://127.0.0.1:5173
pnpm dev:desktop     # 构建 sidecar 后启动桌面壳
pnpm typecheck       # 全仓 TypeScript 类型检查
pnpm test            # 单元与接口测试
```

### 打包 Windows 安装包

桌面端使用 Tauri 2，打包前需要安装 Rust（MSVC 工具链）：

```bash
pnpm build:desktop
```

产物为 `apps/desktop/src-tauri/target/release/bundle/nsis/Zebby_<版本>_x64-setup.exe`，双击即进入安装向导。安装包已内置服务端 sidecar 与前端资源；运行依赖系统 WebView2（Windows 10/11 通常已自带，缺失时按安装器提示安装）。

### 打包 Windows 绿色包

```bash
pnpm build              # 构建前端
bun run build:exe:win   # 编译单文件服务端，产出到 release/
```

`release/` 下会生成 `zebby-server.exe`、`web/dist/`、`migrations/` 与 `start-zebby.cmd`；将 `release/` 整个目录压缩为 `zebby-windows-x64.zip` 即为绿色包，解压后双击 `start-zebby.cmd` 启动，首次运行在同级自动生成 `data/`。

## 安全

- 模型 API Key 使用主密钥加密存储，日志、提案与工具记录中统一脱敏；
- 请在可信网络内运行，对外开放时建议配合 HTTPS 反代并设置 `ZEBBY_COOKIE_SECURE=1`；
- 漏洞请勿公开提交 Issue，报告方式见 [SECURITY.md](SECURITY.md)。

## 贡献

欢迎 Issue 与 Pull Request。提交代码前请确保：

```bash
pnpm typecheck
pnpm test
```

均通过；请尽量保持改动聚焦，并在 PR 描述中说明动机与影响范围。对于较大的功能或行为变更，建议先开 Issue 讨论。

## 支持项目

如果 Zebby 对你有帮助，欢迎在 GitHub 点个 Star：[XingTuLink/Zebby](https://github.com/XingTuLink/Zebby)。Star 不会改变功能，但能让更多人看到它。

## 许可证

本项目以 [Apache License 2.0](LICENSE) 发布。你提交的贡献默认按同一许可证授权。

## 致谢

- 房间内的分身头像（`apps/web/src/assets/avatars/`）由开源项目 [ipaslogo.com](https://ipaslogo.com/) 提供的头像生成能力生成，在此致谢；Zebby 品牌斑马 logo（`apps/web/src/assets/logo/`）为项目自有素材。
- 模型供应商图标来自 [react-icons](https://github.com/react-icons/react-icons) 收录的品牌图标集，遵循其各自许可证；图标库未收录的供应商以品牌色字母标识。
- 提示音等音效（`apps/web/public/sounds/`）由项目作者使用 Python 脚本自行合成，随本项目一同以 Apache-2.0 授权。
- 字体：仓库不包含任何字体文件。PDF 导出使用运行环境自带的中文字体（Windows / macOS 系统字体，或 Linux 上的文泉驿、Noto 等）；Docker 镜像可选择安装 `fonts-wqy-microhei`。前端公式渲染的 KaTeX 字体随 `katex` 依赖分发，遵循其自身许可证（MIT）。
- 感谢所有第三方开源依赖的作者。
