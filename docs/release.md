# Argonium 打包与发布

[GitHub Actions 工作流](../.github/workflows/release.yml)统一构建 Tauri 完整版、纯客户端和两个 Gateway 归档。所有打包任务只读仓库，仅发布任务有写入 Release 的权限。

## 构建配置

默认构建 Stable，保留普通网页、外部链接、听写和实时语音。专用 Chrome、Skydive 和原生指针操作仅在实验版启用。手机原型独立开发，不进入这些安装包。

本地用 `ARGONIUM_EXPERIMENTAL=1 bun run desktop` 体验实验版。单独构建 Web、Gateway、Client 或运行配套冒烟测试时，同样在命令前加 `ARGONIUM_EXPERIMENTAL=1`。切换配置后重新构建 Web，`--skip-web` 会拒绝复用另一种配置的产物。已打包的版本不读取此开关。

Actions 默认验证正式版产物。只有手动运行时勾选 **experimental** 才构建实验包并执行 Skydive 媒体回环测试。实验包不签名、不公证，也不发布。版本标签始终使用 Stable。

## 触发方式

- 提交到 `main` 或发起拉取请求时运行代码检查、类型检查、测试、Web 构建和 Gateway 集成测试。
- 在 Actions 的 **Test, package and release** 页面选择 **Run workflow**，或推送到 `codex/package-*` 验证分支，执行跨平台构建并保留 7 天测试产物。即使手动选择了标签，也不会发布。手动按钮需先将工作流合入默认分支。
- 推送 `v` 开头的版本标签才会发布。工作流检查标签与版本是否一致。所有测试、构建和产物检查通过后才创建 GitHub Release。包含预发布后缀的版本标为 Pre-release。不会发布到 npm，也不会覆盖已有 Release。

## 下载内容

| 系统    | 架构       | Desktop 和 Client | Gateway           |
| ------- | ---------- | ----------------- | ----------------- |
| macOS   | ARM64      | DMG               | 轻量和离线 tar.gz |
| Windows | x64、ARM64 | NSIS EXE          | 轻量和离线 tar.gz |
| Linux   | x64、ARM64 | DEB、AppImage     | 轻量和离线 tar.gz |

Linux 的 AppImage 使用同版本 DEB 的目录和资源，依赖系统 GTK 3 和 WebKitGTK 4.1。下载后需给 AppImage 加执行权限。没有 FUSE 时可加 `--appimage-extract-and-run` 启动。

Desktop 带本地网关和搜索工具，Client 只连接已有网关。Gateway 轻量版需要 Bun，离线版自带 Bun、rg 和 fd。详细要求见[桌面和网关](desktop-tauri.md)。v0.1.1 的 macOS 安装包未做 Developer ID 签名和公证。Windows 尚未配置发行证书。下载前核对版本和来源。

## macOS 签名和公证

在 `main` 上手动运行正式版打包，或构建 `v*` 标签时，[签名脚本](../scripts/sign-macos.sh)使用 Developer ID Application 证书，依次签名 Desktop 内的 rg、fd、Bun 和外层 App。Client 只签名 App。两个版本分别重建并签名 DMG，提交 Apple 公证，把票据附到 DMG 并通过 Gatekeeper 检查。后续启动测试使用签名后的 App。缺少凭据或验证失败会中止发布。其他分支的测试包和独立 Gateway 归档不走这套签名流程。

GitHub Actions 仓库 Secrets 沿用 Argon 的名称。证书续期或密钥轮换时，需分别更新两个仓库。

| Secret              | 内容                                                |
| ------------------- | --------------------------------------------------- |
| `CSC_LINK`          | 含私钥的 Developer ID Application P12 文件的 Base64 |
| `CSC_KEY_PASSWORD`  | P12 导出密码                                        |
| `APPLE_API_KEY_B64` | App Store Connect 团队 API 密钥 P8 文件的 Base64    |
| `APPLE_API_KEY_ID`  | API Key ID                                          |
| `APPLE_API_ISSUER`  | Issuer ID                                           |

签名机器需要安装匹配的 [Apple 中间证书](https://www.apple.com/certificateauthority/)（当前为 Developer ID G2）。私钥只导入临时钥匙串。发布前先在 `main` 手动构建，下载两个 DMG，分别用 `xcrun stapler validate <文件.dmg>` 检查票据并在 Finder 试装。

## 版本准备

1. 在同一提交更新根目录、`packages/gateway`、`packages/desktop-tauri` 的 `package.json` 和 `packages/desktop-tauri/src-tauri/Cargo.toml`。同步 `bun.lock` 和 `Cargo.lock`。以根目录版本为准，标签名是 `v` 加完整版本。
2. 运行 `bun scripts/release.mjs version` 和 `bun run check`。用手动构建验证要发布的提交。
3. 用 `git tag -a v0.1.1 --cleanup=whitespace -F <发行说明文件>` 创建带说明的标签，替换为实际版本号和 Markdown 文件路径。Actions 使用标签注释作为 Release 正文。确认准备好发布后再推送对应标签。普通分支合并不会自动发布。

[打包脚本](../scripts/release.mjs)从临时目录启动解压后的两种 Gateway。每个系统还要执行真实 PTY 检查和桌面启动测试。所有 24 个文件须名称匹配、非空，汇总任务生成 `SHA256SUMS`。发布任务在独立环境重新校验。下载全部文件后可在同一目录运行 `shasum -a 256 -c SHA256SUMS`。校验和用于发现文件损坏，不能替代代码签名。
