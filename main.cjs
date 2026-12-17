const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, shell } = require('electron')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const fs = require('node:fs')
const http = require('node:http')
const { autoUpdater } = require('electron-updater')

const url = 'http://127.0.0.1:8780/'
app.setAppUserModelId('local.luocuiyu.modelgateway')
let window
let serverProcess
let ownsServer = false
let tray
let isQuitting = false
let exitPending = false
let closeAction = 'tray'
let trayHintShown = false
const loginFlag = '--start-in-tray'
const closeActionFile = path.join(app.getPath('userData'), 'window-close.json')

function loadCloseAction() {
  try {
    const saved = JSON.parse(fs.readFileSync(closeActionFile, 'utf8'))
    if (['exit', 'tray'].includes(saved.action)) closeAction = saved.action
  } catch { /* Keep the tray default on first launch or unreadable preferences. */ }
}

function requireConsole(event) {
  if (!window || event.senderFrame !== window.webContents.mainFrame ||
      new URL(event.senderFrame.url).origin !== new URL(url).origin) throw Error('仅限本机控制台')
}

ipcMain.handle('window:auto-start', (event, enabled) => {
  requireConsole(event)
  if (process.platform !== 'win32' || !app.isPackaged) return null
  const options = { path: process.execPath, args: [loginFlag] }
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw Error('不支持的启动设置')
    app.setLoginItemSettings({ ...options, openAtLogin: enabled, enabled })
  }
  const state = app.getLoginItemSettings(options)
  return state.openAtLogin && state.executableWillLaunchAtLogin
})

ipcMain.handle('window:close-action', (event, action) => {
  requireConsole(event)
  if (action === undefined) return closeAction
  if (!['exit','tray'].includes(action)) throw Error('不支持的关闭方式')
  const temp = closeActionFile + '.tmp'
  fs.writeFileSync(temp, JSON.stringify({action}), 'utf8')
  fs.renameSync(temp, closeActionFile)
  closeAction = action
  return closeAction
})

function showWindow() {
  if (!window || window.isDestroyed()) createWindow()
  window.show()
  if (window.isMinimized()) window.restore()
  window.focus()
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'tray.png')).resize({ width: 16, height: 16 })
  if (icon.isEmpty()) throw new Error('系统托盘图标无法加载。')
  tray = new Tray(icon)
  tray.setToolTip('PrivateServe · 本机 API 运行中')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开主界面', click: showWindow },
    { type: 'separator' },
    { label: ownsServer ? '退出并停止服务' : '退出应用', click: () => app.quit() }
  ]))
  tray.on('double-click', showWindow)
}

function ready() {
  return new Promise(resolve => {
    const req = http.get(`${url}healthz`, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString()).service === 'local-model-gateway') }
        catch { resolve(false) }
      })
    })
    req.on('error', () => resolve(false))
    req.setTimeout(1000, () => { req.destroy(); resolve(false) })
  })
}

async function startServer() {
  if (await ready()) return
  const script = app.isPackaged ? path.join(process.resourcesPath, 'gateway', 'server.mjs') : path.join(__dirname, 'server.mjs')
  let spawnError
  serverProcess = spawn(process.execPath, [script], {
    cwd: path.dirname(script),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
  serverProcess.on('error', error => { spawnError = error })
  ownsServer = true
  for (let i = 0; i < 40; i++) {
    if (spawnError) throw new Error(`本机 API 服务启动失败：${spawnError.message}`)
    if (await ready()) return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('本机 API 服务未能启动。请检查 8780 端口是否被占用。')
}

ipcMain.handle('kro:signin', (event, input) => {
  requireConsole(event)
  const child = serverProcess
  if (!child?.connected) return { error: '请关闭独立运行的网关并重启桌面应用后登录。' }
  return new Promise(resolve => {
    const id = randomUUID()
    const timer = setTimeout(() => finish({ error: '登录超时，请检查账号状态。' }), 120000)
    function finish (reply) {
      clearTimeout(timer)
      child.off('message', receive)
      child.off('disconnect', disconnected)
      resolve(reply)
    }
    function disconnected () { finish({ error: '本机网关连接中断。' }) }
    function receive (message) { if (message?.id === id) finish({ result: message.result, error: message.error }) }
    child.on('message', receive)
    child.once('disconnect', disconnected)
    child.send({ type: 'kro-signin', id, input }, error => { if (error) disconnected() })
  })
})

ipcMain.handle('quwork:login', event => {
  if (!window || event.senderFrame !== window.webContents.mainFrame || new URL(event.senderFrame.url).origin !== new URL(url).origin) {
    throw Error('仅限本机管理页面登录。')
  }
  return require('./quwork-login.cjs').login(window, serverProcess)
})

function createWindow(startHidden = false) {
  window = new BrowserWindow({ show: !startHidden, width: 1160, height: 800, minWidth: 860, minHeight: 620, backgroundColor: '#FBF7F9', autoHideMenuBar: true, icon: app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(__dirname, 'icon.ico'), webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false } })
  window.setMenu(null)
  window.webContents.on('did-start-loading', () => manager.hide())
  window.webContents.on('render-process-gone', () => manager.hide())
  window.loadURL(url)
  window.webContents.once('did-finish-load', () => {
    if (app.isPackaged) setTimeout(() => { checkForUpdates() }, 2000)
  })
  // Keep the native container alive while CC restores its routing state.
  window.on('close', event => {
    if (isQuitting) return
    event.preventDefault()
    if (exitPending) return
    if (closeAction === 'exit' || !tray) return quitTogether()
    window.hide()
    if (!trayHintShown) {
      trayHintShown = true
      try {
        tray.displayBalloon({title:'PrivateServe 已最小化到托盘', content:'本机网关和 CC Switch 仍在运行。双击托盘图标恢复窗口。'})
      } catch { /* System notifications can be disabled. */ }
    }
  })
  manager.start().catch(() => { /* The embedded page provides retry and diagnostic text. */ })
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://') || /^http:\/\/127\.0\.0\.1:\d+\/$/.test(target)) shell.openExternal(target)
    return { action: 'deny' }
  })
}

