const { app, BrowserWindow, Menu, Tray, ipcMain, shell, dialog, nativeTheme } = require('electron')
const { fork, spawn } = require('node:child_process')
const { randomUUID, createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { pipeline } = require('node:stream/promises')
const { pathToFileURL } = require('node:url')

app.setName('PrivateServe')
app.setDesktopName('privateserve-desktop.desktop')
const root = path.dirname(process.resourcesPath)
const gateway = path.join(root, 'gateway')
const data = app.getPath('userData')
const startup = path.join(app.getPath('appData'), 'autostart', 'privateserve-desktop.desktop')
const closeFile = path.join(data, 'close-action')
const icon = path.join(gateway, 'brand-icon.png')
let win, child, tray, origin, quitting = false
let close = 'tray'
let dark = nativeTheme.shouldUseDarkColors
try { if (fs.readFileSync(closeFile, 'utf8') === 'exit') close = 'exit' } catch {}

function register (key, action) {
  ipcMain.handle('ps:' + key, (event, input) => {
    if (!win || event.senderFrame !== win.webContents.mainFrame || new URL(event.senderFrame.url).origin !== origin) {
      throw Error('请从 PrivateServe 主窗口操作')
    }
    return action(input)
  })
}

function save (name, content) {
  fs.mkdirSync(path.dirname(name), { recursive: true })
  const temp = name + '.' + randomUUID()
  fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temp, name)
}

register('close', value => {
  if (value !== undefined) {
    if (!['tray', 'exit'].includes(value)) throw Error('无效选项')
    save(closeFile, value)
    close = value
  }
  return close
})
register('startup', enabled => {
  if (enabled === true) save(startup, '[Desktop Entry]\nType=Application\nName=PrivateServe\nExec=/usr/bin/privateserve-desktop --start-in-tray\nTerminal=false\n')
  if (enabled === false) fs.rmSync(startup, { force: true })
  const exists = fs.existsSync(startup)
  return { registered: exists, enabled: exists, blocked: false }
})
register('theme', mode => {
  dark = mode === 'dark'
  nativeTheme.themeSource = dark ? 'dark' : 'light'
})
function launchManager (link) {
  return new Promise((resolve, reject) => {
    const cc = spawn(path.join(root, 'cc-switch'), link ? [link] : [], {
      detached: true, stdio: 'ignore', env: { ...process.env, GTK_THEME: dark ? 'Adwaita:dark' : 'Adwaita' }
    })
    // A link must go through the short-lived single-instance forwarder.
    // Fail closed if it started a persistent process with the key in argv.
    const timer = setTimeout(() => {
      if (link) reject(Error('未收到导入确认'))
      else resolve()
    }, link ? 5000 : 1200)
    cc.once('error', () => { clearTimeout(timer); reject(Error('CC Switch 启动失败')) })
    cc.once('exit', code => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(Error('CC Switch 已退出'))
    })
    cc.unref()
  })
}
register('manager', async link => {
  if (link !== undefined) {
    if (typeof link !== 'string' || link.length > 16384 || !link.startsWith('ccswitch://v1/import?')) throw Error('无效的导入请求')
    const params = new URL(link).searchParams
    if (params.get('resource') !== 'provider' || !/^lmg_[\w-]{43}$/.test(params.get('apiKey'))) throw Error('无效的导入请求')
  }
  await launchManager()
  if (link) await launchManager(link)
})
register('quwork', () => require('./quwork-login.cjs').login(win, child))
register('kro', input => new Promise(resolve => {
  const id = randomUUID()
  const timer = setTimeout(() => done({ error: '登录超时' }), 120000)
  function done (reply) {
    clearTimeout(timer)
    child.off('message', receive)
    resolve(reply)
  }
  function receive (message) { if (message.id === id) done({ result: message.result, error: message.error }) }
  child.on('message', receive)
  child.send({ type: 'kro-signin', id, input }, e => { if (e) done({ error: '账号服务已断开' }) })
}))

register('download', async () => {
  const { checkRelease } = await import(pathToFileURL(path.join(gateway, 'linux/releases.mjs')).href)
  const { update } = await checkRelease('Desktop')
  if (!update) return '未找到更新'
  const dir = fs.mkdtempSync(path.join(app.getPath('downloads'), 'PrivateServe-'))
  const file = path.join(dir, update.name)
  try {
    const response = await fetch(update.url, { signal: AbortSignal.timeout(600000) })
    if (!response.ok || !response.body) throw Error('下载失败')
    const hash = createHash('sha256')
    await pipeline(response.body, async function * (chunks) {
      for await (const chunk of chunks) { hash.update(chunk); yield chunk }
    }, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }))
    if (hash.digest('hex') !== update.sha256) throw Error('校验失败')
  } catch (e) {
    fs.rmSync(file, { force: true })
    throw e
  }
  shell.showItemInFolder(file)
  return '已通过 SHA-256 校验，请退出应用后使用系统安装器安装。'
})

function show () {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

async function start () {
  Menu.setApplicationMenu(null)
  const ready = await new Promise((resolve, reject) => {
    child = fork(path.join(gateway, 'linux/serve.mjs'), [], {
      cwd: gateway, execPath: path.join(root, 'node'), execArgv: [],
      env: { ...process.env, PS_DESKTOP_HOME: path.join(data, 'gateway'),
        PS_CONTAINER: '0', API_PORT: '18780', ADMIN_PORT: '18781', API_ORIGIN: '', ADMIN_ORIGIN: '' },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    })
    const timer = setTimeout(() => reject(Error('网关启动超时')), 20000)
    child.on('error', reject)
    child.once('exit', () => {
      clearTimeout(timer)
      if (!win) reject(Error('网关无法启动，请检查本机 18780 和 18781 端口是否已被占用。'))
      else if (!quitting) {
        win.destroy()
        dialog.showErrorBox('PrivateServe', '网关意外退出，请重新启动。')
        app.quit()
      }
    })
    child.once('message', msg => {
      clearTimeout(timer)
      if (msg.type !== 'ready' || msg.origin !== 'http://127.0.0.1:18781') reject(Error('启动信息无效'))
      else resolve(msg)
    })
  })
  origin = ready.origin
  win = new BrowserWindow({
    width: 1240, height: 840, minWidth: 840, minHeight: 620, show: false, icon,
    backgroundColor: '#f7f7f9', webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), sandbox: true, nodeIntegration: false,
      contextIsolation: true, partition: 'privateserve-console'
    }
  })
  const contents = win.webContents
  contents.session.setPermissionRequestHandler((_wc, _permission, respond) => respond(false))
  await contents.session.cookies.set({
    url: origin, name: ready.cookie, value: ready.token, path: '/', httpOnly: true, sameSite: 'strict'
  })
  contents.on('will-navigate', (event, url) => { if (new URL(url).origin !== origin) event.preventDefault() })
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  tray = new Tray(path.join(__dirname, 'tray.png'))
  tray.setToolTip('PrivateServe')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 PrivateServe', click: show },
    { label: '退出', click: () => app.quit() }
  ]))
  tray.on('click', show)
  win.on('close', event => {
    if (quitting) return
    event.preventDefault()
    if (close === 'tray') win.hide()
    else app.quit()
  })
  await win.loadURL(origin + '/')
  if (!process.argv.includes('--start-in-tray')) show()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', show)
  app.on('before-quit', () => { quitting = true; child?.kill(); tray?.destroy() })
  app.whenReady().then(start).catch(e => {
    dialog.showErrorBox('PrivateServe 启动失败', e.message)
    app.quit()
  })
}
