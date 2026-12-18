# PrivateServe 进阶参考

[返回首页与使用教程](../README.md) · [启动](#启动) · [CLI 配置](#cli-配置) · [多来源模型池](#多来源模型池) · [数据与配置](#数据与配置) · [历史版本说明](#历史版本说明)

## CC Switch 快速接入

Windows x64 版从 [CC Switch v4.0.56 源码](https://github.com/farion1231/cc-switch/tree/9b6e62e8c4303783a14e6961db6cb5cda53471d7) 构建内嵌管理器，沿用其本机配置与数据库。侧栏选择 **CC Switch → 管理器**，即可在同一窗口管理供应商、路由、MCP、Skills 和提示词。切换到其他页面时管理器保持运行。请先退出单独安装的 CC Switch，避免多个实例同时操作配置。需要 Windows WebView2 运行环境。

在模型广场点击“CC Switch”，选择客户端并核对地址，点击“生成专用密钥并导入”。应用会通过本机命名管道传入新的网关密钥，原始上游密钥不参与导入。在内嵌管理器中核对并确认，可选择立即切换。若取消，请从“API 密钥”撤销对应的新密钥。每次导入都会创建新的配置。

Claude Code 和 Claude Desktop 使用 Anthropic Messages。Codex 使用 QuWork、Free-LLM 或包含这两类成员的模型池时直连 Responses，其他来源的 Codex 与 Grok Build 通过 CC Switch 的本地路由转换为 Chat Completions，Claude Desktop 也需要本地路由映射模型。其余快捷入口使用 OpenAI Chat Completions。Gemini CLI 要求原生 Gemini 接口，可在管理器中另行配置供应商。网页版不加载原生管理器。

### 构建内嵌组件

在 GitHub Actions 运行 Embedded CC Switch 工作流，下载并解压 PrivateServe-Panel 构建产物到 `release/embedded/PrivateServe-Panel.exe`，再运行 `npm ci` 和 `npm run dist`。本地重建时可使用工作流中的固定提交和工具链，对全新的上游源码执行 `node embedded/prepare.cjs 上游源码目录`，然后在该目录运行 `pnpm install --frozen-lockfile` 和 `pnpm tauri build --no-bundle`，将生成的 cc-switch.exe 放在上述路径并改名。上游代码遵循 [MIT 许可证](../CC-Switch-LICENSE.txt)。

## 夸克 KBot

在「来源与账号 → 夸克 KBot」点击「连接夸克 KBot」，在夸克浏览器完成登录后点击「刷新积分」。账号页分别显示当前可用额度、5 小时和 7 天剩余额度，以及各自的额度上限。未提供的数值用「—」表示。点击「查看模型」可进入已筛选的 `kbot/` 模型目录。连接概况保留账号状态与管理入口。未安装夸克时，账号页提供官方下载入口。KBot 的登录与请求签名依赖夸克浏览器内核，因此需要安装夸克。

KBot 支持 OpenAI Chat Completions 和 Anthropic Messages 的文本对话，流式与非流式均可用。KBot 接入基于 [magpie-quark-kbot](https://github.com/Johorion/magpie-quark-kbot) 的 MIT 许可代码，许可文件位于 `kbot-adapter/LICENSE`。KBot 的接口和签名方式是非公开协议，可能随夸克更新变化。

## 启动

安装版：从 [GitHub Releases](https://github.com/luocuiyu/PrivateServe/releases) 下载并运行安装包，之后从开始菜单打开。PrivateServe 启动后会自动在后台加载内嵌 CC Switch，主页可以直接使用。退出程序或重启安装更新时，先通知 CC Switch 清理路由，再关闭由 PrivateServe 启动的本机网关。独立运行的网关由原启动方管理。

在 **界面设置 → 窗口与启动** 中可以调整两项行为。

- **点击右上角 × 时** 默认最小化到托盘，网关和 CC Switch 继续运行。双击托盘图标恢复窗口，右键菜单可以完全退出。也可以选择“退出程序”。升级会保留你之前保存的选择。
- **开机自动启动** 默认关闭。在 Windows 安装版中开启后，下次登录 Windows 时 PrivateServe 会启动到托盘。手动打开应用仍会显示主窗口。

**恢复默认显示** 仅重置字体和缩放为系统默认字体和 120%，保留窗口与启动设置。

源码运行：需要 Node.js 20 或更新版本，执行 `npm install` 和 `npm start`。双击 `start.cmd` 可单独启动网页版后台。

服务只监听 `127.0.0.1`。管理页可以生成、重新生成和撤销 API Key；完整 Key 会在弹窗中显示，用户复制后自行关闭。旧 Key 无法找回，可以重新生成，但重新生成后旧 Key 立即失效。Key 的 SHA-256 摘要保存在 `%USERPROFILE%\.local-model-gateway\api-keys.json`，原始 Key 不落盘。

## CLI 配置

支持 Anthropic Messages API：

```text
ANTHROPIC_BASE_URL=http://127.0.0.1:8780
ANTHROPIC_API_KEY=<在管理页生成的 Key>
```

客户端可使用 `GET /v1/models` 和 `POST /v1/messages`。模型 ID 来自已连接的上游目录，也支持 `config.json` 里的别名映射。

“模型广场”会合并原始模型 ID 相同的线路。可先按来源筛选，再选择需要调用的线路。点击 ID 旁的复制图标可获取完整调用 ID。

点击“测试”会发送简短请求，显示模型状态、耗时或上游错误。“测试全部”覆盖所有来源和分页，包括筛选范围外的模型，最多同时发送两个请求。点击“停止测试”后等待已发出的请求结束，不再启动新的测试。

大部分厂商图标选自 [Lobe Icons](https://github.com/lobehub/lobe-icons) `@lobehub/icons-static-svg` 1.106.0，按 MIT 许可证随安装包附带；许可证见 `vendor-icons/LOBEHUB-LICENSE.txt`。Particle AI 与 Recursive AI 的图标取自各自官网 [Particle](https://particle.ai/) 和 [Recursive](https://recursive.com/)；自动路由与未标明厂商使用本项目绘制的通用图标。

OpenAI Chat Completions 兼容入口为 `POST http://127.0.0.1:8780/v1/chat/completions`，Base URL 填 `http://127.0.0.1:8780/v1`，API Key 填管理页生成的 Key。不同来源的流式行为不同。WorkBuddy 先收集完整上游回复，长回复的首字延迟较高。Kilo 支持直接透传。

## Kilo 免费模型

借鉴 [dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model) 使用的 Kilo 公开免费模型通道，网关直接连接 Kilo API，不通过 DSH、本机插件进程或插件 Key。可用模型从上游实时读取，仅显示 `isFree` 模型；数量和可用性以当前上游返回为准。

模型 ID 以 `kilo/` 为前缀，例如 `kilo/kilo-auto/free`。同一把本机 API Key 可通过 Anthropic Messages 或 OpenAI Chat Completions 调用。两种格式的流式输出均可使用；Anthropic 请求会转换成 Kilo 的 OpenAI Chat 格式。模型广场中的“测试”会发送一条短请求；限额或网络错误会显示在测试结果里。

Kilo 免费模型无需上游 Key，但需要联网。上游公开目录标注免费模型的提示词可能被记录或用于改进服务，请勿提交敏感信息。

## AMD Radeon 免费模型

借鉴 [dsh-amd-free-model](https://github.com/jiuge613/dsh-amd-free-model) 的公开免费模型识别方法，网关直接连接 AMD Radeon Token Factory，不运行 DSH 插件。模型 ID 以 `amd/` 开头。目录从 AMD 的 `public_free` 分区实时读取，并逐个核对模型详情的免费分区、免费端点和共享 API 属性；付费专用实例不进入模型列表。AMD 目录可在未配置 Key 时浏览。

使用前在“来源与账号”的“连接概况”打开“获取免费 Key”，登录 AMD 账号生成 Key，再粘贴到软件中保存。软件会先调用 AMD 模型接口验证 Key，成功后将其保存在 `%USERPROFILE%\.local-model-gateway\amd-api-key.json`，不会向本机 CLI 显示。CLI 继续使用软件生成的本机 API Key，可通过 OpenAI Chat Completions 或 Anthropic Messages 请求 AMD 模型；流式响应直接转发。模型测试会发送一条短请求。AMD 公开目录中的积分数值是相对用量，并非本软件展示的积分倍率，因此倍率列显示“未提供”。

## 本机 OpenCode 免费模型

需要本机安装并已配置 OpenCode CLI。网关会自动启动一个只监听随机本机端口的 OpenCode 服务，使用临时密码连接，退出网关时关闭该服务。模型列表从本机 OpenCode 获取，只显示其已连接的免费文本模型。模型 ID 以 `opencode/` 开头，例如 `opencode/mimo-v2.6-flash-free`。CLI 仍使用本软件生成的 API Key 和原有 Base URL。

OpenCode 免费模型通过本机 OpenCode 的会话 API 调用，避免直接从外部客户端访问免费推理接口而收到 `429 FreeUsageLimitError`。支持 OpenAI Chat Completions 和 Anthropic Messages 的纯文本请求；响应会在 OpenCode 完成生成后一次性返回，流式请求也会在完成后发送结果。目前不支持客户端工具调用、图片或文件，遇到这类请求会明确报错。每次请求使用独立临时会话并在结束后删除；OpenCode 在独立临时工作目录运行，禁用命令执行、文件写入和联网工具。上游自身的免费额度和限流仍然适用。

## Free-LLM Router

安装包内置 [Free-LLM Router](https://github.com/nejib1/Free-LLM) 1.3.0 的本地服务和模型目录。启动网关时会在随机本机端口启动 Router，不需要另外安装 Node、DSH 或单独运行 Router。管理页的“配置 Free-LLM 供应商 Key”会打开 Router 自带的本地管理页；可以添加 Groq、Gemini、OpenRouter 等供应商的免费 Key。Router 会将这些 Key 加密保存在 `%USERPROFILE%\.local-model-gateway\free-llm\`。没有供应商 Key 时，目录中仍可列出 Router 当前可用的访客模型和 `auto` 自动路由配置；具体可用性与额度由上游决定。

Free-LLM 模型使用 `free-llm/` 前缀，例如 `free-llm/auto`、`free-llm/auto:coding`。CLI 继续使用本软件生成的 API Key 和原有 Base URL，可调用 Anthropic Messages、OpenAI Chat Completions 和 OpenAI Responses (`POST /v1/responses`)；软件内部再转发到 Router。`free-llm/auto` 会按 Router 的策略选择模型，失败时尝试其他可用免费上游。模型测试结果显示当前一次实际请求的状态。供应商 Key 不写入本机网关的 Key 列表，也不会随模型列表返回。

## 多来源模型池

借鉴 [XDTrees/dsh-xdpool](https://github.com/XDTrees/dsh-xdpool) 的模型链路思路，软件在“模型池”页提供独立的多来源模型池。默认组和自定义分组均保留已有成员，分组数和组内模型数不再设置固定上限。

点击「新建分组」，填写名称。可以保留自动生成的 ID，也可以把后缀改成 `coding`，得到 `pool/coding`。按名称、账号、来源或调用 ID 搜索，跨来源勾选多个模型，用「只看已选」核对后提交。通过分组索引搜索组名、ID 或成员，点「添加模型」可继续补充成员。也可以从模型广场选中线路，加入已有分组或直接创建新组。

在分组索引中点击图钉置顶或取消置顶，可按名称、模型数量或自定义顺序显示。拖动行首的六点把手可调整同一置顶状态下的分组顺序，自动切换到自定义排序。分组显示顺序保存在本机界面中，不改变跨组调用顺序。拖动右侧模型行的把手则会保存新的组内调用顺序。也可以聚焦把手后用方向键调整。

模型广场仅展示非空自定义组。跨组入口 `pool/auto` 仍可从模型池页面复制，也可在 CC Switch 或 API 中使用。

添加模型后，复制分组 ID 填入客户端的模型栏或 API 请求的 `model` 字段。调用 ID 创建后固定，重命名仅改变显示名称。例如在 `POST /v1/chat/completions` 中使用下面的请求体。

```json
{"model":"pool/group-1","messages":[{"role":"user","content":"你好"}]}
```

- **独立分组** 只会调用该组内兼容请求协议的模型。「轮询」每次请求更换起点，「顺序优先」每次从第一项开始。两种模式遇到选中的错误都会尝试下一项，流式输出开始后不再切换。
- **故障切换** 新建时或选中组后可设置。最大切换次数不含首次调用，填 2 最多调用 3 个不同模型，填 0 只调用一次，留空最多尝试一轮。每条线路只试一次。每次等待响应头可设 1 到 600 秒，整个路由仍受 600 秒总超时限制。
- **默认值** 新建组默认轮询、切换 2 次、每次等待 45 秒。默认对限流、额度不足、授权错误、模型不存在、连接异常、超时和其他服务错误切换，400、422 等其他错误默认停止。按本地网关收到的状态码判定。旧组未单独设置时保留原来的轮询和失败后尝试一轮的行为。
- **跨组调用** `pool/auto` 覆盖默认组及所有自定义组，按跨组路由设置调度，不使用各组的独立故障切换配置。

此功能由本软件独立实现，不安装或运行 DSH 插件。XD Pool 仓库中的 77 家供应商目录并不表示这些模型都能免费调用；其中多数需要各自的 Key，有些还需要付费。当前模型池只使用本软件实际接入、且由用户加入的模型。配置保存在 `%USERPROFILE%\.local-model-gateway\source-pool.json`。

### 扩展上游来源

在“来源与账号”的“扩展上游”中可选择 OpenRouter、Groq、Cerebras、Mistral、DeepSeek、Together AI、Fireworks AI、Hugging Face、Ollama、LM Studio、llama.cpp 模板，或填写自定义 OpenAI 兼容接口。输入来源的 API Key 后，点击“保存并获取模型”，软件会请求该来源的 `GET /models`，把实际返回的模型列入“模型广场”的“扩展上游”分类。如果来源没有模型目录，可手动填写其模型 ID。模型使用 `ext/<来源 ID>/<上游模型 ID>`，例如 `ext/openrouter/某模型 ID`；可直接通过本机 API Key 调用，也可加入 `pool/auto`。模型测试会发送短请求以验证实际调用。部分来源需要账号、额度或付费，添加来源本身不代表其模型已经可用。

上游 Key 保存在 `%USERPROFILE%\.local-model-gateway\external-upstreams.json`，管理接口只返回是否已配置 Key，不回传明文。此功能参考 [XD Pool](https://github.com/XDTrees/dsh-xdpool) 的聚合来源思路，独立于 DSH 运行；当前支持 OpenAI 兼容上游，不包含 XD Pool 的全部登录渠道或供应商注册表。

## WorkBuddy 凭据

WorkBuddy 是可选来源。在「来源与账号 → WorkBuddy」点击「国内版登录」或「国际版登录」，在浏览器中授权。登录链接 10 分钟有效。软件会等待授权结果，按所选地区保存账号并在到期前尝试续期。登录不要求开启多账号或安装 DSH。

账号池分地区显示账号、最近请求状态和故障切换次数。点击对应地区的登录按钮可以继续添加账号。关闭自动轮换后，点「设为当前」选择该地区的默认账号。关闭多账号后仍保留其他账号，默认模型只走指定账号。

同一区域启用自动轮换时，请求按账号轮换；遇到 401、402、403、429 或连接失败，会在尚未向 CLI 返回内容前尝试下一个账号。模型目录也会在当前账号读取失败时尝试其他账号。已经开始返回流式内容的请求不会中途切换账号。WorkBuddy 模型名称以 `【自动轮换池】` 或 `【账号名称】` 开头；多账号模式下还列出每个账号的专属模型 ID（例如 `cn/<账号 ID>/<模型 ID>`），选择这种 ID 会固定使用该账号，不受自动轮换开关影响。旧的 `cn/<模型 ID>` 和 `global/<模型 ID>` 继续可用。

“WorkBuddy”页同时显示国内版与国际版指定账号的剩余积分、总额和套餐明细；多账号积分不会相加。刷新目录时重新读取。未登录或上游积分接口不可用时，会分别显示该地区的错误，不影响其他来源。

仍可手动导入包含 `auth.accessToken` 和 `auth.refreshToken` 明文字符串的旧版凭据 JSON。凭据保存在 `%USERPROFILE%\.local-model-gateway\workbuddy-vault\`。桌面端新版 `.info` 文件含 `$wbEncrypted` 加密对象，不能直接导入。未登录时，其他模型来源及本机 API Key 功能照常工作。

API Key 是本地网关凭据，与 WorkBuddy 上游登录凭据分开。每个请求通过 `Authorization: Bearer <key>` 或 `x-api-key: <key>` 校验。

## 数据与配置

- `config.json`：监听端口、默认区域和模型别名。
- `%USERPROFILE%\.local-model-gateway\api-keys.json`：仅保存本地 API Key 的哈希和展示元数据。
- `%USERPROFILE%\.local-model-gateway\workbuddy-vault\`：可选的 WorkBuddy 凭据，按国内版和国际版分目录保存。
- `%USERPROFILE%\.local-model-gateway\workbuddy-pool.json`：账号池开关、指定账号和显示名称。
- `%USERPROFILE%\.local-model-gateway\amd-api-key.json`：AMD Radeon 上游 API Key。
- `%USERPROFILE%\.local-model-gateway\free-llm\`：Free-LLM Router 的加密供应商 Key、目录缓存与状态。
- `%USERPROFILE%\.local-model-gateway\source-pool.json`：多来源模型池的模型顺序与分配方式。

## 更新

桌面程序启动后自动检查更新。右上角的更新提示可以选择「立即更新」或「稍后」，也可按 Esc 收起。提示默认显示 12 秒，切换页面时收起，同一版本本次运行期间不再弹出。可随时进入「软件更新」手动检查、下载并重启安装。更新渠道的选择会保存在当前 Windows 用户的应用数据目录。

- **自动选择** 同时检查 GitHub 和 Gitee，优先采用版本较新的一方。同版本优先使用 Gitee，两边的安装包校验值不一致时停止更新。下载失败后在当前渠道重试一次，仅在另一个渠道提供同版本、同校验值的文件时切换。
- **Gitee 国内源** 只访问 Gitee。程序验证更新清单签名，按序读取分片，在下载过程中合并并校验完整安装包。无需登录 Gitee。
- **GitHub 官方源** 只使用 GitHub Releases。选择渠道后会立即重新检查。

v0.16.1 及更早的正式安装包只内置 GitHub 更新。如无法访问 GitHub，请先从 [Gitee 发行版](https://gitee.com/luocuiyu/PrivateServe/releases) 手动下载带有新渠道选择功能的版本。下载所有编号分片，按发行说明合并后核对完整文件 SHA-256。仅下载源码压缩包无法安装桌面程序。

### 同步发行版

在 Windows 发布机上使用 PowerShell 7.4 或更高版本、GitHub CLI 和当前用户保存的发布密钥。先用 `npm run dist` 构建，在 GitHub 正式发布，再把同一提交和版本标签同步到 Gitee。请使用同一份构建产物，重新打包可能改变校验值。

```powershell
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
./scripts/mirror-gitee.ps1 -Version $version -BuildDirectory release -Publish
```

省略 `-Publish` 只核对 GitHub 正式版并在本机生成分片和签名清单。发布时，脚本验证标签、上传预览版附件，逐个匿名下载并校验通过后再转为正式版。中断后可继续同一预览版，已发布的正式版不会被覆盖。脚本不会删除历史附件，发布前请确认仓库剩余容量。

令牌和签名私钥保存在发布机的 `%LOCALAPPDATA%\PrivateServe-Release`，由 Windows 当前用户加密保护。客户端只带 `gitee-release.pub` 公钥。迁移发布机前请妥善备份签名密钥，单独复制加密文件到另一个账户无法恢复签名能力。清单签名用于验证镜像内容，与 Windows 安装包代码签名是两项独立检查。

应用 ID 与 `%USERPROFILE%\.local-model-gateway\` 数据目录沿用旧版，以便升级后继续使用已有的本机 Key、账号和模型池配置。

## 历史版本说明

以下按版本保留功能细节和当时的限制。不同版本的入口或支持范围可能有变化，当前操作以首页教程和软件内的「操作指引」为准。

### v0.16.0 账号登录、每日积分与主题同步

- 在「来源与账号 → 更多账号」选择 KroWork 国内版或国际版，点击「浏览器登录」。两个地区独立管理账号、模型与余额。国内版保留「短信 / 邮箱」入口，原有国际版账号默认停用。
- 在「界面设置」切换浅色、深色或跟随系统，内嵌 CC Switch 即时同步，独立版的主题设置保持不变。
- WorkBuddy 和 KroWork 国内版支持逐账号领取每日积分。奖励金额和参与资格以平台返回的结果为准。

#### 每日积分快捷领取

在「来源与账号 → WorkBuddy」或「来源与账号 → 更多账号 → KroWork 国内版」点击账号名旁的「领积分」，也可以到「积分中心 → 签到管理」逐个领取。两个入口共用当次窗口的领取状态。仅支持这两家的国内版账号，按北京时间跨日重置显示。未点击时不会发起签到，不改变当前指定账号和轮换设置。

先查询活动状态，只有明确可领时才提交。已领取或领取成功后刷新该账号余额。结果不明时可在官方客户端核对，重试时会再次查询状态。奖励金额和活动资格以上游为准。WorkBuddy 如要求客户端验证，请在官方客户端头像菜单的「Buddy 加油站」领取。两个平台的快捷领取均通过模拟测试，尚未用真实账号验证。

### v0.15.1 工作区与交互更新

- 账号移除、密钥撤销、分组删除和批量测试改用应用内确认框。默认选中「取消」，按 Esc 或点击确认框外部可取消。新生成的密钥只展示一次，需要明确点击「我已保存，关闭」。
- 成功与错误提示在窗口顶部居中显示，多条提示等宽排列，可单独关闭。相同提示会合并，错误信息保留更久。悬停、键盘聚焦、窗口隐藏或打开对话框期间暂停计时。界面动效跟随系统的减少动画设置。
- 等待 WorkBuddy 浏览器授权时可点击「取消登录」，取消后本机停止轮询。桌面端 QuWork 登录仍使用独立窗口确认授权。

#### 工作区使用说明

- **运行概览** 支持今日、近 7 天和近 30 天的请求趋势。成功率和平均首字耗时随所选时段变化，今日 Token 始终只算当天。流式请求按首个内容片段统计，非流式请求使用完整响应时间。历史记录最多保留 30 天或 10,000 条。
- **模型广场** 通过相同的原始模型 ID 聚合线路，可切换来源、卡片和列表。复制、收藏、测试、加入默认模型池和接入 CC Switch 都作用于所选调用 ID。测试可能消耗上游额度。近 24 小时按小时显示调用结果，绿色表示全部成功，黄色表示部分失败，红色表示全部失败，灰色表示无记录。输出速度按已上报输出 Token 的成功请求总耗时计算，含首字等待时间。
- **来源与账号** 和 **积分中心** 分平台展示已启用账号的余额，部分账号无法查询时会标注。可分别或批量刷新。到期页仅统计 QuWork 返回了确切到期时间的限时和订阅积分。流水页展示最近 100 条本机已知消耗与 QuWork 当日签到记录，未上报的数据不参与计算。
- **服务健康** 每 5 秒检查进行中的请求，展示账号异常、模型冷却、连续失败和最近 24 小时的调用结果。模型池的故障降级仍由「优先使用近期可用模型」开关控制。
- **界面设置** 可以切换浅色、深色和跟随系统，默认跟随系统。内嵌 CC Switch 管理器实时同步主界面配色，无需重启。独立版 CC Switch 的主题偏好保持不变。

### v0.14.0

- Windows 桌面版新增 KroWork 国内版短信验证码和邮箱密码登录。此版本暂停国际版接入并保留已有账号记录。
- 模型测试失败时区分计费限制、授权失效和网络问题，提供账号余额信息。
- 优化「界面设置」，默认关闭窗口时最小化到托盘。新增开机自动启动开关，默认关闭。

#### 更多账号与模型路由

进入「来源与账号 → 更多账号」，选择平台和地区，在官方授权页完成登录。使用设备码时请核对页面上的验证码。授权只用于当前平台和地区。Windows 使用当前用户的 DPAPI 加密保存账号记录，其他系统仅在本次运行期间有效。

| 来源 | 授权条件 | 模型 ID 前缀 |
| --- | --- | --- |
| 玻尔 Bohrium | Windows x64 版内置官方 CLI 3.1.0，使用[设备码登录](https://bohrium-doc.dp.tech/docs/bohrctl/auth/) | `bohrium-cn/` |
| MiniMax Code | 国内版和国际版分开登录，采用 [MCode 公共设备授权流程](https://github.com/MiniMax-AI/minimax-code/tree/main/packages/oauth-core) | `minimax-cn/`、`minimax-global/` |
| KroWork 国内版 | 浏览器登录，Windows 桌面版另支持短信验证码和邮箱密码登录 | `krowork-cn/` |
| KroWork 国际版 | 浏览器登录，模型和积分独立于国内版 | `krowork-global/` |
| 华为 CodeArts | 华北北京四的 [IAM 身份中心](https://support.huaweicloud.com/api-identitycenter/StartDeviceAuthorization.html) 用户门户。选择具有 CodeArts 权限的委托，临时授权到期后重新登录 | `codearts-cn/` |

在账号旁直接查看和刷新积分。在「⋯」中指定、重命名、停用或移除账号。指定模式仅使用选中的账号，开启轮换后按模型和协议选择账号。限流或权限不足时不会换号重试。重新登录同一身份会更新授权并保留备注名。移除只清除本机记录。

**KroWork 国内版账号登录**

在 Windows 桌面应用的「来源与账号 → 更多账号 → KroWork 国内版」点击「短信 / 邮箱」。选择中国大陆手机号，点击「发送验证码」并填写六位短信验证码，或切换到「邮箱密码」。无需安装 KroWork 或输入应用 ID。验证码发送间隔为 60 秒，登录窗口有效期从发起验证起算五分钟。

此入口使用随安装包分发的非官方 [magpie-krowork 0.1.5](https://github.com/pigman18/magpie-krowork/tree/eb4b4dac50feb4a9fc35d851a6b595e664bba6ec) 登录插件（MIT）。请仅使用自己的账号。插件在本机向 KroWork 国内版验证身份。PrivateServe 不保存密码或短信验证码，登录凭据随账号加密保存。需要由桌面应用启动本机网关，独立运行的网页服务不接收这些登录信息。额外的人机验证和平台限制可能导致登录失败。此方式仅做过模拟测试，尚未验证真实账号。

**KroWork 浏览器登录**

在「来源与账号 → 更多账号」选择 KroWork 国内版或国际版，点击「浏览器登录」。确认浏览器中的域名为国内版 `auth.krowork.com` 或国际版 `auth.kro.work`，在授权页登录。若浏览器未自动打开，可点击「在浏览器中授权」。保持 PrivateServe 授权窗口打开，五分钟内完成确认。授权返回后，PrivateServe 校验身份、获取模型目录并查询余额。自动续期取决于上游是否签发刷新令牌。

这是非官方兼容功能，使用 KroWork 桌面客户端的公开标识 `krow-app` 和 PKCE S256。授权结果由本机 PrivateServe 接收，无需安装 KroWork 或手填 ID。两个地区共用临时回调 `http://127.0.0.1:17321/callback`，一次只能进行一个浏览器登录。若端口占用，请先完成或取消另一个登录。请勿粘贴或转发授权链接。已验证两地登录页可打开，登录后的流程使用模拟账号测试，实际授权和模型权限取决于上游。

国内版与国际版使用独立的账号池和模型前缀。此前暂停的国际版账号默认停用，需手动启用或重新登录。每日领积分仍仅支持 KroWork 国内版。

**发布者配置**

- 使用独立注册的应用时，在 [KroWork 支持](https://krowork.com/docs/support) 确认授权及模型访问权限。将获准随 PrivateServe 分发的公开客户端 ID 填入 `platforms/krowork-clients.json` 的 `cn` 或 `global` 字段后打包，点击「自定义授权」使用。仅填写公开标识，切勿包含密钥。也可通过「高级设置」单独授权。
- 登记回调地址 `http://127.0.0.1:8780/oauth/krowork/cn/callback`，启用授权码流程、PKCE S256、RS256 身份令牌和 `openid profile` 权限。自定义端口时以「高级设置」显示的地址为准。

也可在启动网关前设置 `PRIVATESERVE_KROWORK_CN_BROWSER_CLIENT_ID` 作为自定义授权的默认应用 ID。`PRIVATESERVE_KROWORK_CN_CLIENT_ID` 仍用于设备码登录。国际版将变量中的 `CN` 改成 `GLOBAL`，自定义回调路径中的 `cn` 改成 `global`。两种登录方式可以同时配置。

**玻尔使用说明**

- 每次授权使用独立的 CLI 目录。官方 CLI 在当前用户的 `.local-model-gateway/bohr-profiles` 下管理登录状态，PrivateServe 不读取日常 CLI 配置。移除账号时同步清理对应目录。
- 「刷新光子」更新[光子余额](https://bohrium-doc.dp.tech/docs/bohrctl/billing/)和候选模型。候选模型来自 `bohr models list`，目录为空或无权访问时使用[官方聊天默认模型](https://bohrium-doc.dp.tech/docs/bohrctl/chat/) `bohrium-cn/gpt-5-nano`。目录可见不保证账号拥有调用权限。
- 使用本机 `/v1/chat/completions` 或转换后的 `/v1/messages` 发送文本。网关通过官方 CLI 调用聊天接口并指定使用光子，测试和调用可能消耗光子。请求体临时保存在账号目录，调用结束后删除。暂不支持图片、工具和 Responses。流式客户端在完整答案生成后一次收到文本。

玻尔已验证设备码申请、等待和取消。以上新增来源登录后的账号、余额、模型与对话流程已通过模拟测试，尚未用真实账号逐一验证。讯飞星辰和小浣熊尚未接入独立登录。

原「模型平台」标签和手动配置页已移除。原有配置和模型 ID 继续有效。在「更多账号」底部展开「旧版配置」可停用或移除旧连接。没有旧配置时不显示此项。

### v0.12.1

WorkBuddy 账号池顶部新增独立的「国内版登录」和「国际版登录」。两个地区分别显示等待授权、重新打开登录页和登录结果。一个地区等待授权时仍可登录另一个地区。「凭据导入到」仅影响文件导入。

### v0.12.0

#### 来源与账号

- QuWork 和 WorkBuddy 按账号对齐余额、明细和操作。点击余额旁的刷新图标更新单个账号，重命名、停用或移除等操作收进「⋯」菜单。
- 夸克 KBot 并排显示当前、5 小时和 7 天额度。扩展上游优先展示已保存的来源，首次使用时自动展开添加表单。
- 总览可直接跳到来源管理。模型目录显示新增平台的协议，模型池按请求协议筛选成员，CC Switch 导入前检查兼容性。

当时新增的六个平台可继续使用旧版已保存的路由。模型目录支持按来源筛选、复制模型 ID、测试和导入 CC Switch。仅支持 Chat 的模型还可经网关转换为 Messages。MiniMax Code 使用内置候选清单，实际权限由账号决定。模型测试和实际请求都可能产生费用。

### v0.11.2

#### QuWork 逐账号积分与签到反馈

在「来源与账号 → QuWork 账号」直接查看每个已启用网页登录账号的剩余积分、永久积分、限时积分、订阅积分和更新时间。上游提供有效到期时间时，账号旁还会显示最近到期时间。可单独刷新一个账号，也可点击「刷新全部积分」。

点击「签到」或「全部签到」后，页面会显示进度和各账号的结果。签到成功后自动刷新对应账号的积分。积分查询失败时保留签到结果。若请求被拒绝（HTTP 405），提示会区分尚未提交领取和领取结果待确认两种情况。结果待确认时，当天只核对状态，避免重复提交。

### v0.11.1

#### WorkBuddy 多账号积分

在「来源与账号」打开 WorkBuddy 账号页，顶部按地区列出当前指定账号，自动轮换时显示下次轮换的账号。账号池按名称和账号 ID 区分每个账号的剩余积分、套餐明细、更新时间和上次请求状态。账号行的「刷新积分」只查询该账号，顶部的「刷新全部积分」会查询两个地区的所有账号。两种操作都会跳过一分钟的积分缓存。上次请求受限（HTTP 429）和积分余额分开显示，具体限制及恢复时间以上游返回的提示为准。

### v0.11.0

#### 积分策略与跨来源模型池

在「来源与账号 → QuWork 账号」启用自动轮换后，可选择顺序轮换、剩余积分最多优先、积分最早到期优先。按账号单独查询可用积分，余额缓存 60 秒，手动刷新会更新缓存。策略只比较有明确到期时间且仍有余额的积分，无法确定的账号按轮换顺序兜底，已知余额为零的账号排在最后。固定账号调用不受排序影响。

`pool/auto` 和自定义分组支持 Chat Completions、Messages 和 Responses。路由只在当前范围内选择支持请求协议的成员，没有兼容成员时返回 HTTP 400。三个协议的轮换顺序互相独立。对于跨组调用及未单独配置的旧分组，开启「优先使用近期可用模型」后，发生 429、服务器错误或网络故障的成员在同一协议下后移 60 秒，其余成员都不可用时仍会尝试它们。该选项默认关闭。任何情况下都不会在成功响应开始后换源。

#### 用量统计

侧栏「用量统计」可按时间、账号、实际模型和协议筛选，并显示排行和最近调用。每个已鉴权且进入模型分发的客户端请求计一次，模型池内部重试不会重复计数。管理页的模型测试不计入统计。账号筛选使用 QuWork 与 WorkBuddy 的路由账号 ID。流式首字耗时以第一个可识别的内容、思考或工具增量为准，非流式以整条响应为准。

用量只读取返回的使用量字段。未上报的 Token 或积分不会估算，合计只包含有数据的请求。按次积分仅识别数值型 `usage.points_used` 或 `usage.credits_used`。本机统计文件为 `%USERPROFILE%\.local-model-gateway\gateway-usage.jsonl`，查询范围为近 30 天内最近 10,000 条元数据，文件定期压缩。统计文件不保存请求正文、回复、上游错误原文或密钥。

### v0.10.1

WorkBuddy 和夸克 KBot 支持手动刷新积分。夸克 KBot 会重新读取当前账号的月度、5 小时及 7 天额度。

#### QuWork 多账号

在「来源与账号 → QuWork 账号」添加账号。旧版的单账号会作为「账号 1」继续使用，首次更新时转换为加密的多账号格式。相同模型令牌或相同网页登录 ID 会更新已有账号，其他账号保留。每个账号可以命名、停用、指定或移除。仅模型令牌可调用模型，查询积分和签到需要网页登录。

- 默认使用指定账号。打开「自动轮换与故障切换」后，普通 `quwork/<模型 ID>` 请求按已启用账号轮换。遇到鉴权、额度、限流、网络和部分服务器错误时尝试下一个账号，冷却 1–5 分钟。收到成功响应头后不换账号。点击「指定」会关闭轮换。
- 多账号时，带账号名的模型 ID（如 `quwork/acc-012345abcdef/deepseek-flash`）固定使用对应账号，不会转给其他账号。可在目录复制 ID。停用或删除后，固定 ID 不再可用。批量测试包含目录中的账号专属模型。
- 打开账号页后，每个已启用的网页登录账号旁会显示剩余积分、永久／限时／订阅明细、更新时间和已知的最近到期时间。点击该行「刷新积分」单独更新，或点击「刷新全部积分」批量查询。查询失败只在对应账号行提示，不改变模型路由。系统在已知到期时间前尝试续期积分登录凭据，积分读取遇到登录失效时也会尝试续期一次。模型令牌失效需重新登录。
- 支持单账号签到与「全部签到」。每日自动签到默认关闭，开启后网关运行期间按北京时间每天检查已启用的网页登录账号。先查询是否已领取，只有明确可领取时才提交。需要绑定微信时请在 QuWork 内操作。领取请求结果不明时当天只允许核对状态，不重复提交。此功能依赖上游接口和活动资格。

### v0.10.0

#### QuWork

在「来源与账号 → QuWork 账号」连接一个账号。桌面版点击「网页登录」，在独立的 QuWork 窗口按页面提示登录，点击顶部固定操作栏的「完成授权」按钮（也可按 Ctrl+Enter）并确认保存。该窗口只使用本次登录会话，不读取其他浏览器或已安装的 QuWork 客户端。若已单独启动网关，请使用手动输入模型令牌的方式连接。登录页面和接口可能随上游更新而变化。

也可在桌面版或网页版手动输入自己的 QuWork 模型令牌。保存时先请求模型目录，成功后保存账号。目录可读取不代表每个模型都有调用权限，请在「模型广场 → QuWork」单独测试。模型测试和正常调用都可能消耗积分。网页登录额外支持查询总积分、永久积分、限时积分和订阅余额。积分查询登录态失效时可重新登录，不会清除仍有效的模型令牌。

Windows 使用当前用户的 DPAPI 加密保存到 `%USERPROFILE%\.local-model-gateway\quwork.dpapi`，其他系统只保留在网关内存中。移除账号后清除本机凭据和目录缓存。CLI 和 CC Switch 使用 PrivateServe 的本机 API Key。

- 模型 ID 使用 `quwork/<上游模型 ID>`。目录仅展示对话模型，缺失的上下文和倍率显示「未提供」。
- 单模型支持 `POST /v1/chat/completions`、`POST /v1/messages` 和 `POST /v1/responses`，直接转发 JSON 和 SSE。工具、思考和图片输入能力取决于具体模型。
- QuWork 可直接调用或加入模型池。QuWork 暂不支持按响应 ID 读取历史。
- CC Switch 导入 QuWork 到 Codex 时使用 OpenAI Responses，导入 Claude Code 时使用 Anthropic Messages。

### v0.9.0

- 总览显示网关运行时长、来源状态和模型数量，可直接复制 OpenAI 与 Anthropic 接入地址。窗口可见时每 15 秒检查一次本机服务。
- 按 `Ctrl+K` 跨来源搜索模型名称、ID 或厂商。点击卡片右上角的星标收藏，收藏的 ID 保存在本机。暂时不在目录中的模型会在重新出现后恢复显示。
- “测试全部”会先提示请求数，支持中途停止。修改账号名、分组名、上游密钥和手动输入模型 ID 均使用应用内对话框。
- 软件更新页显示下载量、速度和预计剩余时间，Windows 任务栏同步显示进度。也可以通过更新页打开 GitHub 手动下载。
