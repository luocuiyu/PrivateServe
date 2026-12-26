// Build-time adaptations run on a copy in the Linux image, never in a checkout.
import fs from 'node:fs'
import { strict as assert } from 'node:assert'
assert.equal(process.platform, 'linux')
assert.equal(process.cwd(), '/opt/privateserve')
assert.ok(!fs.existsSync('.git') && !fs.existsSync('main.cjs') && process.env.PS_IMAGE_BUILD === '1')
const read = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
function adapt (file, edits) {
  let text = read(file)
  for (const [pattern, value, count = 1] of edits) {
    assert.equal([...text.matchAll(pattern)].length, count, 'Review Linux integration: ' + pattern)
    text = text.replace(pattern, value)
  }
  fs.writeFileSync(file, text)
}

// Keep the internal gateway private even if the desktop config is edited.
const { defaultRegion, aliases } = JSON.parse(read('config.json'))
fs.writeFileSync('config.json', JSON.stringify({ host: '127.0.0.1', port: 0, defaultRegion, aliases }))
fs.writeFileSync('quwork-adapter/vault.mjs', "export { createVault } from '../linux/storage.mjs'\n")
adapt('server.mjs', [
  [/const server = http\.createServer\(\(req, res\) => \{/g,
    "export const internalKey = randomBytes(32).toString('hex')\n$&\n  if (req.headers['x-privateserve-internal'] !== internalKey) return res.writeHead(403).end()"],
  [/'X-PrivateServe-Attempt': id/g, "'x-privateserve-internal': internalKey, $&"],
  [/server\.listen\(CONFIG\.port, CONFIG\.host, \(\) => \{/g, "$&\n  CONFIG.port = server.address().port"],
  [/^import fs from 'node:fs'$/gm, "$&\nimport { readPrivate, writePrivate } from './linux/storage.mjs'"],
  [/fs\.readFileSync\((file|cred\.file|AMD_KEY_PATH|EXTERNAL_UPSTREAMS_PATH), 'utf8'\)/g, 'readPrivate($1)', 5],
  [/^  const temp = .*AMD_KEY_PATH.*\n.*\n  fs\.renameSync\(temp, AMD_KEY_PATH\)$/gm, '  writePrivate(AMD_KEY_PATH, JSON.stringify({ key }))'],
  [/^  const temp = .*EXTERNAL_UPSTREAMS_PATH.*\n.*\n  fs\.renameSync\(temp, EXTERNAL_UPSTREAMS_PATH\)$/gm, '  writePrivate(EXTERNAL_UPSTREAMS_PATH, JSON.stringify(entries))'],
  [/fs\.writeFileSync\((path\.join\(dir, .*?\)|cred\.file|file), .*JSON\.stringify\(doc,.*$/gm, 'writePrivate($1, JSON.stringify(doc))', 3]
])
fs.appendFileSync('server.mjs', "\nimport { once as waitForGateway } from 'node:events'\nawait waitForGateway(server, 'listening')\nexport const gatewayPort = CONFIG.port\n")
adapt('free-llm-router/router/src/server.js', [
  [/const server = http\.createServer\(async \(req, res\) => \{/g,
    "$&\n    if (!cfg.api_key || !safeEqual(bearer(req), cfg.api_key)) return res.writeHead(403).end()"]
])
// Do not silently ship a new plaintext credential write after a gateway update.
assert.doesNotMatch(read('server.mjs'), /fs\.writeFileSync\(.*(?:JSON\.stringify\((?:entries|doc|\{ key)|vaultRoot)/)

adapt('server.mjs', [
  [/async function freeLlmRequest \(/g, 'export $&'],
  [/connected\.accounts\.manage\(input, CONFIG\.port\)/g, 'connected.accounts.manage(input, Number(process.env.PS_CALLBACK_PORT))'],
  [/path\.join\(os\.tmpdir\(\), 'local-model-gateway-opencode'\)/g, "path.join(DATA_DIR, 'opencode-workdir')"]
])
adapt('platforms/bohrium.mjs', [
  [/const bundled = [\s\S]*?const executable = .*$/gm, "const executable = fileURLToPath(new URL('../bohr', import.meta.url))"],
  [/未安装 Windows x64 版玻尔 CLI/g, '此安装包未内置 Linux 版玻尔 CLI']
])
adapt('external-upstreams.mjs', [
  [/export const UPSTREAM_PRESETS = \[/g, "$&\n  { id: 'remote', name: '另一台 PrivateServe（含夸克 KBot）', baseUrl: 'http://127.0.0.1:19782/v1' },"]
])
// Share the Windows client's validated provider schema, without its native window host.
const cc = read('cc-switch.cjs')
const schema = cc.slice(cc.indexOf('const clients ='), cc.indexOf('async function sendProvider'))
assert.match(schema, /function provider\(/)
fs.writeFileSync('linux/linux.js', "(()=>{\nconst gateway=window.serverAPI\n"+schema+read('linux/linux.js')+"\n})()\n")
adapt('index.html', [
  [/本机模型控制台/g, '控制台'],
  [/本机模型服务/g, '<span id="linux-edition">Linux</span>'],
  [/<a href="#updates" id="app-version">.*?<\/small>/g, '<a href="#updates" id="app-version">PrivateServe</a>'],
  [/<div class="view-head-right">/g, '$&<form method="post" action="/logout" id="linux-logout"><button class="btn" type="submit">退出登录</button></form>'],
  [/const base = location.origin/g, 'const base = window.serverAPI'],
  [/<\/head>/g, `<script src="/server-config.js"></script><script src="/linux.js"></script>
  <style>#kbot-connect,#kbot-refresh,#kbot-download,[data-source-view="kbot"],[data-source-tab="kbot"],
    .update-channel,.update-links a[href*="gitee"] {display:none!important}
    .cc-tabs:has([hidden]) {display:none}
    html.native:has(body.panel-mode) {scrollbar-gutter:auto}
    #linux-keys {margin-top:18px;overflow-wrap:anywhere}
    #linux-keys article, #router-keys article {display:flex;gap:12px;align-items:center;justify-content:space-between;border-top:1px solid var(--rule);padding:12px 0}
    #router-dialog form {display:grid;gap:12px}
    #router-dialog .hint {margin:0;overflow-wrap:anywhere}
    #router-dialog :is(#router-keys,#router-status):empty {display:none}
    #quwork-manual #quwork-form {display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:12px}
    #quwork-form button {grid-column:2;justify-self:end}
    @media (max-width:760px) {
      #quwork-manual #quwork-form {grid-template-columns:minmax(0,1fr)}
      #quwork-form button {grid-column:1;justify-self:stretch}
    }
    #linux-keys article:last-child {padding-bottom:0}
    #linux-keys small {display:block;color:var(--ink-2)}
    #linux-keys button {white-space:nowrap}
    #linux-download {overflow-wrap:anywhere}
    .cc-preview code {overflow-wrap:anywhere}
    html:not(.native) .panel-theme,html:not(.native) details:has(a[href="#settings"]) {display:none}
    </style>
</head>`],
  [/const data=await r\.json\(\);if\(!r.ok\)/g, "if(r.status===401 && r.headers.get('X-Session-Expired')) location.replace('/login');$&"],
  [/link\.href=result\.dashboardUrl/g, "link.href='#sources'"],
  [/地址只监听 <code>127\.0\.0\.1<\/code>，不会暴露到局域网。/g, '请使用客户端能访问的 API 地址。'],
  [/Base URL 只监听本机地址 <code>127\.0\.0\.1<\/code>。/g, '客户端使用 API 端口，管理后台使用独立端口。'],
  [/内嵌 CC Switch 与主界面同步。选择「跟随系统」后，两者会随 Windows 配色切换。/g, '<span class="panel-theme">内嵌 CC Switch 与主界面同步。</span>选择「跟随系统」后，界面会随系统配色切换。'],
  [/由当前 Windows 用户加密保存/g, '由当前 Linux 实例加密保存', 2],
  [/请检查 Windows 用户权限/g, '请检查密钥和数据目录', 2],
  [/这里的 Key 只保存在本机。/g, '上游密钥在当前实例中加密保存。'],
  [/Windows/g, 'Linux', 6],
  [/双击托盘图标可恢复窗口。需要/g, '点击托盘图标或应用菜单中的 PrivateServe 恢复窗口。需要'],
  [/请按 Win \+ I，依次进入“应用 → 启动”。/g, '请检查桌面环境的自动启动设置。'],
  [/const displayFonts=.*$/gm, "const displayFonts={system:'system-ui,sans-serif',sans:'\"Noto Sans CJK SC\",sans-serif',serif:'\"Noto Serif CJK SC\",serif',mono:'monospace'}"],
  [/<option value="yahei">[\s\S]*?宋体<\/option>/g, '<option value="sans">思源黑体</option><option value="serif">思源宋体</option><option value="mono">等宽字体</option>'],
  [/网关和 CC Switch 继续运行。双击托盘图标可恢复窗口。/g, '网关和 CC Switch 继续运行。点击托盘图标或应用菜单中的 PrivateServe 恢复窗口。'],
  [/使用模型令牌接入<span>仅调用模型/g, '手动接入<span>模型与积分'],
  [/<input id="quwork-token".*?>/g, '$&<label for="quwork-access">积分授权（可选）</label><input id="quwork-access" type="password" autocomplete="off" maxlength="8192" placeholder="同一账号的访问令牌，用于查积分和签到">'],
  [/使用模型令牌连接，或在桌面版中网页登录。/g, '填写自己的模型令牌。如有同一账号的访问令牌，可同时启用积分查询与签到。'],
  [/仅模型令牌 · 网页登录后可查积分/g, '仅模型令牌 · 需积分授权'],
  [/llmToken:\$\('quwork-token'\)\.value\.trim\(\)/g, "$&,accessToken:$('quwork-access').value.trim()"],
  [/\$\('quwork-token'\)\.value=''/g, "$&; $('quwork-access').value=''"],
  [/\$\('quwork-auto'\)\.checked = state\.autoCheckin/g, "$&\n        $('quwork-auto').disabled = !eligible.length && !state.autoCheckin"],
  [/客户端使用此地址连接本机网关。/g, '客户端使用此地址连接网关。'],
  [/\$\('cc-version'\)\.textContent = 'v'\+version/g, "$('cc-version').textContent = window.desktop ? 'v'+version : '本机客户端导入'"],
  [/const key = await window\.desktop\.ccOpen\(selection\)/g, "$&\n        if (!key) { result.textContent = '已取消，没有生成密钥。'; return }"],
  [/const ccAvailable = typeof window\.desktop\?\.ccOpen === 'function'/g, 'const ccAvailable = true'],
  [/window\.desktop\.ccInfo/g, 'linuxTools.ccInfo'],
  [/window\.desktop\.ccOpen/g, 'linuxTools.ccOpen'],
  [/let ccView = .*$/gm, "let ccView = window.desktop?.ccLayout ? 'manager' : 'quick'"],
  [/showCC\('manager'\)/g, "showCC(window.desktop?.ccLayout ? 'manager' : 'quick')", 2],
  [/每次导入都会生成独立的本机密钥，.*?。<\/p>/g,'每次导入会创建一把专用 API 密钥。在 CC Switch 中核对模型与地址后再启用。</p>'],
  [/在上方“管理器”中管理供应商.*?。<\/p>/g,'<span id="cc-tools-info">在运行客户端的电脑上打开 CC Switch，切换供应商、管理 MCP、Skills 和提示词。</span></p>'],
  [/if\(window.desktop\)\{\s*window.desktop.version\(\)[\s\S]*?\n    loadAccounts\(\)/g, "linuxTools.init()\n    loadAccounts()"],
  [/检查并安装新的桌面版本。/g, '仅检查当前 Linux 版本对应的安装包。'],
  [/https:\/\/github.com\/luocuiyu\/PrivateServe\/releases\/latest/g, 'https://github.com/luocuiyu/PrivateServe/releases'],
  [/GitHub 完整安装包/g, 'GitHub 发行记录'],
  [/本机地址/g, '网关地址', 2],
  [/本机密钥/g, '网关密钥', 2],
  [/if\(action==='begin'&&group.appLogin\)return beginLogin/g, "if(action==='begin'&&group.appLogin&&window.linuxEdition==='Docker')return beginLogin(group,true)\n      if(action==='begin'&&group.appLogin&&!window.desktop&&!await ask('连接 KroWork','远程登录需要将本机 17321 端口通过 SSH 转发至服务器的 127.0.0.1:17321。授权期间请保持隧道连接。','已连接，继续'))return\n      $&"]
])
adapt('workspace.js', [
  [/^      \{ id: 'kbot', unit: .*$/gm, '']
])
