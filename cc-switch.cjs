const { Panel } = require('./embedded/host.cjs')
const version = '4.0.56'
const gateway = 'http://127.0.0.1:8780'
const clients = {
  claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', dsh: 'DeepSeek Harness',
  'claude-desktop': 'Claude Desktop', agy: 'Antigravity CLI', grokbuild: 'Grok Build',
  openclaw: 'OpenClaw', hermes: 'Hermes Agent', pi: 'Pi', mcode: 'MiniMax Code',
  kimi: 'Kimi Code', omp: 'Oh My Pi', copilot: 'GitHub Copilot CLI',
  workbuddy: 'WorkBuddy', zcode: 'ZCode'
}

function provider(client, model, poolResponses = false) {
  if (typeof client !== 'string' || !Object.hasOwn(clients, client)) throw Error('请选择支持的客户端')
  if (typeof model !== 'string' || !model || model.length > 512 || /[\x00-\x1f\x7f"'\\$\x60{},]/.test(model)) {
    throw Error('此模型 ID 不支持快捷导入，请在 CC Switch 中手动配置')
  }
  const anthropic = client === 'claude' || client === 'claude-desktop'
  const responses = client === 'codex' && (/^(quwork|free-llm)\//.test(model) || poolResponses === true)
  const params = {
    resource: 'provider', app: client, name: 'PrivateServe · ' + model,
    endpoint: anthropic ? gateway : gateway + '/v1',
    apiFormat: anthropic ? 'anthropic' : responses ? 'openai_responses' : 'openai_chat',
    model, enabled: 'false', homepage: 'https://github.com/luocuiyu/PrivateServe'
  }
  if (anthropic) Object.assign(params, {haikuModel:model, sonnetModel:model, opusModel:model, fableModel:model})
  return params
}

async function sendProvider(target, client, model, start, request = fetch, poolResponses = false) {
  const params = provider(client, model, poolResponses)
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
    throw Error(removed?.ok ? '导入失败，已撤销新密钥' : '导入失败，请在 API 密钥页撤销刚生成的密钥')
  }
  return {id:key.id, name, suffix:key.secret.slice(-4)}
}

function register(app, ipcMain, getWindow) {
  let panel
  let busy = false
  function getPanel() {
    if (!panel) panel = new Panel(app, getWindow())
    return panel
  }
  function check(event) {
    const frame = event.senderFrame
    if (!frame || frame !== getWindow()?.webContents.mainFrame || new URL(frame.url).origin !== gateway)
      throw Error('请从本机控制台打开')
    return getPanel()
  }
  ipcMain.handle('cc-switch:info', () => ({clients,version}))
  ipcMain.handle('cc-switch:theme', (event, value) => check(event).setTheme(value))
  ipcMain.handle('cc-switch:layout', async (event, rect) => {
    const host = check(event)
    if (rect && !['x','y','w','h'].every(k => Number.isFinite(rect[k]))) throw Error('无效的显示区域')
    host.layout(rect)
    if (rect) await host.start()
  })
  ipcMain.handle('cc-switch:open', async (event, selection) => {
    const host = check(event)
    if (busy) throw Error('请等待上一次导入完成')
    busy = true
    try {
      await host.start()
      if (!selection) return
      return await sendProvider(host, selection.client, selection.model,
        (target, params) => target.importProvider(params), fetch, selection.responses)
    } finally { busy = false }
  })
  return {
    start: () => getPanel().start(),
    hide: () => panel?.layout(null),
    stop: () => panel?.stop() ?? Promise.resolve()
  }
}

module.exports = {register, provider, sendProvider, clients}
