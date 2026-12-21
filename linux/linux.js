// Wrapped at build time with the shared CC Switch client list and provider() function.
const native = window.linuxEdition === 'Desktop' && Boolean(window.desktop)
const byId = id => document.getElementById(id)
document.documentElement.classList.toggle('native', native)

async function showKeys () {
  const list = byId('linux-keys')
  const { keys } = await json('/admin/keys')
  const imports = keys.filter(k => k.name.startsWith('CC Switch · '))
  const heading = document.createElement('h3')
  heading.textContent = '专用密钥 · ' + imports.length
  list.replaceChildren(heading)
  for (const key of imports.reverse()) {
    const row = document.createElement('article')
    const title = document.createElement('div')
    const detail = document.createElement('small')
    title.textContent = key.name.slice('CC Switch · '.length)
    detail.textContent = '尾号 ' + key.suffix + ' · ' + new Date(key.createdAt).toLocaleDateString('zh-CN')
    title.append(detail)
    const revoke = document.createElement('button')
    revoke.className = 'btn danger'
    revoke.textContent = '撤销'
    revoke.onclick = async () => {
      if (!await ask('撤销专用密钥？', '使用尾号 ' + key.suffix + ' 的客户端将停止访问。', '撤销')) return
      revoke.disabled = true
      try {
        await json('/admin/keys/' + key.id, { method: 'DELETE' })
        await Promise.all([showKeys(), loadKeys()])
        toast('已撤销专用密钥')
      } catch (error) { notice(error.message, true) }
      finally { revoke.disabled = false }
    }
    row.append(title, revoke)
    list.append(row)
  }
  list.hidden = !imports.length
}

async function connect ({ client, model, responses }) {
  const params = provider(client, model, responses)
  if (!await ask('导入到 ' + clients[client] + '？',
    '模型 ' + model + '，地址 ' + params.endpoint + '。系统会通过 CC Switch 链接传递专用密钥，本机其他进程可能看到链接。仅在可信电脑上继续，取消导入后请撤销密钥。', '生成并导入')) {
    return null
  }
  const name = ('CC Switch · ' + clients[client] + ' · ' + model).slice(0, 60)
  const { key } = await json('/admin/keys', { method: 'POST', body: JSON.stringify({ name }) })
  try {
    const link = 'ccswitch://v1/import?' + new URLSearchParams({ ...params, apiKey: key.secret })
    if (native) await window.desktop.openManager(link)
    else location.assign(link)
  } catch {
    await json('/admin/keys/' + key.id, { method: 'DELETE' })
    throw Error('启动失败，新密钥已撤销。')
  }
  showKeys().catch(() => {})
  return { suffix: key.secret.slice(-4) }
}

function updates () {
  const button = byId('check-update')
  const download = byId('download-update')
  const status = byId('update-state')
  const details = document.createElement('p')
  details.id = 'linux-download'
  details.className = 'hint'
  document.querySelector('.update-panel').append(details)
  button.onclick = async () => {
    button.disabled = true
    download.hidden = true
    details.textContent = ''
    status.textContent = '正在查询 GitHub…'
    try {
      const { update, published } = await json('/admin/linux-release')
      status.textContent = update ? '发现新版本 ' + update.version + ' · 预览 ' + update.preview :
        published ? '已是最新版本' : '尚未找到比当前构建更新的安装包'
      if (!update) return
      details.textContent = update.name + ' · SHA-256 ' + update.sha256
      download.hidden = false
      download.textContent = native ? '下载并校验' : '下载到本机'
      download.onclick = async () => {
        if (!native) {
          window.open(update.url, '_blank', 'noopener,noreferrer')
          status.textContent = '请将下载的文件传至服务器，校验后按部署指南升级。'
          return
        }
        button.disabled = download.disabled = true
        status.textContent = '正在下载安装包…'
        try { status.textContent = await window.desktop.download() }
        catch (e) { status.textContent = e.message }
        finally { button.disabled = download.disabled = false }
      }
    } catch (e) { status.textContent = e.message }
    finally { button.disabled = false }
  }
}

