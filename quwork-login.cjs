const { BrowserWindow, WebContentsView, dialog } = require('electron')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const origin = 'https://quwork.cn'
let active = false

// Use only a new, short-lived sign-in window. The user confirms the import
// in native UI. The management renderer never receives the login session.
async function login (parent, gateway) {
  if (active) throw Error('已有 QuWork 登录窗口。')
  if (!gateway?.connected) throw Error('请使用桌面版启动网关，或手动输入模型令牌。')
  const win = new BrowserWindow({
    parent, width: 880, height: 800, minWidth: 590, minHeight: 530, title: '连接 QuWork',
    webPreferences: {
      preload: path.join(__dirname, 'quwork-authorization.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false
    }
  })
  win.setMenu(null)
  // Only the local toolbar can confirm or cancel. The login page has no preload.
  const view = new WebContentsView({
    webPreferences: {
      partition: 'quwork-' + randomUUID(), nodeIntegration: false, sandbox: true,
      contextIsolation: true, devTools: false
    }
  })
  active = true
  const toolbar = win.webContents
  const page = view.webContents
  win.contentView.addChildView(view)
  const layout = () => {
    const [width, height] = win.getContentSize()
    view.setBounds({ x: 0, y: 88, width, height: Math.max(0, height - 88) })
  }
  layout()
  win.on('resize', layout)
  toolbar.on('will-navigate', event => event.preventDefault())
  toolbar.setWindowOpenHandler(() => ({ action: 'deny' }))
  const session = page.session
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('page-title-updated', event => event.preventDefault())
  try {
    return await new Promise((resolve, reject) => {
      let busy = false
      const timeout = setTimeout(() => reject(Error('QuWork 登录超时，请重新登录。')), 600000)
      win.once('closed', () => {
        clearTimeout(timeout)
        resolve(false)
      })
      async function finish () {
        if (busy) return
        busy = true
        toolbar.send('quwork:busy', true)
        try {
          if (new URL(page.getURL()).origin !== origin) throw Error('请先回到 QuWork 页面完成登录。')
          const consent = await dialog.showMessageBox(win, {
            type: 'question', title: '连接 QuWork', buttons: ['授权并保存', '取消'], cancelId: 1,
            message: '将本次登录的模型令牌和积分查询凭据保存到 PrivateServe？',
            detail: '用于调用模型、查询积分及按设置签到。相同账号会更新登录状态，其他账号保留。凭据由当前 Windows 用户加密保存。'
          })
          if (consent.response !== 0 || win.isDestroyed()) return
          const auth = await page.executeJavaScriptInIsolatedWorld(1001, [{ code: `(() => {
            if (location.origin !== 'https://quwork.cn') return null
            const session = JSON.parse(localStorage.getItem('quwork-chat-auth') || 'null')?.session
            return session && { llmToken: session.llmToken, accessToken: session.accessToken,
              userId: session.user?.id, expiresAt: session.expiresAt }
          })()` }])
          if (!auth?.llmToken) throw Error('没有可用的模型令牌，请确认已完成登录并开通模型服务。')
          win.setClosable(false)
          await sendSession(gateway, auth)
          resolve(true)
        } catch (error) {
          if (!win.isDestroyed()) {
            win.setClosable(true)
            await dialog.showMessageBox(win, { type: 'warning', message: error.message })
          }
        } finally {
          busy = false
          if (!toolbar.isDestroyed()) toolbar.send('quwork:busy', false)
        }
      }
      toolbar.ipc.on('quwork:finish', finish)
      toolbar.ipc.on('quwork:cancel', () => { if (!busy) win.close() })
      for (const content of [toolbar, page]) {
        content.on('before-input-event', (event, input) => {
          if (input.type === 'keyDown' && input.control && input.key === 'Enter') {
            event.preventDefault()
            if (!input.isAutoRepeat) finish()
          }
        })
      }
      win.loadFile(path.join(__dirname, 'quwork-authorization.html'))
        .then(() => page.loadURL(origin + '/chat/login'))
        .catch(() => reject(Error('QuWork 登录页加载失败，请检查网络。')))
    })
  } finally {
    active = false
    if (!page.isDestroyed()) page.close()
    if (!win.isDestroyed()) win.destroy()
    await session.clearStorageData().catch(() => {})
  }
}

function sendSession (gateway, session) {
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const timer = setTimeout(() => done(Error('网关未响应，请检查账号状态。')), 35000)
    function done (error) {
      clearTimeout(timer)
      gateway.off('message', receive)
      if (error) reject(error)
      else resolve()
    }
    function receive (message) {
      if (message?.id === id) done(message.error ? Error(message.error) : null)
    }
    gateway.on('message', receive)
    gateway.send({ type: 'quwork-login', id, session }, error => { if (error) done(Error('网关连接中断。')) })
  })
}

module.exports = { login }
