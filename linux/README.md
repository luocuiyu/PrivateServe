# PrivateServe Linux · 0.19.5

[桌面预览 3](https://github.com/luocuiyu/PrivateServe/releases/tag/linux-v0.19.5-preview.3) 已将 CC Switch 嵌入主窗口。[服务器预览 2](https://github.com/luocuiyu/PrivateServe/releases/tag/linux-v0.19.5-preview.2) 继续使用浏览器管理。

桌面版和服务器版可单独安装，也可以装在同一台机器上。可直接下载下表中的安装包，或[从源码构建](#build-deb)。目标系统为 Debian 12 amd64。先用 `uname -m` 确认输出为 `x86_64`。Windows 安装包和数据不受影响。

| 场景 | 安装包 | 入口 | 模型 API |
| --- | --- | --- | --- |
| 有图形环境的 Linux 电脑 | [桌面版 .deb](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.3/PrivateServe-Desktop-0.19.5-preview3-amd64.deb) · [校验文件](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.3/SHA256SUMS) | 应用菜单中的 PrivateServe | `http://127.0.0.1:18780/v1` |
| 使用 systemd 的服务器 | [服务器版 .deb](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.2/PrivateServe-Server-0.19.5-preview2-amd64.deb) · [校验文件](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.2/SHA256SUMS) | [Web 管理后台](http://127.0.0.1:8781/) | `http://127.0.0.1:8780/v1` |

两包均带 Node.js 和玻尔 CLI。桌面版另带 Electron 及 CC Switch。两个实例的账号、模型池、用量和密钥独立保存。模型调用需能访问相关上游。

**安装前校验**　下载上表同一行的 .deb 和校验文件 `SHA256SUMS`，放在同一目录，运行 `sha256sum --ignore-missing -c SHA256SUMS`。确认所选文件显示 OK 后，再按[桌面版](#desktop)或[服务器版](#debian)步骤安装。两个版本的校验文件同名，同时下载时请分目录保存。

<a id="desktop"></a>

## 桌面版

桌面预览 3 自带 CC Switch，无需另行安装。内嵌模式使用 X11，Wayland 桌面需要启用 XWayland。升级前先从托盘退出旧版 PrivateServe 和单独运行的 CC Switch。可直接覆盖安装，原有用户配置会保留。

在安装包所在目录执行以下命令。使用当前桌面用户启动图形程序，勿用 sudo 启动。

```sh
sudo apt install ./PrivateServe-Desktop-0.19.5-preview3-amd64.deb
privateserve-desktop
```

安装后也可从应用菜单启动。首次使用时，先在「来源与账号」登录或添加上游，再到「模型广场」测试模型。

### 使用内嵌 CC Switch

1. 打开左侧「CC Switch」，默认进入「管理器」，可直接操作供应商、MCP、Skills 和提示词。切换页面时管理器保留当前状态，配色跟随 PrivateServe。
2. 在「快速接入」选择客户端与模型，生成专用密钥后，返回内嵌管理器确认导入。取消后可在「快速接入」撤销对应密钥。
3. 如出现「重新加载」，先确认独立版 CC Switch 已退出。没有 X11 或 XWayland 时，可在「API 密钥」生成密钥，手动配置客户端。

![Linux 桌面版内嵌 CC Switch 管理器，已将示例模型池 pool/demo 导入 Claude Code](../docs/cc-switch-linux.png)

### 桌面版连接与维护

- 手动接入时，在「API 密钥」生成密钥，填写上表的 OpenAI 兼容地址。Anthropic 地址去掉末尾的 `/v1`。
- 本地网关使用 18780，窗口使用 18781。程序通过独立会话自动登录。默认关闭窗口后保留托盘，登录系统时自启默认关闭。可在「界面设置」修改。没有托盘图标时从应用菜单再次启动即可显示窗口。
- 退出后备份 `${XDG_CONFIG_HOME:-$HOME/.config}/PrivateServe/gateway/`，保留其中的 data 和 secrets。升级前先退出程序。卸载用 `sudo apt remove privateserve-desktop`，用户配置和 CC Switch 已写入的客户端配置会保留。

## 服务器版

原生 .deb 已更新至预览 2。Docker 离线包仍为预览 1，使用新版 Web 功能可选择原生包或从源码构建镜像。

| 服务器环境 | 预览包 | 操作 |
| --- | --- | --- |
| Debian 12 amd64，使用 systemd | [原生 .deb](https://github.com/luocuiyu/PrivateServe/releases/download/linux-v0.19.5-preview.2/PrivateServe-Server-0.19.5-preview2-amd64.deb) | [APT 安装](#debian) |
| Linux amd64，已安装 Docker Engine 和 Compose v2 | [Docker 离线包](https://github.com/luocuiyu/PrivateServe/releases/tag/server-v0.19.5-preview.1) | [Compose 部署](#docker) |

服务器的两种部署方式任选其一。两者默认都使用 8780 和 8781 端口，配置和账号数据各自独立。切换安装方式时，请先备份并停止原服务。

## 1. 启动服务

<a id="debian"></a>

### 使用 Debian 安装包

在服务器的安装包目录中执行以下命令。已安装预览 1 的用户请先按下文备份，使用同一包名升级可保留配置和数据。

```sh
sudo apt install ./PrivateServe-Server-0.19.5-preview2-amd64.deb
sudo systemctl enable --now privateserve-server
```

接下来[读取密码并登录](#login)。本机没有桌面环境也能运行。

<details>
<summary>仅需使用旧版时，下载并校验已发布的预览 1</summary>

```bash
curl -fLO 'https://github.com/luocuiyu/PrivateServe/releases/download/server-deb-v0.19.5-preview.1/PrivateServe-Server-0.19.5-preview1-amd64.deb'
echo '63c0814793abcd9701eae2abc38186eb9a9456c70d8cf4519b535d649e0a1d5a  PrivateServe-Server-0.19.5-preview1-amd64.deb' | sha256sum -c - &&
sudo apt install ./PrivateServe-Server-0.19.5-preview1-amd64.deb
```

[发行说明与 SHA-256](https://github.com/luocuiyu/PrivateServe/releases/tag/server-deb-v0.19.5-preview.1)。校验失败时停止安装并重新下载。

</details>

安装后服务默认开机自启，使用 systemd 分配的非特权用户运行。管理后台与模型 API 只监听服务器回环地址。

如果端口被占用，用 `sudoedit /etc/default/privateserve-server` 设置 `API_PORT=19780` 和 `ADMIN_PORT=19781`，然后执行 `sudo systemctl restart privateserve-server`。如果系统策略阻止安装时自动启动，可运行 `sudo systemctl enable --now privateserve-server`。接下来直接[查看密码并登录](#login)。

<a id="docker"></a>

### 使用 Docker Compose

**使用离线包**　将压缩包上传到服务器，在压缩包所在目录执行以下命令。文件名按实际版本替换。解压后保留当前目录，后续管理命令都在包含 `compose.yaml` 的目录中执行。

```sh
tar -xzf PrivateServe-Server-0.19.5-preview-linux-amd64.tar.gz
cd PrivateServe-Server-0.19.5-preview-linux-amd64
docker load -i privateserve-server.tar
docker compose up -d --no-build --pull never --wait
```

**使用源码**　也可以从项目根目录构建，第一次需获取 Node 24 基础镜像。

```sh
cd linux
docker compose up -d --build --wait
```

**端口冲突**　如果服务器的 8780 已被其他服务占用，可在服务器首次启动前执行 `cp .env.example .env`，改用 19780 和 19781。已启动的服务修改后执行 `docker compose up -d --no-build --wait`。下面的端口也要同步替换。

<a id="login"></a>

## 2. 登录管理后台

在服务器上按安装方式检查状态并读取自动生成的管理密码。只在可信终端查看，勿发送给 API 使用者。自定义了端口时，请同步替换下文的端口号。

**Debian 安装包**

```sh
sudo systemctl status privateserve-server --no-pager
curl -fsS http://127.0.0.1:8780/healthz
sudo cat /var/lib/privateserve-server/secrets/admin-password
```

**Docker Compose**

```sh
docker compose ps
curl -fsS http://127.0.0.1:8780/healthz
docker compose exec server cat /secrets/admin-password
```

服务默认只发布到服务器回环地址。请在自己的电脑上执行下面的命令，将 `user@host` 换成 SSH 用户名和主机地址，使用期间保持终端打开。无需向公网开放 8780、8781。

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8781:127.0.0.1:8781 -L 127.0.0.1:8780:127.0.0.1:8780 user@host
```

打开 [管理后台](http://127.0.0.1:8781/) 登录。浏览器应使用与配置一致的主机名和端口。若出现 403，请检查是否混用了 localhost 与 127.0.0.1。管理会话有效期 8 小时，退出或进程重启即失效。登录失败 10 次会触发一分钟窗口内的全局限流。

## 3. 接入模型

1. 在「来源与账号」配置自己的上游。可先从「扩展上游」添加 HTTPS 的 OpenAI 兼容地址和上游密钥，保存并获取模型。`127.0.0.1` 在原生版指向服务器本机，在 Docker 版指向容器自身。
2. 在「模型广场」测试并复制模型 ID。若要故障切换，在「模型池」新建组，勾选多个模型，设置执行顺序、切换条件、次数和超时。客户端填写实际分组 ID，例如 `pool/group-1`。
3. 在「API 密钥」为每个客户端单独生成 Key，立即复制保存。管理密码仅用于登录后台。持有网关 Key 的用户共享该实例可用的上游和额度，请只发给可信使用者。
4. OpenAI 兼容客户端填 `http://127.0.0.1:8780/v1`，Anthropic 兼容客户端填 `http://127.0.0.1:8780`。可用协议取决于模型，Responses 只支持标注该能力的上游。

在已开启 SSH 隧道的电脑上，可用 Bash 验证目录与对话。第二条请求会实际调用模型，可能消耗额度。

```bash
read -rs -p '网关 Key ' PS_KEY
echo
curl -fsS http://127.0.0.1:8780/v1/models -H "Authorization: Bearer $PS_KEY"
curl -N http://127.0.0.1:8780/v1/chat/completions \
  -H "Authorization: Bearer $PS_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"pool/group-1","stream":true,"messages":[{"role":"user","content":"只回复 OK"}]}'
unset PS_KEY
```

## 4. 可选的 HTTPS 访问

若客户端无法使用 SSH，建议只为 API 配置 HTTPS，后台继续走隧道。示例假设反向代理运行在同一台宿主机，域名和证书已就绪。将 `API_ORIGIN=https://api.example.com` 写入对应配置文件。此值只包含协议、主机和可选端口。

| 部署方式 | 配置文件 | 应用更改 |
| --- | --- | --- |
| Debian | `/etc/default/privateserve-server` | `sudo systemctl restart privateserve-server` |
| Docker | `compose.yaml` 同目录的 `.env` | `docker compose up -d --no-build --wait` |

例如宿主机的 Caddy 可以使用以下站点配置。端口应与 `API_PORT` 一致。

```caddyfile
api.example.com {
    reverse_proxy 127.0.0.1:8780 {
        flush_interval -1
    }
}
```

如确实需要远程管理，使用单独受访问控制的 HTTPS 域名，转发至 8781，保留原始 Host，设置匹配的 `ADMIN_ORIGIN`。不要将后台与 API 合并到同一域名路径。只转发配置的 API 和管理端口，Docker 版不要使用 host 网络。API 端口仅开放模型接口与简化健康检查。面向多用户提供服务前需自行配置访问限制、限流和审计。

## 5. 数据与升级

WorkBuddy 凭据、QuWork 和平台账号、AMD 与扩展上游密钥使用 AES-256-GCM 加密。API Key 只保存摘要和显示片段。用量、分组、模型名称等普通数据未整体加密。请保护数据、密钥和宿主机管理权限。

### Debian 运维

| 操作 | 命令 |
| --- | --- |
| 查看最近日志 | `sudo journalctl -u privateserve-server -n 80 --no-pager` |
| 停止或启动 | `sudo systemctl stop privateserve-server` 或 `sudo systemctl start privateserve-server` |
| 关闭开机自启 | `sudo systemctl disable privateserve-server` |
| 卸载并保留配置 | `sudo apt remove privateserve-server` |
| 卸载并清除端口配置 | `sudo apt purge privateserve-server` |

- **备份**　停服后备份 `/etc/default/privateserve-server` 及 `/var/lib/privateserve-server/` 下的 `data` 和 `secrets` 两个目录，再启动服务。systemd 可能将状态目录映射到 `/var/lib/private/`。请确认备份包含实际文件，不要只保存符号链接。分开保管数据与密钥，恢复时使用同一时间点的两份备份。
- **升级**　下载并核验新版包后，执行 `sudo apt install ./新版文件名.deb`，将文件名替换为实际名称。升级可能短暂中断请求。重启后请重新登录后台，检查已有账号和分组。
- **卸载**　两种卸载方式均保留状态目录中的账号、密钥和用量。重新安装时能继续使用原管理密码。退役服务器前请单独处理这些敏感数据。

### Docker 运维

- Compose 使用 `privateserve_data` 和 `privateserve_secrets` 两个命名卷。默认项目名为 `privateserve`，自定义项目名会改变卷名。保持单实例运行。
- 备份前执行 `docker compose stop`，为两份卷制作同期快照并分开保管，然后 `docker compose start`。恢复时同时还原两份卷并保留文件权限。若密钥丢失或不匹配，服务会停止启动。**不要执行 `docker compose down -v`**，这会删除数据和密钥。
- 升级时先备份，保留 `.env` 和项目名。离线包在新版目录执行上述导入与启动命令，源码安装则重新构建。查看日志使用 `docker compose logs --tail 80 server`。
- 如需轮换管理密码，在部署目录执行以下命令，再按第 2 步读取新密码。重启会断开当前请求。

```sh
docker compose exec server node -e "require('fs').writeFileSync('/secrets/admin-password',require('crypto').randomBytes(32).toString('hex')+'\\n')"
docker compose restart server
```

<a id="build-deb"></a>

## 从源码构建 .deb

在项目根目录使用支持 BuildKit 的 Docker 构建。此步骤只针对打包者，安装预构建的 .deb 无需 Docker。

```sh
# 准备 Python 3、curl 和 Docker BuildKit。桌面打包还需要 npm。
npm ci --ignore-scripts
python3 linux/package.py both
# 只构建一个包时，将 both 换为 desktop 或 server。单独构建 server 时可跳过 npm。
```

输出目录为 `linux/dist/`。桌面包首次构建时通过 `linux/panel/Dockerfile` 拉取锁定的 CC Switch 4.0.56 源码，使用 Rust、GTK 和 WebKitGTK 编译面板。可用 `docker build --platform linux/amd64 -f linux/panel/Dockerfile --output type=local,dest=linux/dist/panel .` 单独构建，再用 `python3 linux/package.py desktop --panel linux/dist/panel/cc-panel` 复用本机编译的面板。面板测试命令为 `node --test linux/panel/test.cjs`。

打包阶段只处理构建环境中的源码副本。安装包自带的 Node.js 运行时随服务器版安装包更新。

## 预览版范围与自检

- 两版提供来源与账号、模型广场、模型池、积分中心、用量统计、服务健康、API 密钥、CC Switch 快速接入及界面设置。WorkBuddy 保留国内和国际登录，MiniMax Code 和 CodeArts 保留设备授权。真实可用性受上游和网络影响。
- **CC Switch**　桌面预览 3 使用内嵌管理器，密钥通过父子进程间的专用通道传递。服务器后台通过 `ccswitch://` 请求浏览器所在电脑的 CC Switch 导入，需在该电脑安装并注册协议，保持 API 隧道可用。专用密钥通过系统链接传递，其他本地进程可能看到链接。只在可信电脑上操作，取消或未打开时请在 CC Switch 页撤销该密钥。
- **QuWork**　桌面版支持独立网页登录。Web 版填写自己的模型令牌，有同一账号的有效访问令牌时可选填积分授权，启用查询和签到。仅有模型令牌时不能查积分。
- **KroWork**　原生包支持国内、国际浏览器登录。远程管理原生服务器时，在浏览器所在电脑另开终端运行 `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:17321:127.0.0.1:17321 user@host`，授权完成后可关闭。端口需空闲。短信与邮箱登录仅桌面版国内账号提供。Docker 版需使用获准的应用配置及与登录页一致的回调地址。
- **平台差异**　夸克 KBot 依赖 Windows 夸克客户端，Linux 暂无原生登录。可在「扩展上游」选「另一台 PrivateServe」，将示例地址改为自行搭建的、仅开放模型 API 的受保护地址，填写该网关生成的密钥。不要将 Windows 管理接口暴露到公网。OpenCode 需额外安装到运行环境可用的 PATH。Docker 镜像不内置玻尔 CLI。
- **软件更新**　检查 GitHub 对应的 Linux 发行文件。桌面版下载后校验 SHA-256，使用系统安装器升级。Web 版下载到浏览器所在电脑，核对校验值后再按所用方式部署。暂不提供 Windows 版的 Gitee 分片更新。
- 构建只修改镜像里的副本。若源码变更导致检查失败，请检查 `prepare.mjs` 报告的匹配项。
- 在加载或构建镜像后，可运行以下断网自检。它使用临时卷和模拟上游，不读取生产账号。

```sh
docker run --rm --network none --read-only \
  --tmpfs /data:uid=1000,gid=1000,mode=0700 \
  --tmpfs /secrets:uid=1000,gid=1000,mode=0700 \
  --tmpfs /tmp privateserve-server:local node --test linux/check.mjs
```