function routerSettings () {
  const endpoint = '/admin/linux-router-keys'
  const dialog = document.createElement('dialog')
  dialog.id = 'router-dialog'
  dialog.setAttribute('aria-labelledby', 'router-heading')
  dialog.innerHTML = `<form>
    <h2 id="router-heading">Free-LLM 供应商密钥</h2>
    <label for="router-provider">供应商</label>
    <select id="router-provider" required></select>
    <p id="router-host" class="hint"></p>
    <div id="router-keys"></div>
    <label for="router-key">新增 API Key</label>
    <input id="router-key" type="password" required autocomplete="off" maxlength="8192">
    <p class="hint" role="status" id="router-status"></p>
    <div class="dialog-actions"><button type="button" class="button" id="router-close">关闭</button>
    <button class="button primary" type="submit">保存并测试</button></div>
  </form>`
  document.body.append(dialog)
  const form = dialog.querySelector('form')
  const select = byId('router-provider')
  const input = byId('router-key')
  const status = byId('router-status')
  let providers = []
  function render () {
    input.value = ''
    const provider = providers.find(item => item.id === select.value)
    const list = byId('router-keys')
    list.replaceChildren()
    byId('router-host').textContent = provider ? '发送至 ' + provider.host + '，测试可能消耗额度。' : ''
    for (const key of provider?.keys || []) {
      const row = document.createElement('article')
      row.textContent = key.masked
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'button danger'
      remove.textContent = '移除'
      remove.onclick = async () => {
        if (await ask('移除供应商密钥？', provider.name + ' · ' + key.masked, '移除')) {
          await run('DELETE', { provider: provider.id, id: key.id })
        }
      }
      row.append(remove)
      list.append(row)
    }
  }
  async function run (method, data) {
    if (form.inert) return
    form.inert = true
    status.textContent = '正在处理…'
    try {
      const result = method && await json(endpoint, { method, body: JSON.stringify(data) })
      const current = select.value
      providers = await json(endpoint)
      select.replaceChildren(...providers.map(item => new Option(item.name + ' · ' + item.keys.length, item.id)))
      if (providers.some(item => item.id === current)) select.value = current
      render()
      status.textContent = !method ? '' : method === 'DELETE' ? '已移除' :
        result.verified === false ? '已保存，测试未通过，请核对密钥。' : result.verified ? '已保存，测试通过' : '已保存'
      if (method) { loadFreeLlm(); loadModels(true) }
    } catch (e) { status.textContent = e.message }
    finally { form.inert = false }
  }
  byId('free-llm-settings').onclick = event => {
    event.preventDefault()
    dialog.showModal()
    run()
  }
  select.onchange = () => { status.textContent = ''; render() }
  form.onsubmit = event => {
    event.preventDefault()
    run('POST', { provider: select.value, key: input.value })
  }
  byId('router-close').onclick = () => dialog.close()
  dialog.addEventListener('close', () => { input.value = '' })
}

function init () {
  routerSettings()
  const label = native ? 'Linux 桌面版' : window.linuxEdition === 'Docker' ? 'Docker 服务器版' : 'Linux 服务器版'
  byId('linux-edition').textContent = label
  byId('linux-logout').hidden = native
  byId('version').textContent = label + ' · ' + window.linuxVersion
  byId('app-version').textContent = window.linuxVersion
  byId('cc-manager').hidden = !native
  byId('cc-manager').removeAttribute('aria-pressed')
  byId('cc-manager').textContent = '打开管理器 ↗'
  byId('cc-manager').onclick = () => window.desktop.openManager().catch(() => notice('CC Switch 启动失败，请检查桌面环境和 WebKit 依赖。', true))
  if (!native) {
    byId('guide-cc').querySelector('strong').textContent = '客户端导入'
    byId('cc-import').textContent = '生成专用密钥并导入本机 CC Switch'
    const tip = document.createElement('p')
    tip.className = 'hint'
    tip.textContent = '请先在浏览器所在的电脑上安装 CC Switch，并确保它能访问上方的模型接口。未打开应用时，请撤销下方的新密钥。'
    byId('cc-form').append(tip)
  }
  const list = document.createElement('section')
  list.hidden = true
  list.id = 'linux-keys'
  document.querySelector('.cc-tools').append(list)
  const refresh = () => {
    if (location.hash === '#switch') showKeys().catch(e => notice(e.message, true))
  }
  addEventListener('hashchange', refresh)
  refresh()
  updates()
}
window.linuxTools = { init, ccInfo: async () => ({ clients, version: '4.0.56' }), ccOpen: connect }