let updateState = { status: 'idle' }
let checkPromise
let downloadPromise
function emitUpdate(state) {
  updateState = state
  if (!window || window.isDestroyed()) return
  const fraction = state.total ? Math.max(0, Math.min(1, state.percent / 100)) : 2
  window.setProgressBar(state.status === 'downloading' ? fraction : -1)
  window.webContents.send('update-status', state)
}
function checkForUpdates() {
  if (!app.isPackaged) return Promise.resolve({ status: 'development' })
  if (downloadPromise || updateState.status === 'downloaded') return Promise.resolve(updateState)
  if (checkPromise) return checkPromise
  checkPromise = autoUpdater.checkForUpdates()
    .then(() => updateState)
    .catch(error => { emitUpdate({ status: 'error', message: error.message }); return updateState })
    .finally(() => { checkPromise = undefined })
  return checkPromise
}
autoUpdater.autoDownload = false
autoUpdater.on('checking-for-update', () => emitUpdate({ status: 'checking' }))
autoUpdater.on('update-available', info => emitUpdate({ status: 'available', version: info.version }))
autoUpdater.on('update-not-available', () => emitUpdate({ status: 'latest' }))
autoUpdater.on('download-progress', progress => emitUpdate({ status: 'downloading', percent: progress.percent, speed: progress.bytesPerSecond, transferred: progress.transferred, total: progress.total }))
autoUpdater.on('update-downloaded', info => emitUpdate({ status: 'downloaded', version: info.version }))
autoUpdater.on('error', error => emitUpdate({ status: 'error', message: error.message }))

ipcMain.handle('update:check', checkForUpdates)
ipcMain.handle('update:state', () => updateState)
ipcMain.handle('update:download', () => {
  if (downloadPromise) return downloadPromise
  if (updateState.status !== 'available') return updateState
  emitUpdate({ status: 'downloading' })
  downloadPromise = Promise.resolve()
    .then(() => autoUpdater.downloadUpdate())
    .catch(error => emitUpdate({ status: 'error', message: error.message }))
    .finally(() => { downloadPromise = undefined })
    .then(() => updateState)
  return downloadPromise
})
ipcMain.handle('update:install', () => {
  if (updateState.status === 'downloaded') quitTogether(true)
})
const manager = require('./cc-switch.cjs').register(app, ipcMain, () => window)
ipcMain.handle('app:version', () => app.getVersion())

if (!app.requestSingleInstanceLock()) app.quit()
else {
  let startHidden = process.argv.includes(loginFlag)
  app.on('second-instance', (_event, argv) => {
    if (argv.includes(loginFlag)) return
    startHidden = false
    if (tray) showWindow()
  })
  app.whenReady().then(async () => {
    try { loadCloseAction(); await startServer(); createTray(); createWindow(startHidden) }
    catch (error) { require('electron').dialog.showErrorBox('启动失败', error.message); app.quit() }
  })
  app.on('activate', showWindow)
}
async function quitTogether(install = false) {
  if (exitPending || isQuitting) return
  exitPending = true
  await manager.stop()
  isQuitting = true
  if (install) autoUpdater.quitAndInstall()
  else app.quit()
}
app.on('before-quit', event => {
  if (!isQuitting) {
    event.preventDefault()
    quitTogether()
    return
  }
  if (ownsServer && serverProcess) serverProcess.kill()
  tray?.destroy()
})
