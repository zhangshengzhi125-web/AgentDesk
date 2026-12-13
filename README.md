# AgentDesk 多方协作台

在一个 Windows 工作台里管理 DeepSeek Harness（DSH）、Codex 和 Grok Build 会话。选好窗口和发言轮数即可组织讨论，确认任务范围后再单独派发。每个窗口保留自己的上下文与原有权限。

**[下载 4.4.0 Windows 版](https://github.com/zhangshengzhi125-web/AgentDesk/releases/download/v4.4.0/AgentDesk-4.4.0-Windows-x64.zip)**　·　[版本说明与校验值](https://github.com/zhangshengzhi125-web/AgentDesk/releases/tag/v4.4.0)　·　[使用指南](docs/guide.md)

![AgentDesk 选择已有窗口和查看会话的示例](docs/images/desktop-live.png)

## 可以做什么

| 场景 | 工作方式 |
| --- | --- |
| 并行处理多个项目 | 按工作区和模型创建 DSH 窗口，也可以独立打开并固定已有会话。 |
| 组织多方讨论 | 选择 2 至 8 个窗口，约定 1 至 12 轮，每个窗口逐一确认参与。发起方在最后一轮汇总。 |
| 明确谁可以派单 | 直接批准一张任务，或指定一个窗口作为派单方。任务回报按编号追踪，支持撤回。 |
| 连续领取 Grok 任务 | 配置可选收件接口后，每个目标最多排队 8 单。原对话重新等待时，按顺序投递。 |

![两个 DSH 会话、Grok 与 Codex 的讨论设置示例](docs/images/multiseat.png)

## 安装 Windows 版

需要 Windows 10 或 11 x64、.NET Framework 4.8、已在本机成功启动过的 DSH 桌面端，以及 PowerShell 能找到的 `codex.exe`。DSH 插件要求 `>=0.3.0-rc.1 <0.4.0`。使用 Grok 时另需 Grok Build。

1. 从 [Releases](https://github.com/zhangshengzhi125-web/AgentDesk/releases) 下载带 **Windows-x64** 的 ZIP 和 `SHA256SUMS.txt`。可用 `Get-FileHash .\AgentDesk-4.4.0-Windows-x64.zip -Algorithm SHA256` 核对摘要。
2. 解压到计划长期保留的位置。安装后 Codex 仍会引用这个目录。
3. 在含有 `install.ps1` 的目录打开 PowerShell，按需检查脚本后运行以下命令。

```powershell
.\install.ps1
```

4. 保存需要保留的内容，等当前任务结束后正常退出并重新打开 DSH。让 Codex 和 Grok Build 重新加载插件，再打开桌面的 **AgentDesk 多方协作台**。标题里的客户端和服务版本都应为 4.4.0。

安装脚本会注册本地 Codex 插件、创建桌面快捷方式并更新 DSH 桌面配置。检测到 Grok Build 后还会注册 MCP 服务，可用 `.\install.ps1 -NoGrok` 跳过。非标准 DSH 安装位置可通过环境变量 `AGENTDESK_DSH_EXE` 指向 `DeepSeek Harness.exe`。详见[安装与维护](docs/guide.md#安装和维护)。

## 可选的小格任务接口

**Grok 自动领取可执行任务需要独立的小格收件脚本。** 本仓库和 Windows 版均不提供该外部脚本。未配置时，窗口管理、消息和讨论仍可使用。持有兼容版本的用户可在安装前设置 `AGENTDESK_XIAOGE_SCRIPT`，指向本机 `xiaoge_inbox.py` 的完整路径，并确保 Python 可用。安装程序会核对文件摘要，运行时再次校验。

- Grok 桌面对话需由原窗口登记。侧栏标题只用于查找，重名会话不会共享登记。
- 任务等待和重连依赖事件通知。开启仅任务值守的重启续接后，仍在等待的客户端会在 DSH 恢复时重新连接。
- Grok 完全退出后需重新接入。未投递的本人排队单可保留，结果不确定的任务需核实后再继续。软件不会自动启动已退出的原对话。

## 从源码构建

GitHub 自动生成的源码压缩包不含编译程序。请从仓库根目录运行以下命令。构建脚本使用 Windows .NET Framework 自带的 C# 编译器，并运行 WPF 控件和协议检查。

```powershell
.\build.ps1
.\install.ps1
```

开发验证可使用 Node.js 26 运行以下测试。测试收件箱使用独立样例，不需要安装小格脚本。真实 DSH 宿主的隔离联调步骤见[工具与测试](docs/guide.md#工具与测试)。

```powershell
node tests/queue-recovery.mjs
node tests/standby.mjs
node tests/attendance.mjs
node tests/meeting.mjs
node tests/assurance.mjs
```

## 数据与授权

- 讨论只允许交换本场文字。派单和窗口间的读写权限需要分别授权。使用已连接的模型可能消耗额度。
- AgentDesk 使用本机 Windows 命名管道通信，模型请求由各宿主处理。跨服务共享内容前请核对目标与授权范围。
- 事件记录保存在 `%LOCALAPPDATA%\AgentDesk`。直接派发并允许排队时，待投递正文会加密保存。另行勾选保存回报后，本机会保留文本回报。
- 本项目为独立的社区工具。界面截图使用示例数据。
