# PrivateServe

PrivateServe 是一个模型 API 网关。你可以把多个账号和已有的模型接口接到同一个地址，再让 Claude Code、Codex 等客户端通过它调用模型。支持 Windows 桌面版，另提供独立的 Linux 桌面版与服务器版预览构建。

| 版本 | 下载 | 使用指南 |
| --- | --- | --- |
| Windows x64 桌面版 | [最新正式版](https://github.com/luocuiyu/PrivateServe/releases/latest) · [Gitee 国内分片](https://gitee.com/luocuiyu/PrivateServe/releases) | [安装与使用](#使用教程) |
| Debian 12 amd64 桌面版（预览 3） | **[下载桌面版 .deb](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.3/PrivateServe-Desktop-0.19.5-preview3-amd64.deb)** · [校验文件](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.3/SHA256SUMS) | [图形界面与内嵌 CC Switch](linux/README.md#desktop) |
| Debian 12 amd64 服务器版（预览 2） | **[下载服务器版 .deb](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.2/PrivateServe-Server-0.19.5-preview2-amd64.deb)** · [校验文件](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.2/SHA256SUMS) | [APT 安装与 systemd 管理](linux/README.md#debian) |
| Linux x86-64 Docker 版（预览） | [Docker 离线包与校验值](https://github.com/luocuiyu/PrivateServe/releases/tag/server-v0.19.5-preview.1) | [Docker Compose 部署](linux/README.md#docker) |

**[Linux 桌面预览 3](https://github.com/luocuiyu/PrivateServe/releases/tag/linux-v0.19.5-preview.3)** 已将 CC Switch 嵌入主窗口。打开左侧「CC Switch」即可管理供应商，或在「快速接入」导入模型。无需另装 CC Switch。内嵌管理器需要 X11 或 XWayland。[查看界面和升级步骤](linux/README.md#desktop)

桌面版和[服务器预览 2](https://github.com/luocuiyu/PrivateServe/releases/tag/linux-v0.19.5-preview.2) 可独立安装或在同一台机器上共存。桌面版从应用菜单打开，API 端口为 18780。服务器版通过 systemd 常驻运行，使用浏览器管理（8781），API 端口为 8780。两版的账号、密钥和模型池各自独立，均自带 Node.js。[安装与升级指南](linux/README.md)

两个 .deb 均包含玻尔 CLI，支持 KroWork 国内版和国际版浏览器登录。服务器版的 QuWork 使用模型令牌，可另填同一账号的访问令牌启用积分与签到。Web 后台可向浏览器所在电脑的 CC Switch 发起导入。夸克 KBot 暂无 Linux 原生登录。

## Windows 桌面版

[使用教程](#使用教程)　·　[常见问题](#常见问题)　·　[进阶参考](docs/reference.md)　·　[更新记录](https://github.com/luocuiyu/PrivateServe/releases)

| 想做什么 | 在哪里操作 |
| --- | --- |
| 登录账号，按地区指定或轮换账号 | 来源与账号 |
| 比较同一模型的不同线路，测试、收藏、复制调用 ID | 模型广场 |
| 让多个模型共用一个调用 ID，按策略切换 | 模型池 |
| 按账号查看余额、到期时间和签到状态 | 积分中心 |
| 管理客户端配置，或为每个客户端分配独立密钥 | CC Switch、API 密钥 |
| 查看调用记录，定位请求失败或模型冷却 | 用量统计、服务健康 |

> 网关只监听本机 `127.0.0.1`。选择云端来源时，请求内容会发送给对应的服务商。请使用有权使用的账号和接口，模型测试和正式调用都可能消耗额度。

![PrivateServe 操作指引，左侧是接入步骤，右侧可复制本机地址和展开常见问题](docs/guide.png)

## 使用教程

### 1. 安装并启动

在[最新版本](https://github.com/luocuiyu/PrivateServe/releases/latest)的 **Assets** 中下载 `PrivateServe-版本号-Setup.exe`，运行后从开始菜单打开 PrivateServe。看到右上角显示「服务运行中」即可继续。使用内嵌 CC Switch 需要 Windows WebView2 运行环境。

**从 v0.17.0 起支持 Gitee 和 GitHub 双渠道更新。** 打开「软件更新 → 更新渠道」可指定来源。默认自动选择较新的正式版，同版本优先使用 Gitee。软件会自动合并分片并校验安装包，详见[更新说明](docs/reference.md#更新)。

如果你使用 v0.16.1 或更早版本，且无法访问 GitHub，请从 [Gitee 发行版](https://gitee.com/luocuiyu/PrivateServe/releases) 手动升级一次。下载同一版本的全部编号分片，按发行说明合并并核对 SHA-256 后运行安装包。

默认点击关闭按钮会最小化到托盘，网关继续运行。双击托盘图标可恢复窗口。需要随 Windows 启动时，在「界面设置 → 窗口与启动」打开「开机自动启动」。

### 2. 连接一个来源

进入「来源与账号」，从下表选一种已有的账号或接口即可。以 WorkBuddy 国内版为例，点「WorkBuddy → 国内版登录」，在浏览器中授权，再回到软件确认账号已出现在国内版列表中。

| 来源 | 操作 |
| --- | --- |
| WorkBuddy | 选择「国内版登录」或「国际版登录」。有多个账号时，核对指定账号和对应余额。 |
| QuWork | 点「网页登录」或「添加或更新账号」。登录后点窗口顶部的「完成授权」。 |
| 夸克 KBot | 点「连接夸克 KBot」，在夸克浏览器中完成登录。此来源需要安装夸克浏览器。 |
| KroWork | 在「更多账号」选择国内版或国际版，点「浏览器登录」。保持授权窗口打开，等待模型加载。 |
| MiniMax Code、玻尔 Bohrium、华为 CodeArts | 在「更多账号」选择平台，按页面提示完成授权。使用设备码时先核对验证码。 |
| 已有 OpenAI 兼容接口 | 在「扩展上游」选择模板或自定义来源，填写服务商的 Base URL 和上游 API Key，点「保存并获取模型」。也可连接已启动的 Ollama、LM Studio 等本机服务。 |

### 3. 验证模型

打开「模型广场」，按来源筛选。若同一模型有多条线路，先选定要用的线路，再点「测试」。成功后点模型 ID 旁的复制图标，保留完整前缀，例如 `cn/`、`quwork/` 或 `ext/`。手动配置客户端时要用这个 ID。

### 4. 配置客户端

两种方式任选其一。使用 CC Switch 导入时，软件会自动生成专用密钥。

#### 用 CC Switch 导入

1. 若独立版 CC Switch 正在运行，先退出它。内嵌管理器会使用同一份本机配置。
2. 在模型广场点已测试模型旁的「CC Switch」，或打开「CC Switch → 快速接入」，选好目标客户端和调用模型。
3. 核对协议和地址，点「生成专用密钥并导入」，在管理器中确认并启用。若页面提示需要本地路由，按提示开启。若取消导入，可在「API 密钥」撤销刚生成的密钥。

#### 手动填写

在「API 密钥」中输入用途名称，点「生成 Key」。**完整密钥只显示一次**，请立即保存。在客户端填写以下三项。

| 字段 | 填写内容 |
| --- | --- |
| Base URL | OpenAI 兼容客户端填 `http://127.0.0.1:8780/v1`，Anthropic 兼容客户端填 `http://127.0.0.1:8780` |
| API Key | 刚生成的 PrivateServe 本机密钥。服务商密钥只用于配置上游。 |
| Model | 从模型广场复制的完整调用 ID |

如果改过端口，直接复制「操作指引 → 本机地址」显示的值。不同来源支持的协议有差异，请核对所选线路的协议标记，尤其是需要 Responses 的客户端。

### 5. 验证第一次调用

保持 PrivateServe 运行，在客户端发送「只回复 OK」。收到回复后，进入「用量统计」，核对最新记录中的模型、账号和请求结果。

<details>
<summary>可选 · 用 PowerShell 单独验证本机密钥和模型列表</summary>

运行下面的命令，按提示输入手动生成的本机密钥。它只查询目录，不发送聊天消息。修改过端口时，请同步调整地址。

```powershell
$key = Read-Host 'PrivateServe API Key' -AsSecureString
try {
    $token = [System.Net.NetworkCredential]::new('', $key).Password
    $models = Invoke-RestMethod -Uri 'http://127.0.0.1:8780/v1/models' -Headers @{ Authorization = "Bearer $token" }
    $models.data | Select-Object id, display_name
} finally {
    Remove-Variable token, key -ErrorAction SilentlyContinue
}
```

能列出模型说明网关和本机密钥可用。具体线路的额度、权限和对话能力仍需通过模型测试确认。

</details>

## 常见问题

| 现象 | 建议检查 |
| --- | --- |
| 模型列表为空 | 确认账号已启用并清除筛选。扩展上游未提供模型目录时，可手动添加服务商给出的模型 ID。 |
| 测试成功，客户端连不上 | 确认网关在运行，核对协议、端口和完整模型 ID，检查客户端是否重复拼接了 `/v1`。 |
| 返回 401 | 先核对本机密钥是否已撤销或重新生成。若模型广场测试也提示授权失败，再重新登录对应来源。 |
| 返回 402 或 429 | 402 常与余额、套餐或计费权限有关。429 可能是限流或配额限制。到「积分中心」核对具体账号，再看「服务健康」中的错误。 |
| 想领取每日积分 | 在「积分中心 → 签到管理」为 QuWork 签到，或为 WorkBuddy 国内版、KroWork 国内版领取积分。资格与金额以上游返回为准。 |
| 想自动切换模型 | 在「模型池」新建分组，选择成员并设置「故障切换」。将 `pool/group-1` 等分组 ID 填入客户端，只在组内轮询或按顺序切换。使用 `pool/auto` 可跨组调用。 |

## 更多资料

- [来源、协议与 CC Switch 配置](docs/reference.md) · [模型池与扩展上游](docs/reference.md#多来源模型池) · [本机配置文件](docs/reference.md#数据与配置)
- [从源码启动](docs/reference.md#启动) · [构建内嵌组件](docs/reference.md#构建内嵌组件) · [历史版本说明](docs/reference.md#历史版本说明)
- [反馈问题](https://github.com/luocuiyu/PrivateServe/issues)时请附上软件版本、来源、协议和错误提示，先遮盖密钥、账号信息及授权链接。
