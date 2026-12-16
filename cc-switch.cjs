const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')

const version = '4.0.56'
const exe = 'cc-switch.exe'
const archive = 'CC-Switch-v' + version + '-Windows-Portable.zip'
const zipHash = 'b9b50f66622f77b6a526099039c97c9b6670b3c7ef399333f3ee4e510d5feb67'
const exeHash = '59c6a3831b7a088b86fa23a9142a5852641106f18faa66fec52272db52bea77a'
const source = path.join(__dirname, 'release', 'cc-switch')
const gateway = 'http://127.0.0.1:8780'
const clients = {
  claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', dsh: 'DeepSeek Harness',
  'claude-desktop': 'Claude Desktop', agy: 'Antigravity CLI', grokbuild: 'Grok Build',
  openclaw: 'OpenClaw', hermes: 'Hermes Agent', pi: 'Pi', mcode: 'MiniMax Code',
  kimi: 'Kimi Code', omp: 'Oh My Pi', copilot: 'GitHub Copilot CLI',
  workbuddy: 'WorkBuddy', zcode: 'ZCode'
}

function verified(file, digest) {
  return fs.existsSync(file) && createHash('sha256').update(fs.readFileSync(file)).digest('hex') === digest
}

function prepare() {
  if (verified(path.join(source, exe), exeHash) && fs.existsSync(path.join(source, 'portable.ini'))) return
  fs.mkdirSync(source, { recursive: true })
  const zip = path.join(__dirname, 'release', archive)
  if (!verified(zip, zipHash)) {
    const url = 'https://github.com/farion1231/cc-switch/releases/download/v' + version + '/' + archive
    execFileSync('curl.exe', ['-fSL', '--retry', '3', '--max-time', '300', '-o', zip, url], { stdio: 'inherit' })
  }
  if (!verified(zip, zipHash)) throw Error('CC Switch 压缩包校验失败')
  execFileSync('tar.exe', ['-xf', zip, '-C', source, exe, 'portable.ini'])
  if (!verified(path.join(source, exe), exeHash)) throw Error('CC Switch 程序校验失败')
}

// Keep a running companion outside the NSIS installation tree during updates.
function companion(app) {
  const folder = path.join(app.getPath('userData'), 'companions', 'cc-switch', version)
  const target = path.join(folder, exe)
  if (!verified(target, exeHash)) {
    const bundled = path.join(app.isPackaged ? path.join(process.resourcesPath, 'cc-switch') : source, exe)
    if (!verified(bundled, exeHash)) throw Error('CC Switch 组件缺失或校验失败，请重新安装完整安装包')
    fs.mkdirSync(folder, {recursive:true})
    fs.copyFileSync(bundled, target)
    if (!verified(target, exeHash)) throw Error('CC Switch 组件校验失败')
  }
  const marker = path.join(folder, 'portable.ini')
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, 'portable=true\n', {flag:'wx'})
  return target
}

function provider(client, model) {
  if (typeof client !== 'string' || !Object.hasOwn(clients, client)) throw Error('请选择支持的客户端')
  if (typeof model !== 'string' || !model || model.length > 512 || /[\x00-\x1f\x7f"'\\$\x60{},]/.test(model)) {
    throw Error('此模型 ID 不支持快捷导入，请在 CC Switch 中手动配置')
  }
  const anthropic = client === 'claude' || client === 'claude-desktop'
  const params = {
    resource: 'provider', app: client, name: 'PrivateServe · ' + model,
    endpoint: anthropic ? gateway : gateway + '/v1',
    apiFormat: anthropic ? 'anthropic' : 'openai_chat',
    model, enabled: 'false', homepage: 'https://github.com/luocuiyu/PrivateServe'
  }
  if (anthropic) Object.assign(params, {haikuModel:model, sonnetModel:model, opusModel:model, fableModel:model})
  return params
}

async function launch(target, params) {
  const args = params ? ['ccswitch://v1/import?' + new URLSearchParams(params)] : []
  const child = spawn(target, args, { cwd:path.dirname(target), detached:true, stdio:'ignore', shell:false })
  await once(child, 'spawn')
  child.unref()
}

async function sendProvider(target, client, model, start = launch, request = fetch) {
  const params = provider(client, model)
  const name = ('CC Switch · ' + clients[client] + ' · ' + model).slice(0,60)
  const response = await request(gateway + '/admin/keys', {
    method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name}), signal:AbortSignal.timeout(8000)
  })
  if (!response.ok) throw Error('无法创建专用密钥，请检查本机网关')
  const {key} = await response.json()
  if (!/^lmg_[A-Za-z0-9_-]{43}$/.test(key?.secret) || !/^[a-f0-9-]{36}$/.test(key?.id)) {
    throw Error('网关没有返回有效密钥')
  }
  try {
    await start(target, {...params, apiKey:key.secret})
  } catch {
    const removed = await request(gateway + '/admin/keys/' + key.id, {
      method:'DELETE', redirect:'error', signal:AbortSignal.timeout(5000)
    }).catch(()=>null)
    throw Error(removed?.ok ? '启动失败，已撤销新密钥' : '启动失败，请在 API 密钥页撤销刚生成的密钥')
  }
  return {id:key.id, name, suffix:key.secret.slice(-4)}
}

function register(app, ipcMain, getWindow) {
  let busy = false
  ipcMain.handle('cc-switch:info', () => ({clients,version}))
  ipcMain.handle('cc-switch:open', async (event, selection) => {
    const frame = event.senderFrame
    if (!frame || frame !== getWindow()?.webContents.mainFrame || new URL(frame.url).origin !== gateway) {
      throw Error('请从本机控制台打开')
    }
    if (busy) throw Error('正在启动 CC Switch')
    busy = true
    try {
      const target = companion(app)
      if (!selection) return await launch(target)
      return await sendProvider(target, selection.client, selection.model)
    } finally { busy = false }
  })
}

if (require.main === module && process.argv[2] === '--prepare') prepare()
module.exports = {register, provider, sendProvider, clients}
