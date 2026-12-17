# dsh-ntr-skill-mcp-bridge

在 Awoodwhale 的管理页或输入框里控制 NTR 外部 CLI 通过 `dsh-managed` 获得的 Skill 和 MCP 工具。v0.3.0 新增 Agy 原生技能逐项过滤，保留 Codex、Claude 和原有桥接。插件不移动技能，不改项目清单、CLI 全局配置或上游安装文件，不改变单独从终端启动的 CLI。

## 安装与试用

1. 在同一 DSH profile 内启用 `dsh-ntr@0.7.1` 和 `@awoodwhale/dsh-skill-mcp-manager@0.2.0`，保持管理器的挂载功能开启。按 DSH 0.3.0-rc.3 验证。
2. 在 DSH 插件管理中使用 `github:Tatakaisama/dsh-ntr-skill-mcp-bridge#v0.3.0`，或填入 `dsh-ntr-skill-mcp-bridge-0.3.0.tgz` 的**完整绝对路径**。可从 `v0.3.0` 标签源码目录运行 `npm pack` 生成该文件，无需构建。升级时替换旧版，不要同时启用两份。安装依赖需要正常访问 npm。不要链接包含开发依赖的源码目录，否则可能加载第二份 NTR，导致桥接不生效。
3. 重启 DSH，**新建** NTR 主会话，选择信任的、支持 ACP 下发 stdio MCP 的本地 CLI。原有共享进程中的会话不会自动迁移。无需开启 NTR 的内置 `dsh-skills` 或宿主 MCP 同步。
4. 在管理器中打开一个仅在 DSH 存在的测试 Skill，发送：「请调用 dsh-managed 的 skills_list，列出可用技能，并用 skills_read 读取指定技能。」临时关闭它再试一次。MCP 可用同样方式验证一个只读工具。

## 过滤原生技能

直接把技能复制到 `<项目根>/.agents/skills/<目录>/SKILL.md`，无需用管理器创建。在 **SKILL管理 → 项目技能 → 选择项目 → 通用 Agent** 中关闭对应技能，随后**新建 NTR 主会话**。重新开启后也请新建会话。无需寻找单独的「原生技能」开关。项目根由管理器确定：最近包含 `.git` 的祖先目录，没有则为当前工作目录。

| 入口 | 行为 |
| --- | --- |
| NTR `agent/skills` 菜单 | 按名称过滤扫描结果，读取当前会话开关，不改共享扫描缓存。不会主动给 CLI 增加扫描目录。 |
| Codex ACP | 启动时将管理器返回的实际技能文件路径作为禁用规则合并进子进程 `CODEX_CONFIG`，同时过滤 ACP 发布的 `$技能名` 补全。 |
| Claude Agent ACP | 在 `session/new`、`session/load` 的 `_meta.claudeCode.options.settings.skillOverrides` 中按名称设置 `off`。同名的其他来源也可能被隐藏。 |
| Agy ACP | 默认给 `agy acp` 的独立进程添加原生 `skills.json` 排除清单。只排除关闭的技能目录，打开的工作区技能仍由 Agy 原生发现，无需先调用 MCP。 |
| 其他 CLI | 仅过滤 NTR 菜单和桥接，不改 CLI 原生发现。 |

原生设置只同步项目中有效技能的持久开关（含整组关闭、单项例外和禁止模型调用）。单回合开关只影响桥接和重新请求的技能菜单，不改变运行中的 CLI。菜单可能缓存；Codex 自己的 `/skills` 文本列表也可能列出已禁用项。CLI 必须支持对应 ACP 配置，无法识别的包装脚本不会获得原生设置。管理器返回错误、需要合并的 `CODEX_CONFIG` 无效或 Claude 设置不是对象时，相关启动或会话请求会报错，以免覆盖已有配置。可用 `nativeSkills: false` 恢复 v0.1.0 的纯桥接模式。

### Agy 使用说明（v0.3.0）

