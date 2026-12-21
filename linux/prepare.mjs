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
const { version } = JSON.parse(read('package.json'))
adapt('index.html', [
  [/本机模型控制台/g, '服务器控制台'],
  [/本机模型服务/g, 'Linux 服务器'],
  [/<a href="#updates" id="app-version">.*?<\/small>/g, '<small id="app-version">Server v' + version + '</small>'],
  [/<div class="view-head-right">/g, '$&<form method="post" action="/logout"><button class="btn" type="submit">退出登录</button></form>'],
  [/const base = location.origin/g, 'const base = window.serverAPI'],
  [/<\/head>/g, `<script src="/server-config.js"></script>
  <style>a[href="#updates"],a[href="#switch"],#free-llm-settings,#kbot-connect,#kbot-refresh,#kbot-download,
    [data-source-view="kbot"],[data-source-tab="kbot"],.source-row:has(#opencode-detail),
    [data-pane="expiry"],label:has(#quwork-auto),details:has(a[href="#settings"]) {display:none!important}</style>
</head>`],
  [/'keys','switch','updates','guide'/g, "'keys','guide'"],
  [/const data=await r\.json\(\);if\(!r.ok\)/g, "if(r.status===401 && r.headers.get('X-Session-Expired')) location.replace('/login');$&"],
  [/地址只监听 <code>127\.0\.0\.1<\/code>，不会暴露到局域网。/g, '请使用客户端能访问的服务器 API 地址。'],
  [/Base URL 只监听本机地址 <code>127\.0\.0\.1<\/code>。/g, '客户端使用 API 端口，管理后台使用独立的登录端口。'],
  [/内嵌 CC Switch 与主界面同步。选择「跟随系统」后，两者会随 Windows 配色切换。/g, '选择「跟随系统」后，界面随浏览器配色切换。'],
  [/由当前 Windows 用户加密保存/g, '由服务器加密保存', 2],
  [/请检查 Windows 用户权限/g, '请检查服务器密钥和数据卷', 2],
  [/const summary=connected \? \(result\.name.*$/gm, "const summary='Linux 服务器暂不支持夸克桌面浏览器登录。'"],
  [/本机网关/g, '服务器网关', 4],
  [/这里的 Key 只保存在本机。/g, '上游密钥加密保存在服务器数据卷。'],
  [/accountState=data\.groups$/gm, "accountState=data.groups.filter(g=>!['krowork','bohrium'].includes(g.id))"],
  [/本机地址/g, '服务器地址', 2],
  [/本机密钥/g, '网关密钥', 3],
  [/本机访问权限/g, '服务器访问权限'],
  [/QuWork 登录后再点窗口顶部的「完成授权」。KroWork 和 MiniMax Code 在「更多账号」中。/g, 'QuWork 使用模型令牌接入。设备码登录请查看「更多账号」。'],
  [/可为 QuWork 签到，或为 WorkBuddy 国内版、KroWork 国内版领取每日积分/g, '可为支持领取的 WorkBuddy 国内版账号领取每日积分'],
  [/仅模型令牌 · 网页登录后可查积分/g, '仅模型令牌 · 无积分信息'],
  [/轮换与自动签到/g, '轮换设置'],
  [/自动签到每天按北京时间检查一次。/g, ''],
  [/\+' · 自动签到'\+\(state\.autoCheckin\?'已开启':'已关闭'\)/g, ''],
  [/使用模型令牌连接，或在桌面版中网页登录。/g, '请使用自己的 QuWork 模型令牌连接。'],
  [/清除本机凭据/g, '清除服务器凭据'],
  [/的本机登录凭据/g, '在服务器上的登录凭据']
])
adapt('workspace.js', [
  [/请先用网页登录 QuWork，模型令牌不支持签到。/g, '服务器版使用模型令牌接入 QuWork，不支持签到。'],
  [/^      \{ id: 'kbot', unit: .*$/gm, ''],
  [/filter\(row => !\['workbuddy','kbot'/g, "filter(row => !row.querySelector('#opencode-detail') && !['workbuddy','kbot'"]
])
