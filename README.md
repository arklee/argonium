<p align="center">
  <img src="packages/web/public/favicon.svg" width="84" alt="">
</p>
<h1 align="center">Argonium</h1>
<p align="center"><strong>在电脑上交办任务，在手机上审阅代码。</strong></p>
<p align="center">
  <a href="https://github.com/arklee/argonium/releases/latest">下载</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/live-voice.md">实时语音</a> ·
  <a href="docs/desktop-tauri.md#独立网关">部署</a> ·
  <a href="docs/development.md">开发</a>
</p>

Argonium 是一款可以自己部署的 AI 编程工作台。编程助手在你的电脑或服务器上读写项目文件、运行命令。你可以一边语音讨论需求，一边看它改代码、跑测试。桌面端和浏览器连到同一个网关，换台设备也能接着聊。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workspace-dark.png">
  <img src="docs/images/workspace-light.png" alt="Argonium 工作台，左侧按项目组织会话，中间展示搜索去重的讨论和测试结果，右侧并排审阅实现与测试代码" width="100%">
</picture>

## 从一句话到一次代码审阅

> 为什么最近搜索里有 Paris 和 paris 两条？

先让助手读代码、找原因。确认问题后，再让它忽略大小写去重、保留最近五条，并补上回归测试。工作台会把这轮对话、执行过的命令和改过的文件放在一起。

- **边聊边开发。** 点麦克风听写，确认文字后再发送。点波形开始[实时通话](docs/live-voice.md)，让语音助手把任务交给当前编程模型。代码还在改，你可以继续聊，也可以随时补充要求。
- **按轮次看修改。** 点「查看更改」对照实现和测试。发现旧记录也可能带空格，就在那一行写下意见，连同文件名、行号和代码片段一起发回对话。[了解审阅与撤销](docs/review-mode.md)
- **把耗时工作放到后台。** 测试运行时可以继续提问，或让子代理独立排查另一个问题。打开任务面板查看进度和日志，必要时停止任务。[了解后台任务](docs/gateway.md#三种后台工作)

## 换一台设备，接着同一个任务

电脑上启动测试，手机浏览器里打开已配对的网关，选中同一会话，就能查看结果、审批操作、评论代码。只要网关还在运行，关掉浏览器也不会中断任务。

<p align="center">
  <img width="32%" src="docs/images/sessions.png" alt="在手机浏览器中按项目找到会话">
  <img width="32%" src="docs/images/conversation.png" alt="查看测试结果和两个文件的修改摘要">
  <img width="32%" src="docs/images/comment.png" alt="在第 12 行写下关于旧记录空格的审阅意见">
</p>

<sub>截图使用示例项目和脚本模型，展示同一会话在桌面和手机宽度下的实际界面。</sub>

在家可以通过局域网直连。需要从外网访问时，可以自建 [Relay 中继](docs/README.md#运行方式)。模型凭证由网关管理，使用云模型时，请求内容仍会发给你选择的服务商。[设备配对与连接](docs/sessions.md#连接和身份)

## 选择你的模型和工具

同一个项目可以用不同的模型。比如用千问或豆包实时对话，把开发交给 GPT。也可以只用文字，通过订阅登录、API 密钥或兼容接口连接模型。语音、联网搜索和图像生成按需开启。

也可以在「设置 → Magpie 插件」里安装可信的社区插件，切到同页的「账号」登录，直接在会话中选择它提供的模型。插件使用网关自带的 Bun，默认关闭，不需要另开 Magpie 服务。[使用方法和权限说明](docs/gateway.md#magpie-社区插件)

网关还能调用机器上已安装并登录的 Codex、Claude Code 和 Antigravity。它们使用自己的账户和工具权限。工作区可写模式下，网关会询问是否允许启动和使用 ACP 工具；完全权限下自动放行。[外部代理说明](docs/gateway.md#调用网关机器上的外部代理)

## 快速开始

1. 在 [GitHub Releases](https://github.com/arklee/argonium/releases/latest) 下载对应平台的 **Desktop 完整版**。文件名以 `argonium-desktop-` 开头，已内置网关。
2. 在设置中添加供应商，登录账号或填写 API 密钥，选择编程模型。
3. 打开一个项目目录，试着问「这个项目从哪里启动？先帮我看一下，不修改文件。」

| 使用场景       | 下载哪个包                                                      |
| -------------- | --------------------------------------------------------------- |
| 在本机写代码   | **Desktop** · macOS Apple 芯片、Windows 和 Linux 的 x64 / ARM64 |
| 只连接已有网关 | **Client** · 也可以直接使用浏览器                               |
| 在服务器上运行 | **Gateway** · 离线包自带 Bun、rg 和 fd，轻量包需 Bun 1.5.0+     |

当前 macOS 版本未做 Developer ID 签名和公证，Windows 版本未做发行证书签名。请从项目发布页下载并[核对校验值](docs/release.md)。与他人共享时，注意开发权限包含网关机器上的终端访问。[协作与权限](docs/gateway.md#可信协作)

## 本机开发

使用 Bun 1.5.0 或更新版本，在仓库根目录运行以下命令。

```sh
bun install --frozen-lockfile
bun run doctor
bun run dev
```

打开终端打印的链接。链接包含网关所有者令牌，请勿分享。没有配置模型时，可以用内置脚本模型体验界面。

[开发与测试](docs/development.md) · [架构地图](docs/README.md) · [手机原型](docs/mobile.md) · [桌面构建](docs/desktop-tauri.md) · [提交问题](https://github.com/arklee/argonium/issues)
