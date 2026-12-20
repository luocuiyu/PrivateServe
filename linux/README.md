# PrivateServe Linux 服务器版 · 预览

面向个人云服务器的单管理员网关。使用 Docker Engine 和 Docker Compose v2，无需在宿主机安装 Node、桌面环境或 Windows 客户端。预构建包适用于 Linux x86-64（amd64）。请先用 `uname -m` 确认架构。使用模型需要服务器能访问对应上游。

## 1. 启动服务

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

**同时使用桌面端**　默认 API 端口 8780 可能已被桌面端占用。可在服务器首次启动前执行 `cp .env.example .env`，改用 19780 和 19781。已启动的服务修改后执行 `docker compose up -d --no-build --wait`。下面的端口也要同步替换。

## 2. 登录管理后台

在服务器上检查状态并读取自动生成的管理密码。只在可信终端查看，勿发送给 API 使用者。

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

1. 在「来源与账号」配置自己的上游。可先从「扩展上游」添加 HTTPS 的 OpenAI 兼容地址和上游密钥，保存并获取模型。容器里的 127.0.0.1 指向容器自身，无法直接访问你电脑上的 Ollama。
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

若客户端无法使用 SSH，建议只为 API 配置 HTTPS，后台继续走隧道。示例假设反向代理运行在同一台宿主机，域名和证书已就绪。在 `.env` 中设置 `API_ORIGIN=https://api.example.com`。此值只包含协议、主机和可选端口。应用配置后重建容器。

```sh
docker compose up -d --no-build --wait
```

例如宿主机的 Caddy 可以使用以下站点配置。端口应与 `API_PORT` 一致。

```caddyfile
api.example.com {
    reverse_proxy 127.0.0.1:8780 {
        flush_interval -1
    }
}
```

如确实需要远程管理，使用单独受访问控制的 HTTPS 域名，转发至 8781，保留原始 Host，设置匹配的 `ADMIN_ORIGIN`。不要将后台与 API 合并到同一域名路径。不要暴露内部 18780 端口，也不要使用 host 网络。API 端口仅开放模型接口与简化健康检查。面向多用户提供服务前需自行配置访问限制、限流和审计。

## 5. 数据与升级

- Compose 使用 `privateserve_data` 和 `privateserve_secrets` 两个命名卷。默认项目名为 `privateserve`，自定义项目名会改变卷名。保持单实例运行。
- WorkBuddy 凭据、QuWork 和平台账号、AMD 与扩展上游密钥使用 AES-256-GCM 加密。API Key 只保存摘要和显示片段。用量、分组、模型名称等普通数据未整体加密。请保护两份卷和宿主机管理权限。
- 备份前执行 `docker compose stop`，为两份卷制作同期快照并分开保管，然后 `docker compose start`。恢复时同时还原两份卷并保留文件权限。若密钥丢失或不匹配，服务会停止启动。**不要执行 `docker compose down -v`**，这会删除数据和密钥。
- 升级时先备份，保留 `.env` 和项目名。离线包在新版目录执行上述导入与启动命令，源码安装则重新构建。查看日志使用 `docker compose logs --tail 80 server`。
- 如需轮换管理密码，在部署目录执行以下命令，再按第 2 步读取新密码。重启会断开当前请求。

```sh
docker compose exec server node -e "require('fs').writeFileSync('/secrets/admin-password',require('crypto').randomBytes(32).toString('hex')+'\\n')"
docker compose restart server
```

## 预览版范围与自检

- 提供 Web 后台、账号与上游管理、API Key、模型目录、模型池、用量统计和健康检查。WorkBuddy 保留登录和导入入口，MiniMax Code 和 CodeArts 保留设备授权入口。真实授权与额度受上游和服务器网络环境影响。Windows 账号数据不会自动迁移。
- QuWork 当前使用模型令牌，无法完成桌面网页登录、查询积分或签到。暂未提供夸克 KBot、KroWork 本机回调、玻尔 CLI、宿主机 OpenCode、内嵌 CC Switch 和桌面更新功能。
- 服务器构建仅在镜像副本中适配存储和界面。若网关源码变更导致适配检查报错，请检查 `prepare.mjs` 报告的匹配项。服务器开发不需要改桌面打包配置。
- 在加载或构建镜像后，可运行以下断网自检。它使用临时卷和模拟上游，不读取生产账号。

```sh
docker run --rm --network none --read-only \
  --tmpfs /data:uid=1000,gid=1000,mode=0700 \
  --tmpfs /secrets:uid=1000,gid=1000,mode=0700 \
  --tmpfs /tmp privateserve-server:local node --test linux/check.mjs
```
