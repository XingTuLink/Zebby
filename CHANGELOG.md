# 变更日志

本项目的版本号遵循语义化版本，变更记录参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

更早版本的变更未系统整理，可从 Git 提交历史查看。

## [Unreleased]

## [0.6.2] - 2026-12-10

### Added

- 模型配置支持 20+ 家供应商预设，选中后自动带出接口地址与协议，并显示供应商图标。
- 模型配置支持从供应商动态拉取可用模型列表，失败时保留手动填写入口。
- 部门树支持逐级新增下级部门，同级节点支持拖拽排序。
- 定时任务支持主持人手动创建，并重构任务面板：执行人、审阅方式、补跑策略与产出要求更易配置。
- 新增 `FEATURES.md` 功能说明文档与界面截图。
- 补齐 `CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`CHANGELOG.md`、Issue/PR 模板与 GitHub Actions CI。
- 新增第三方依赖许可清单 `THIRD-PARTY-NOTICES.md`。

### Changed

- 账号创建与编辑合并角色选择，内置「管理员」角色统一控制组织管理权限。
- 模型配置弹窗加宽，协议、接口地址、价格、上下文等高级项折叠展示。
- 许可证由 AGPL-3.0 切换为 Apache-2.0，同步 NOTICE、SECURITY 与安装协议。
- README 定稿，补充功能特性、界面截图与 Star 引导。

### Fixed

- 修复部门行操作按钮超出操作列导致删除图标被裁切的问题。
