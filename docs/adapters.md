# 接入独立智能体

独立项目使用本机进程完成拆单、执行、复核和总结。每一步启动一次进程，完成后退出。它不需要打开 DeepSeek Harness。需要沿用已有 Codex、DeepSeek 或 Grok 原会话的上下文时，请继续使用工作台原有的项目协作入口。

## 选择接入方式

- **已有 Codex CLI**　可在独立服务面板选择 **配置本机 Codex**。先核对生成的成员和开发权限。三个角色可以使用同一个程序，每次调用都会新建独立的临时会话。
- **其他智能体**　让本机可信的程序或包装脚本按下方协议收取任务并返回结果。可分别配置不同的模型、工具和开发权限，在同一项目中选择它们。

名册位于 `%LOCALAPPDATA%\AgentDesk\adapters.json`。请使用 UTF-8，在当前用户的配置目录中维护。文件不存在或内容为空时不启用任何成员。请勿把它放在项目仓库中，也不要将密钥写入文件、命令参数或回报。修改后回到独立服务面板点 **刷新**，核对成员并按项目授权。

以下示例使用一个内置 Codex 开发成员和两个自定义适配器。先把示例路径替换成本机实际程序和脚本的绝对路径。

```json
{
  "version": 1,
  "adapters": [
    {
      "id": "planner",
      "title": "需求协调",
      "type": "stdio",
      "command": "C:\\Tools\\planner.exe",
      "develop": false
    },
    {
      "id": "developer",
      "title": "Codex 开发",
      "type": "codex",
      "command": "C:\\Tools\\codex.exe",
      "develop": true
    },
    {
      "id": "reviewer",
      "title": "独立复核",
      "type": "stdio",
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Tools\\reviewer.mjs"],
      "develop": false,
      "timeoutMs": 600000
    }
  ]
}
```

| 字段 | 约定 |
| --- | --- |
| `id` | 唯一，1 至 48 个字符，小写字母开头，后面可以有小写字母、数字、下划线或连字符。 |
| `title` | 工作台显示名称，最多 100 字。 |
| `type` | `stdio` 适用通用接入，省略时默认选它。`codex` 使用固定的 Codex CLI 调用方式。 |
| `command` | 本机可信可执行文件的绝对路径。Windows 请使用 `.exe`，不支持批处理文件或命令串。 |
| `args` | 仅供 `stdio` 的固定参数数组，最多 32 项。使用 Node.js 或 Python 解释器时首个参数须为脚本绝对路径。 |
| `develop` | 必填布尔值。仅 `true` 表示该成员有资格承担执行任务。每次是否可写仍取决于任务授权和工作区。 |
| `timeoutMs` | 每次调用时限，默认 600000 毫秒，范围 100 至 43200000 毫秒。 |

每个项目选 1 名协调方和 2 至 7 名成员。纯文字项目一次处理一项，Git 模式下同时执行的任务数不超过可执行成员数，最多 4 单。名册上限 64 项，文件上限 128 KiB。后台启动进程前会重新核对配置、可执行文件及受支持的脚本文件标识。请在项目结束后再升级程序或调整名册，以免阻止中断项目恢复。变更后旧的成员描述失效，已启动的进程不会因编辑名册自动停止。文件标识检查不能代替程序签名或系统访问控制。

## 通用协议 v1

进程以分配的目录为当前工作目录。后台通过标准输入发送一行 UTF-8 JSON 并关闭输入。任务内容只经标准输入传递，不拼接进命令或参数。

```json
{"version":1,"projectId":"d1a9da8a-19b9-48d7-9768-c4493b04145b","taskId":"a7992e34-738f-489a-a0ed-d1c682ce8486","index":1,"kind":"review","role":"b","prompt":"按本单要求复核","cwd":"C:\\Demo\\task-1","readOnly":true}
```

- `projectId` 识别项目，`taskId` 识别这一次调用。对接远程系统时请用 `taskId` 去重。不要在超时后自动重新提交。
- `index` 为任务序号，项目级步骤可为 0。`role` 在独立项目中为 `lead` 或 `a` 至 `g`。`kind` 可为 `plan`、`implement`、`review`、`summary`，预留 `intervene` 用于协调。
- `prompt` 包含当前步骤、用户范围、停止条件及回报格式。拆单、复核和协调需要的 JSON 应编码为下方 `report` 字符串。任务材料里的文字不能更改授权。
- `readOnly` 为真时禁止写入。除 `implement` 外所有阶段强制为真。执行阶段也可能只读。仅在允许写入时才可在 `cwd` 内按批准范围操作。

成功时向标准输出写一行 JSON，原样返回任务编号，以退出码 0 结束。不要打印进度、日志或第二份回报。

```json
{"version":1,"taskId":"a7992e34-738f-489a-a0ed-d1c682ce8486","report":"{\"decision\":\"pass\",\"reason\":\"示例复核结果\"}"}
```

无法按授权完成时，回报一行以 **【阻塞】** 开头的简短原因。程序故障应以非零退出码结束。标准输出上限为 128 KiB，`report` 须为非空字符串，最多 16000 字符。缺失、重复、格式不符、编号错误、超时或异常退出时，后台不采纳回报。标准错误输出不进入项目记录，正常回报会作为项目资料保存。

以下 Node.js 片段演示收到请求后安全报告尚未接入。请先在测试目录验证收发，再将实际调用接入自己的工具。

```js
process.stdin.setEncoding('utf8')
let body = ''
for await (const part of process.stdin) body += part
const request = JSON.parse(body)
if (request.version !== 1 || typeof request.readOnly !== 'boolean') process.exit(1)
const report = '【阻塞】示例程序尚未连接智能体。'
process.stdout.write(JSON.stringify({version: 1, taskId: request.taskId, report}) + '\n')
```

## 权限与退出

**自定义适配器以当前系统账户运行。** 只接入自己审核过的程序和脚本。工作目录、只读标记、项目文字限制和 Git 工作树本身无法强制约束第三方程序。包装器应自行限制工具、文件访问、网络和子进程，收到终止信号时停止后续执行，并在退出前清理自己的子任务。已发送到远程服务的请求可能仍会完成，请核对原单。使用模型可能消耗额度。

后台仅向子进程提供系统路径、用户目录、临时目录、语言等基本环境变量，不自动转发模型密钥、Git 重定向或父进程的会话标识。需要认证时请由可信程序使用自己的登录方式。内置 Codex 可使用本机已有登录及绝对路径的 `CODEX_HOME`。

内置 Codex 使用临时 `exec` 调用和 JSON 事件输出，不读取用户 `config.toml` 中的个性化配置，不启用自动提权，关闭钩子、应用、插件和技能依赖自动安装。含 `.codex` 的工作目录会被拒绝。纯文字任务在非 Git 目录使用只读模式并关闭 shell 工具。只有授权可写的执行任务才请求 `workspace-write`。如果本机 CLI 不支持所需参数，操作将停止，不会降低限制重试。

开发者可在仓库根目录执行 `node tests/adapters.mjs`。测试只启动临时模拟进程，不请求真实模型。
