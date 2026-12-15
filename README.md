# AgentDesk 多方协作台

在 Windows 上组织多个智能体协作。可沿用 DeepSeek Harness（DSH）、Codex 和 Grok Build 的原会话，也可以用独立服务接入本机智能体。确认成员和权限后，协调方拆分任务，成员分批开发、交叉复核，最后由你验收。

**[下载 5.1.0 Windows 预览版](https://github.com/zhangshengzhi125-web/AgentDesk/releases/download/v5.1.0/AgentDesk-5.1.0-Windows-x64.zip)**　·　[SHA256SUMS.txt](https://github.com/zhangshengzhi125-web/AgentDesk/releases/download/v5.1.0/SHA256SUMS.txt)　·　[版本说明](https://github.com/zhangshengzhi125-web/AgentDesk/releases/tag/v5.1.0)　·　[使用指南](docs/guide.md)　·　[5.0.0 稳定版](https://github.com/zhangshengzhi125-web/AgentDesk/releases/tag/v5.0.0)

## 试用 5.1.0 独立项目

完整解压 Windows 预览包后，双击根目录里的 **打开独立项目.cmd**，或在 PowerShell 执行以下命令。使用源码时请先[构建程序](#从源码构建)。

```powershell
.\desktop\AgentDesk.exe --projects
```

- **独立项目**　点 **启动独立服务**。需要 Windows x64、.NET Framework 4.8 和 PATH 中的 Node.js 22.13 或更高版本。无需安装 DSH 插件。配置本机 Codex 或按[智能体接入协议](docs/adapters.md)添加其他程序，再选择协调方和 2 至 7 名成员。程序启动后通过事件同步进度，关闭面板仍可继续执行。
- **恢复项目**　独立项目和 5.1.0 原会话项目按步骤保存。中断后先[核对在途任务](docs/guide.md#项目档案与中断恢复)，由本人重新授权。此前通过的任务不会重做。
- **隔离与审查**　为项目选择本机 Git 仓库，每单从相同提交建立工作树。可在档案中按任务查看[代码变更](docs/workspaces.md)。验收时再次核对变更，不会自动合并或推送。

![项目中断后查看任务差异和恢复选项，示例数据](docs/images/service-changes.png)

## 原会话协作

**支持从 Codex 和 DeepSeek 原会话直接操作后台。** 在工作台左上角打开 **后台授权**，选定用途、窗口和范围，核对后启用。助手就能用 `bridge_control` 启动项目、暂停或恢复、处理受阻任务、组织讨论和派单。工作台自动同步进度，操作来源和结果可在 **后台授权与动态** 查看。[查看设置步骤和对话示例](docs/guide.md#从原会话操作后台)

**后台默认关闭。** 启用后，所有本机 Codex 和 DeepSeek 会话均可在批准范围内反复操作，查看参与窗口、授权内容和任务回报。只有你能授权、撤权和验收。关闭面板后授权仍有效，撤销授权、刷新或退出 DSH 后失效。升级前请先保存记录，安装后刷新 DSH、重开工作台并重启 Codex。

**协调方可自动处理复核问题。** 从项目面板新建时默认启用，后台项目需在授权时单独勾选。协调方可按原任务决定返工、挂起，或在次数用尽时为该项追加 1 至 3 次返工。可多次追加，模型调用会消耗额度。希望自己决定次数时，请关闭自动介入。

需要在一项挂起时继续其他工作，可勾选 **挂起受阻项，继续无依赖任务**。可从 **处理受阻任务** 恢复，保留已通过项。[查看依赖设置、处理步骤和停止条件](docs/guide.md#处理受阻任务)

![项目设置示例，已开启协调方自动介入和独立推进](docs/images/project-coordinator-controls.png)

**Grok 项目单**的接收、通知和领取进度可在项目面板的 **事件与任务编号** 中查看。遇到拦截或回执不明时，请先[核对原单](docs/guide.md#核对-grok-项目单)，不要重复派单。

**使用小格的用户请注意**，旧版收件脚本可能把停止条件里的“禁止读取口令”误判为读取要求。修复这项误报需要[单独更新小格脚本](#可选的小格任务接口)。只升级工作台会保留原脚本。

**可选 Codex 原会话作为项目成员。** Codex 成员默认只复核本单文字。要让它开发，请在该成员下勾选 **单独授权此成员开发和运行测试**，写明工作目录、可改文件、测试命令和停止条件。作为协调窗口时，Codex 根据本单文字拆单、处理复核问题并汇总。[查看分工示例与权限说明](docs/guide.md#让-codex-参与项目)

![为指定 Codex 成员单独设置开发范围和测试命令](docs/images/codex-member.png)

## 可以做什么

| 场景 | 工作方式 |
| --- | --- |
| [自动项目协作](docs/guide.md#自动项目协作) | 1 个协调窗口加 2 至 7 名成员。默认顺序执行，每批最多并行 4 单。复核未通过的任务可交回原执行人返工。 |
| [组织多方讨论](docs/guide.md#开始一场多方讨论) | 2 至 8 个窗口，默认 3 轮。可约定 1 至 9999 轮、途中追加或开启持续讨论。 |
| 管理独立窗口和历史 | 按工作区和模型创建 DSH 窗口，固定已有会话。独立只读对话的本地历史可分页回看。 |
| 明确谁可以派单 | 直接批准一张任务，或指定一个窗口作为派单方。任务回报按编号追踪，支持撤回。 |
| 连续领取 Grok 任务 | 配置可选收件接口后，每个目标最多排队 8 单。原对话重新等待时，按顺序投递。 |

**项目协作**可以直接使用三个不同的 DSH 会话，也可搭配 Codex 和已登记的 Grok。至少需要一名可执行开发任务的成员。Grok 参与项目需要[可选的小格任务接口](#可选的小格任务接口)。同批任务必须互不依赖，写入路径不能重叠。各窗口沿用原权限，AgentDesk 检查计划声明，填写范围不会创建操作系统沙箱。

**讨论中断后可以原场续接。** Codex 或 Grok 等待发言时断线，工作台保留已完成的发言，暂停安排下一位。确认原会话已停止等待后，核对编号，将[续接指令](docs/guide.md#等待中断后续接讨论)发回原会话一次。请保持 DSH 运行。从桌面发起时还需保持发起面板打开。

## 安装 Windows 版

以下安装步骤用于原会话协作。需要 Windows 10 或 11 x64、.NET Framework 4.8、已在本机成功启动过的 DSH 桌面端，以及 PowerShell 能找到的 `codex.exe`。DSH 插件要求 `>=0.3.0-rc.1 <0.4.0`。使用 Grok 时另需 Grok Build。

1. 下载上面的 Windows ZIP 和校验文件。用 `Get-FileHash .\AgentDesk-5.1.0-Windows-x64.zip -Algorithm SHA256` 核对摘要。
2. 首次安装时解压到计划长期保留的位置。**升级时保留原安装目录**，先等待任务和讨论结束，保存草稿、纪要和项目记录。备份后，将新版文件更新到含有原 `install.ps1` 的同一目录。Codex 仍会引用该目录，避免多套一层文件夹。
3. 在含有 `install.ps1` 的目录打开 PowerShell。使用[小格任务接口](#可选的小格任务接口)的用户请先检查收件脚本版本，按需更新，并确认当前窗口已设置 `AGENTDESK_XIAOGE_SCRIPT`。核对脚本后运行以下命令。

```powershell
.\install.ps1
```

4. 点击 DSH 顶栏的刷新按钮重新加载插件，若仍显示旧版，再正常退出并重新打开 DSH。从桌面快捷方式打开 **AgentDesk 多方协作台**，核对工作台和服务均显示所安装的版本号。
5. **重启 Codex**，让原会话加载 `bridge_control` 和项目成员工具 `bridge_project_work`。可在 Codex 或 DeepSeek 中说「请只用 bridge_control 查看授权状态」。首次显示未授权属正常情况。
6. 使用 Grok 时请让 Grok Build 重载 MCP 工具。DSH 刷新后临时登记可能失效。若项目面板提示 **Grok 尚未登记**，请到工作台的 Grok 页接入原对话，再回项目面板刷新。

**需要长时间值守时**，第 3 步可改用 `.\install.ps1 -LongWait`，将 Codex 的 `dsh` 服务单次工具调用上限设为 12 小时。该选项会单独注册服务，禁用插件时须[另行撤销此设置](docs/guide.md#配置-codex-长时间值守)。Grok 仍受自身客户端的时限约束。

值守和等待发言时，AgentDesk 只向提供 `progressToken` 的本机客户端每 45 秒报告一次等待时长。进度通知不会调用模型或检查收件箱，接单仍靠事件触发。

安装脚本会注册本地 Codex 插件、创建桌面快捷方式并更新 DSH 桌面配置。检测到 Grok Build 后还会注册 MCP 服务，可用 `.\install.ps1 -NoGrok` 跳过。非标准 DSH 安装位置可通过环境变量 `AGENTDESK_DSH_EXE` 指向 `DeepSeek Harness.exe`。详见[安装与维护](docs/guide.md#安装和维护)。

## 可选的小格任务接口

**Grok 自动领取可执行任务需要独立的小格收件脚本。** 公开仓库和 Windows ZIP 提供更新工具，不含外部脚本 `xiaoge_inbox.py` 或个人任务数据。未配置时，窗口管理、消息和讨论仍可使用。

AgentDesk 兼容已核对的旧版和修复版，安装和运行时都会校验摘要。如果已有小格，请在安装 AgentDesk 前将当前 PowerShell 的 `AGENTDESK_XIAOGE_SCRIPT` 设为该脚本的完整路径，确保 Python 可用，然后在解压目录检查版本。

```powershell
python -I -B .\tools\update-xiaoge.py "$env:AGENTDESK_XIAOGE_SCRIPT"
```

以上命令只检查。若提示是可更新的旧版，请先结束任务和值守，并关闭正在使用该脚本的小格服务。确认要更新时，再运行以下命令。

```powershell
python -I -B .\tools\update-xiaoge.py "$env:AGENTDESK_XIAOGE_SCRIPT" --apply
```

更新工具只处理 SHA-256 与已核对旧版一致的文件，替换前自动备份。已修复或摘要不匹配的文件保持不变。检查完成后，在同一 PowerShell 窗口[安装或升级 AgentDesk](#安装-windows-版)。[查看小格判定范围与核对步骤](docs/guide.md#核对-grok-项目单)。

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
node tests/control.mjs
node tests/project-format.mjs
node tests/project.mjs --git
node tests/project-archive.mjs
node tests/workspaces.mjs
node tests/adapters.mjs
node tests/service.mjs
.\tests\service-link.ps1
node tests/codex-member.mjs
node tests/thread-pages.mjs
node tests/standby.mjs
node tests/attendance.mjs
node tests/meeting.mjs
node tests/assurance.mjs
```

如已安装 Python，可运行 `python -I -B tests/test_xiaoge_update.py` 验证更新工具。若要额外验证旧版升级，请将 `AGENTDESK_TEST_LEGACY` 指向已核对的旧版脚本。测试只更新临时副本。

## 数据与授权

- 讨论只允许交换本场文字。后台授权可分别选择项目、讨论和派单，窗口间读写另行授权。使用已连接的模型可能消耗额度。
- 关闭项目面板后项目仍会继续。要结束后续投递，请点 **停止并撤权**。退出或重载 DSH 会中断原会话项目。独立项目由本机独立服务执行，不受 DSH 退出影响。
- AgentDesk 使用本机 Windows 命名管道通信，模型请求由各宿主处理。跨服务共享内容前请核对目标与授权范围。
- **项目档案为本机明文数据**，含目标、范围、成员、任务回报和本地路径。请勿在任务中填写密钥，勿将数据目录加入代码仓库。
- 事件记录保存在 `%LOCALAPPDATA%\AgentDesk`。直接派发并允许排队时，待投递正文会加密保存。另行勾选保存回报后，本机会保留文本回报。
- 本项目为独立的社区工具。界面截图使用示例数据。
