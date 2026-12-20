# 本机开发

[返回项目主页](../README.md) · [架构地图](README.md) · [构建与发布](release.md)

在仓库根目录使用 Bun 1.5.0 或更高版本。测试用 `bun run test`，以便执行各工作区的 Vitest 和脚本测试。版本约束与命令见 [package.json](../package.json)。

```sh
bun install --frozen-lockfile
bun run doctor
bun run dev
```

[开发脚本](../scripts/dev.mjs)同时启动网关和 Vite。打开终端打印的完整链接。链接包含网关所有者令牌，请勿公开。给另一台设备连接时使用配对流程。

| 模式                                 | 数据目录                   | 网关端口     | Web                  |
| ------------------------------------ | -------------------------- | ------------ | -------------------- |
| 日常开发 `bun run dev`               | `~/.argonium-dev`          | 7980         | Vite 5173            |
| Git 附加工作树                       | 按工作树路径分配的独立目录 | 根据路径选取 | 相邻端口             |
| 已安装应用、`bun run argonium serve` | `~/.argonium`              | 7979         | 网关托管已构建的 Web |
| 集成测试                             | 独立临时目录               | 动态分配     | 不启动 Vite          |

开发模式不会迁移正式版的会话和设置。可用 `ARGONIUM_HOME`、`ARGONIUM_PORT`、`ARGONIUM_WEB_PORT` 覆盖开发默认值。工作树端口冲突时请显式指定空闲端口。没有可用模型时，网关提供脚本模型 `faux`，可用来观察流式回复，也能触发真实工具调用。

| 在根目录运行                             | 作用                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `bun run dev:web`、`bun run dev:gateway` | 单独启动开发页面或带文件监听的网关                                                                      |
| `bun run dev:cli pair`                   | 给当前开发网关配对。正式网关使用 `bun run argonium pair`                                                |
| `bun run doctor desktop`                 | 检查当前平台的 Tauri 工具链                                                                             |
| `bun run dev:desktop`、`bun run client`  | 启动 Tauri 开发版或纯客户端。完整版也可以用 `bun run desktop` 启动                                      |
| `bun run check`                          | 运行 Biome 检查、工作区类型检查和 `bun run test`，任一步失败立即停止                                    |
| `bun run test:integration`               | 顺序执行网关协议及重启验证和多人协作验证。可单独运行 `bun run verify` 和 `bun run verify:collaboration` |
| `bun run build`                          | 类型检查并构建 Web 到 `packages/web/dist`                                                               |
| `bun run package`                        | 打包当前平台的 Tauri 完整版，等同于 `bun run package:desktop`                                           |
| `bun run icons`                          | 从 `packages/web/public/favicon.svg` 重建各平台图标                                                     |

## 清理本地构建产物

先退出正在开发的应用并停止构建。用 `bun run clean:all --dry-run` 查看将要删除的路径。每个清理命令都支持 `--dry-run`。

- `bun run clean` 清理网页构建、临时应用、打包用运行时和原生中间文件。再次运行桌面冒烟测试前需要重建应用。
- `bun run clean:dist` 删除已知发行物，`bun run clean:cache` 清理本项目的运行时下载和编译缓存。
- `bun run clean:all` 合并上述三组。清理范围仅限仓库内[列明的路径](../scripts/clean.mjs)，不清空整个 dist 或系统缓存。

Tauri 桌面端开发另需 Rust 和系统依赖。三种发行包和验收步骤见[桌面端](desktop-tauri.md)。可选的 Relay 见[运行方式](README.md#运行方式)。项目成员权限、模型命令沙箱和人工终端的边界各不相同，多人使用前请先看[网关与执行](gateway.md#谁可以做什么)。

## 首次使用与升级

首次启动时，网关创建者先确认显示名，再从同一张卡片连接模型、打开项目，或开启 CodeMode（脚本模式）。这些都可以稍后设置。设置页和项目选择器直接修改当前网关的真实配置，返回时卡片按可选模型和已有项目显示状态。演示模型不计入已连接的编程模型。

- CodeMode 默认关闭。引导卡片和「设置 → 通用 → 模型能力」（所有项目）共用「关闭 / 直接调用 + 脚本 / 仅脚本」选择器，切换后从下一次模型请求起生效。「仅脚本」只隐藏支持脚本调用的工具入口，提问等交互仍直接调用。脚本里的工具调用仍遵循原有审批和沙箱规则。
- [引导进度](../packages/gateway/src/onboarding.ts)跟随网关数据目录，语言和外观跟随设备。只有网关创建者会自动看到配置卡。完成或跳过会同步到同一网关的其他窗口。
- 升级时沿用原有完成或跳过状态。旧引导尚未结束时保留模型和项目步骤的记录，废弃的步骤不再出现。已有创建者但没有引导记录的旧网关会直接进入工作区。
- 在「设置 → 关于」打开引导只影响当前窗口。仅打开或关闭卡片不会重置供应商、项目、系统提示词或权限。
- 引导数据的版本号独立于应用版本。发布新功能时更新发行说明。确需用户补配置的功能，在使用该功能时说明缺少的配置，不重置整套引导。
