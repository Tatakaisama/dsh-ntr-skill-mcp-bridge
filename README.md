# dsh-ntr-skill-mcp-bridge

在 Awoodwhale 的管理页或输入框里控制 NTR 外部 CLI 通过 `dsh-managed` 获得的 Skill 和 MCP 工具。v0.2.0 保留原有桥接，并增加工作区 `.agents/skills` 的原生技能过滤。插件只在 DSH 宿主运行，不移动技能，不写 CLI 配置或上游安装文件，不改变单独从终端启动的 CLI。

## 安装与试用

1. 在同一 DSH profile 内启用 `dsh-ntr@0.7.1` 和 `@awoodwhale/dsh-skill-mcp-manager@0.2.0`，保持管理器的挂载功能开启。按 DSH 0.3.0-rc.3 验证。
2. 在 DSH 插件管理的安装地址中填入 `dsh-ntr-skill-mcp-bridge-0.2.0.tgz` 的**完整绝对路径**。可从 `v0.2.0` 标签源码目录运行 `npm pack` 生成该文件，无需构建。升级时替换旧版，不要同时启用两份。安装依赖需要正常访问 npm。不要链接包含开发依赖的源码目录，否则可能加载第二份 NTR，导致桥接不生效。
3. 重启 DSH，**新建** NTR 主会话，选择信任的、支持 ACP 下发 stdio MCP 的本地 CLI。原有共享进程中的会话不会自动迁移。无需开启 NTR 的内置 `dsh-skills` 或宿主 MCP 同步。
4. 在管理器中打开一个仅在 DSH 存在的测试 Skill，发送：「请调用 dsh-managed 的 skills_list，列出可用技能，并用 skills_read 读取指定技能。」临时关闭它再试一次。MCP 可用同样方式验证一个只读工具。

## v0.2.0：过滤原生技能

直接把技能复制到 `<项目根>/.agents/skills/<目录>/SKILL.md`，无需用管理器创建。在管理器的**项目 → 通用 Agent** 中关闭对应技能，随后**新建 NTR 主会话**。重新开启后也请新建会话。项目根由管理器确定：最近包含 `.git` 的祖先目录，没有则为当前工作目录。

| 入口 | 行为 |
| --- | --- |
| NTR `agent/skills` 菜单 | 按名称过滤扫描结果，读取当前会话开关，不改共享扫描缓存。不会主动给 CLI 增加扫描目录。 |
| Codex ACP | 启动时将管理器返回的实际技能文件路径作为禁用规则合并进子进程 `CODEX_CONFIG`，同时过滤 ACP 发布的 `$技能名` 补全。 |
| Claude Agent ACP | 在 `session/new`、`session/load` 的 `_meta.claudeCode.options.settings.skillOverrides` 中按名称设置 `off`。同名的其他来源也可能被隐藏。 |
| Agy ACP | 默认只过滤 NTR 菜单和桥接。可选 `agyBridgeOnly: true` 给 `agy acp` 追加 `--include-default-customizations=false`，通过桥接提供已开启技能。这是整组开关，也可能关闭原生规则等其他自定义内容；已有显式参数优先。 |
| 其他 CLI | 仅过滤 NTR 菜单和桥接，不改 CLI 原生发现。 |

原生设置只同步项目中有效技能的持久开关（含整组关闭、单项例外和禁止模型调用）。单回合开关只影响桥接和重新请求的技能菜单，不改变运行中的 CLI。菜单可能缓存；Codex 自己的 `/skills` 文本列表也可能列出已禁用项。CLI 必须支持对应 ACP 配置，无法识别的包装脚本不会获得原生设置。管理器返回错误、需要合并的 `CODEX_CONFIG` 无效或 Claude 设置不是对象时，相关启动或会话请求会报错，以免覆盖已有配置。可用 `nativeSkills: false` 恢复 v0.1.0 的纯桥接模式。

## 原有桥接的生效范围

- 管理器决定全局、项目、会话、单回合开关和同名覆盖。`skills_list` 列出可供模型调用的技能；`skills_read` 返回正文与相对资源基准目录。它不是原生斜杠菜单，CLI 是否主动读取由模型决定。
- 仅转发管理器已挂载、且当前 DSH Agent 的工具注册表实际提供的 MCP 工具。通过 `tools.execute` 走宿主权限检查，保留工具参数 schema，当前只转发文本结果，不支持非文本内容、MCP prompts 或 resources。不会另起一份后端 MCP 服务。
- 每次调用重新检查权限与开关。关闭后旧入口也无法新发起调用；不取消已提交的调用，也不能清除已经进入上下文的文字。插件会发工具清单变更通知，若 CLI 缓存清单或重启了 stdio 子进程，请新建会话。
- 上表范围之外的原生 Skill、原生 MCP、NTR 私有/共享 MCP 和内置 `dsh-skills` 均是独立来源。若同名能力仍在，先检查这些入口。桥接不拦截文件读取，也不是安全沙箱。
- 仅在 NTR 主会话注入 `dsh-managed`。不处理子代理、探测、匿名或直接 RPC 会话。已有同名 MCP 时保留原服务器。NTR 的单 Agent `skillsMcpEnabled: false` 或 `sharedMcpEnabled: false` 分别禁止桥接对应类别。

## 配置与运行成本

默认对所有符合条件的主会话启用。**只给可信 CLI 开放**：它能在当前会话的提示执行期间请求管理器允许的工具和技能。可在该插件的 Cordis 行下添加配置，例如只对两个 NTR Agent 开启：

```yaml
config:
  agents: [codex, claude]  # NTR agent ID；不写为全部，[] 为不接入
  skills: true
  mcp: true
  nativeSkills: true   # 默认开启，依赖 skills 和该 Agent 的技能桥接
  agyBridgeOnly: false # 默认关闭；若要使用，请把 Agy 的实际 ID 加到 agents 中
```

为防止多个会话共用同一 CLI 工具集，桥接让 NTR 按主会话单独分配进程，可能增加内存、启动时间，并影响依赖共享进程的 fork 功能。不打开代理委派。通过回环地址、随机端口和两分钟内有效的一次性连接凭据连接 stdio 转发进程；服务器配置和密钥不作为启动参数传递给 CLI。仅支持能访问同一本机运行时和回环网络的 CLI。

本插件在进程内临时包装 NTR 的会话路由、MCP 列表、技能扫描、启动与命令更新方法，以及受管 Claude 连接的请求方法，只接受上述两个精确版本。卸载时关闭桥接并撤销包装；已启动进程的环境不会回滚，停用后可重启 DSH。若上游升级，需重新适配并复测。

## 开发验证

Windows、Node 24.22.3+：`npm ci --ignore-scripts`、`npm test`、`npm pack`。

测试在临时用户目录运行真实管理器、Cordis、DSH 工具注册表、NTR 会话创建和本地 Echo MCP；使用本地 ACP 测试进程检查启动环境、新建及恢复会话参数、补全和卸载。另可运行 `node test/check-codex.js`，用本机 Codex 的 `app-server` 检查同一条路径规则是否使测试技能从启用变为禁用。该检查直接传入配置，不经过 ACP 适配器。以上验证不调用商业模型，不等于完整桌面端实测。