- 启动时按管理器返回的实际文件夹名排除，不使用 `SKILL.md` 里的 `name` 猜目录。只处理管理器识别的项目 `.agents/skills/<目录>/SKILL.md`，不会把独立 `.md` 文件的父目录当作技能。没有禁用项就不添加目录。
- 有禁用项时，在系统临时目录中为该进程创建独立目录，仅写入 `.agents/skills.json`，通过 `--add-dir` 追加到工作区。保留已有 `--add-dir` 和项目原来的清单。新目录对该 Agy 进程可见，连接关闭、启动失败或插件卸载时清理。异常退出可能留下临时文件。
- 排除项不是绝对路径限制，其他来源同目录名的技能也可能被排除；插件、旧版全局目录中的同名技能可能仍然可用。Agy 原生发现和 `dsh-managed` 并存，桥接仍可提供 DSH 专有技能和 MCP 工具。
- 从 v0.2.0 升级时，如配置了 `agyBridgeOnly: true`，建议移除或设为 `false`。旧选项仍会尝试附加 `--include-default-customizations=false`（已有显式设置优先），可能影响其他自定义内容，在 Agy 1.5.32 上也不能保证隐藏原生技能。新版的逐项过滤不依赖此选项。

## 原有桥接的生效范围

- 管理器决定全局、项目、会话、单回合开关和同名覆盖。`skills_list` 列出可供模型调用的技能；`skills_read` 返回正文与相对资源基准目录。它不是原生斜杠菜单，CLI 是否主动读取由模型决定。
- 仅转发管理器已挂载、且当前 DSH Agent 的工具注册表实际提供的 MCP 工具。通过 `tools.execute` 走宿主权限检查，保留工具参数 schema，当前只转发文本结果，不支持非文本内容、MCP prompts 或 resources。不会另起一份后端 MCP 服务。
- 每次调用重新检查权限与开关。关闭后旧入口也无法新发起调用；不取消已提交的调用，也不能清除已经进入上下文的文字。插件会发工具清单变更通知，若 CLI 缓存清单或重启了 stdio 子进程，请新建会话。
- 上表范围之外的原生 Skill、原生 MCP、NTR 私有/共享 MCP 和内置 `dsh-skills` 均是独立来源。若同名能力仍在，先检查这些入口。桥接不拦截文件读取，也不是安全沙箱。
- 仅在 NTR 主会话注入 `dsh-managed`。不处理子代理、探测、匿名或直接 RPC 会话。已有同名 MCP 时保留原服务器。NTR 的单 Agent `skillsMcpEnabled: false` 或 `sharedMcpEnabled: false` 分别禁止桥接对应类别。

## 配置与运行成本

默认对所有符合条件的主会话启用。**只给可信 CLI 开放**：它能在当前会话的提示执行期间请求管理器允许的工具和技能。可在该插件的 Cordis 行下添加配置，例如只对以下 NTR Agent 开启：

```yaml
config:
  agents: [codex, claude, agy]  # 填实际 NTR Agent ID；不写为全部，[] 为不接入
  skills: true
  mcp: true
  nativeSkills: true   # 默认开启，依赖 skills 和该 Agent 的技能桥接
  agyBridgeOnly: false # 旧版兼容参数；原生逐项过滤不需要开启它
```

为防止多个会话共用同一 CLI 工具集，桥接让 NTR 按主会话单独分配进程，可能增加内存、启动时间，并影响依赖共享进程的 fork 功能。不打开代理委派。通过回环地址、随机端口和两分钟内有效的一次性连接凭据连接 stdio 转发进程；服务器配置和密钥不作为启动参数传递给 CLI。仅支持能访问同一本机运行时和回环网络的 CLI。

本插件在进程内临时包装 NTR 的会话路由、MCP 列表、技能扫描、启动与命令更新方法，以及受管 Claude 连接的请求方法，只接受上述两个精确版本。卸载时关闭桥接并撤销包装；已启动进程的环境不会回滚，停用后可重启 DSH。若上游升级，需重新适配并复测。

## 开发验证

Windows、Node 24.22.3+：`npm ci --ignore-scripts`、`npm test`、`npm pack`。

安装了 `agy.exe` 时可运行 `node test/check-agy.js`。已用 Agy 1.5.32、真实管理器和 NTR 在临时用户目录验证新建、单项关闭、重新开启和 `session/load` 恢复的原始 ACP 命令列表，以及独立进程与清单清理。该测试不发送模型提示，不验证每轮实际模型上下文或运行中热切换。

测试在临时用户目录运行真实管理器、Cordis、DSH 工具注册表、NTR 会话创建和本地 Echo MCP；使用本地 ACP 测试进程检查启动环境、新建及恢复会话参数、补全和卸载。另可运行 `node test/check-codex.js`，用本机 Codex 的 `app-server` 检查同一条路径规则是否使测试技能从启用变为禁用。该检查直接传入配置，不经过 ACP 适配器。以上验证不调用商业模型，不等于完整桌面端实测。
