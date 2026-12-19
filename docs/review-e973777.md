# 供应商、AI 服务和桌面网关审查

接续[第一轮审查](review-b8bf70a.md)。Codex 和 Antigravity 分别检查了 `e973777` 的源码。最终验证基于 `a3c5d46`，包含期间合入的桌面图标和开发环境变更。

## 本轮修复

| 优先级 | 触发条件和影响                                                                                              | 处理与验证                                                                                                                                                                                                                          |
| ------ | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 高     | 两端同时更新密钥和删除供应商，已删除的实例会重新写入配置。旧目录刷新也能把已停用的模型放回可选列表。        | 供应商写入按顺序处理，每次从最新状态开始。只接受最近一次刷新的结果。[重启和乱序刷新测试](../packages/gateway/src/providers.test.ts)                                                                                                 |
| 高     | 等待认证时关闭服务或停用供应商，原来的生图请求仍能发出。搜索和语音共用这条路径。                            | 取得凭据后再次检查设置和模型版本，变化时要求重试。已向上游发出的请求无法撤回。[模拟请求测试](../packages/gateway/src/services/services.test.ts)                                                                                     |
| 中     | 用户取消仍在建连的录音，下一次录音提示忙。后端启动失败时界面还在等麦克风授权。                              | 客户端预先分配录音 ID，服务端可提前取消。迟到的授权立即释放，旧网关另发 ID 时补发对应取消。[网关测试](../packages/gateway/src/services/voice.test.ts)                                                                               |
| 中     | 界面清理之前网关已重连，旧录音可能继续上传或写回文字。结束请求失败也可能遗留录音。                          | 检查连接对象，丢弃旧录音及迟到的转写结果。结束失败时只在原连接上取消。[录音测试](../packages/web/src/lib/dictation.test.ts)                                                                                                         |
| 高     | 桌面应用意外退出后，托管网关可能继续运行，包括已打开共享的网关。                                            | macOS、Tauri、Electron 沿用 Windows 原生壳的管道机制。只有桌面启动的网关监听管道关闭。[管道与外部网关测试](../scripts/native-smoke.mjs)                                                                                             |
| 中     | Electron 并发启动会丢失对进程的跟踪。Electron 和 Tauri 切换共享失败后，可能错误提示成功或无法恢复本机连接。 | Electron 串行启停，明确监听地址，限制等待时间。两端重启时检查进程归属，失败后尝试恢复到仅本机。Tauri 退出时中断启动轮询。[Electron](../packages/desktop/src/main.mjs) · [Tauri](../packages/desktop-tauri/src-tauri/src/gateway.rs) |

## 交叉检查

Antigravity 复核第一版补丁后，补充调整了四处。Tauri 单独保存本机连接和重启期间的后台运行状态，避免网关繁忙时误判本地文件权限或退出应用。Electron 在网关操作结束后再弹窗，避免提示框阻塞重连。网关在启动前就开始监听桌面管道，覆盖尚未就绪便退出的情况。

- 双方独立指出了供应商并发写入和 Electron 进程归属问题。Antigravity 补充了语音握手占用和 Tauri 共享恢复问题。
- [网关切换](../packages/web/src/lib/connection.ts)先保存目标地址，再通知原生壳。没有复现“从远程必然无法切回本机”。Tauri 单实例回调也能在再次启动时恢复隐藏窗口。
- 未采用等待 Google `turnComplete` 的建议。[Google 对这款转写模型的说明](https://discuss.ai.google.dev/t/gemini-3-5-transcribe-live-websocket-1008-after-activityend/197543)指出应使用 `inputTranscription`。停顿、长句和分段时序仍需真实音频验收。
- Antigravity 指出的模型能力开关问题位于旧的 `ProviderEditor`。当前[供应商设置页](../packages/web/src/components/settings/ProvidersSection.tsx)通过 `ProviderCatalog` 保存模型，能传递显式的 `reasoning: false`。旧插件编辑器中省略关闭值的行为仍需在确认兼容范围后处理。

## 验证范围

- `npm run check` 通过，含格式与静态检查、类型检查、1,187 项工作区测试和 3 项开发脚本测试。Web 构建通过。
- `npm run test:integration` 通过，含 105 项脚本模型网关检查和 4 组多人协作检查。
- macOS 上验证原生应用和 Electron 正常退出及强制退出。对 Electron 另用模拟进程检查连续切换共享、启动失败和复用外部网关。Tauri 离线编译和 Rust 单测通过，调试版验证本机启动、复用外部网关及两个版本的远程配对。
- 搜索、生图、语音均使用模拟响应，未消耗真实供应商额度。未运行 Windows、Linux 或 Tauri 发布包。Windows MXC 的系统级隔离验收仍待完成。
