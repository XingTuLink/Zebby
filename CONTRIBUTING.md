# 贡献指南

感谢你愿意为 Zebby 做贡献。无论是报告问题、补充文档、提交代码还是分享使用场景，都有帮助。

## 开始之前

- 小改动（错别字、文档、明显的 bug 修复）可以直接提 Pull Request。
- 较大的功能或行为变更，请先开 Issue 说明使用场景、方案与影响范围，避免方向不一致造成返工。
- 安全漏洞请不要公开提交 Issue，报告方式见 [SECURITY.md](SECURITY.md)。

## 开发环境

前置：

- Node.js 24+
- pnpm 12.9.1+
- Bun 1.4.2+

```bash
pnpm install
pnpm dev:server   # 后端，默认 http://127.0.0.1:45321
pnpm dev:web      # 前端，默认 http://127.0.0.1:5173
```

桌面端需要 Rust（MSVC 工具链）与 Tauri 2 依赖：

```bash
pnpm dev:desktop
```

## 提交前检查

请在本地确保以下命令通过：

```bash
pnpm typecheck
pnpm test
```

如果在本地遇到测试文件之间相互干扰（偶发的数据库已关闭报错），可以改用 `pnpm test:isolated`，它会逐个文件独立进程运行。

涉及界面改动时，建议同时运行 `pnpm build` 验证生产构建。

## 代码约定

- 使用 TypeScript，避免无必要的 `any`；跨包类型优先放在 `packages/shared`。
- 服务端接口输入需做 schema 校验，错误信息使用稳定的错误 key。
- 用户可见文案同时补充 `apps/web/src/i18n/zh-CN.ts` 与 `en-US.ts`。
- 界面改动请保持现有设计语言：主题色、圆角、间距与暗黑模式一致。
- 不要提交密钥、真实用户数据、生产数据库或内部规划文档；`.env`、`data/`、`doc/`、`specs/` 已在 `.gitignore` 中忽略。

## 提交信息

建议使用简洁的 Conventional Commits 风格：

```text
feat: 支持从供应商动态拉取模型列表
fix: 修复部门操作按钮被裁切
docs: 补充英文 README
chore: 升级依赖
```

## Pull Request

PR 描述请包含：

- 改动目的与背景；
- 主要改动点；
- 验证方式（命令、手动操作路径、截图）；
- 是否涉及数据库迁移、配置变更或兼容性影响。

提交前请尽量保持改动聚焦，一个 PR 只做一件事。维护者可能会请求调整，感谢理解。

## Issue

- Bug 报告请附版本、部署形态、复现步骤与脱敏后的日志。
- 功能建议请说明真实场景与期望结果，而不仅是实现方式。
- 使用问题可以先查看 [README.md](README.md) 与 [FEATURES.md](FEATURES.md)。

## 许可证

你提交的贡献默认按 [Apache License 2.0](LICENSE) 授权。
