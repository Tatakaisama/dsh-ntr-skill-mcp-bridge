# dsh-ntr-skill-mcp-bridge

在 Awoodwhale 的管理页或输入框里控制 NTR 外部 CLI **通过本桥接获得的** Skill 和 MCP 工具。无需第二套管理界面。插件只在 DSH 宿主运行，不写 CLI 配置、不改上游安装文件。

## 安装与试用

1. 在同一 DSH profile 内启用 `dsh-ntr@0.7.1` 和 `@awoodwhale/dsh-skill-mcp-manager@0.2.0`，保持管理器的挂载功能开启。按 DSH 0.3.0-rc.3 验证。
2. 在 DSH 插件管理的安装地址中填入 `dsh-ntr-skill-mcp-bridge-0.1.0.tgz` 的**完整绝对路径**。安装依赖需要正常访问 npm。不要链接包含开发依赖的源码目录，否则可能加载第二份 NTR，导致桥接不生效。
3. 重启 DSH，**新建** NTR 主会话，选择信任的、支持 ACP 下发 stdio MCP 的本地 CLI。原有共享进程中的会话不会自动迁移。无需开启 NTR 的内置 `dsh-skills` 或宿主 MCP 同步。
4. 在管理器中打开一个仅在 DSH 存在的测试 Skill，发送：「请调用 dsh-managed 的 skills_list，列出可用技能，并用 skills_read 读取指定技能。」临时关闭它再试一次。MCP 可用同样方式验证一个只读工具。

## 生效范围

- 管理器决定全局、项目、会话、单回合开关和同名覆盖。`skills_list` 列出可供模型调用的技能；`skills_read` 返回正文与相对资源基准目录。它不是原生斜杠菜单，CLI 是否主动读取由模型决定。
- 仅转发管理器已挂载、且当前 DSH Agent 的工具注册表实际提供的 MCP 工具。通过 `tools.execute` 走宿主权限检查，保留工具参数 schema，当前只转发文本结果，不支持非文本内容、MCP prompts 或 resources。不会另起一份后端 MCP 服务。
- 每次调用重新检查权限与开关。关闭后旧入口也无法新发起调用；不取消已提交的调用，也不能清除已经进入上下文的文字。插件会发工具清单变更通知，若 CLI 缓存清单或重启了 stdio 子进程，请新建会话。
- 外部 CLI 的原生 Skill、原生 MCP、NTR 私有/共享 MCP 和内置 `dsh-skills` 均是独立来源。若同名能力仍在，先检查这些入口。桥接不拦截文件读取，也不是安全沙箱。
- 仅在 NTR 主会话注入 `dsh-managed`。不处理子代理、探测、匿名或直接 RPC 会话。已有同名 MCP 时保留原服务器。NTR 的单 Agent `skillsMcpEnabled: false` 或 `sharedMcpEnabled: false` 分别禁止桥接对应类别。

## 配置与运行成本

默认对所有符合条件的主会话启用。**只给可信 CLI 开放**：它能在当前会话的提示执行期间请求管理器允许的工具和技能。可在该插件的 Cordis 行下添加配置，例如只对两个 NTR Agent 开启：

```yaml
config:
  agents: [codex, claude]  # NTR agent ID；不写为全部，[] 为不接入
  skills: true
  mcp: true
```

为防止多个会话共用同一 CLI 工具集，桥接让 NTR 按主会话单独分配进程，可能增加内存、启动时间，并影响依赖共享进程的 fork 功能。不打开代理委派。通过回环地址、随机端口和两分钟内有效的一次性连接凭据连接 stdio 转发进程；服务器配置和密钥不作为启动参数传递给 CLI。仅支持能访问同一本机运行时和回环网络的 CLI。

NTR 暂无公开的按会话追加 MCP 接口。本插件在进程内临时包装 `BridgeRegistryService.bridgeFor` 和 `AgentBridge.mcpServersForSession`，只接受上述两个精确版本。卸载时断开连接并撤销包装；停用后可重启 DSH，释放旧的独立进程。若上游升级，需重新适配并复测。

## 开发验证

Windows、Node 24.22.3+：`npm ci --ignore-scripts`、`npm test`、`npm pack`。

测试在临时用户目录运行真实管理器、Cordis、DSH 工具注册表、NTR 会话创建和本地 Echo MCP；外部 ACP 对端使用测试客户端，未调用商业模型。验证项目优先、会话隔离、禁用、临时恢复、权限拒绝、配置不透传、清单通知和卸载。具体 CLI 对动态 MCP 的支持仍需实机验证。
