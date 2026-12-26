const { spawn } = require('node:child_process')
const path = require('node:path')
const { createInterface } = require('node:readline')

function bounds (rect, width, height, zoom, scale) {
  if (!rect) return null
  const edge = (n, max) => Math.round(Math.min(Math.max(n * zoom, 0), max) * scale)
  const x = edge(rect.x, width)
  const y = edge(rect.y, height)
  const w = edge(rect.x + rect.w, width) - x
  const h = edge(rect.y + rect.h, height) - y
  return w > 0 && h > 0 ? { type: 'bounds', x, y, w, h } : null
}

class Panel {
  constructor (win, root) {
    this.win = win
    this.root = root
    this.rect = null
    this.theme = 'light'
    this.stopping = false
    for (const name of ['show', 'hide', 'minimize', 'restore', 'resize', 'move']) {
      win.on(name, () => this.place())
    }
    const clear = () => { this.rect = null; this.place() }
    win.webContents.on('render-process-gone', clear)
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) clear()
    })
  }

  status (state, message = '') {
    if (!this.stopping && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send('ps:panel-status', { state, message })
    }
  }

  setTheme (value) {
    if (!['light', 'dark'].includes(value)) throw Error('无效配色')
    this.theme = value
    this.send({ type: 'theme', value })
  }

  async layout (rect) {
    if (rect !== null && (!rect || !['x', 'y', 'w', 'h'].every(k => Number.isFinite(rect[k]) && Math.abs(rect[k]) <= 65535))) {
      throw Error('无效面板位置')
    }
    this.rect = rect
    if (rect) await this.start()
    this.place()
  }

  place () {
    if (!this.connected || this.stopping || this.win.isDestroyed()) return
    const visible = this.rect && this.win.isVisible() && !this.win.isMinimized()
    const size = visible && bounds(this.rect, ...this.win.getContentSize(),
      this.win.webContents.getZoomFactor(),
      require('electron').screen.getDisplayMatching(this.win.getBounds()).scaleFactor)
    const message = size || { type: 'hide' }
    const key = JSON.stringify(message)
    if (this.last !== key && this.send(message)) this.last = key
  }

  send (message) {
    if (!this.connected || this.stopping || !this.pipe?.writable) return false
    this.pipe.write(JSON.stringify(message) + '\n')
    return true
  }

  start () {
    if (this.stopping) return Promise.reject(Error('正在退出'))
    if (this.ready) return this.ready
    if (!process.env.DISPLAY) return Promise.reject(Error('内嵌管理器需要 X11 或 XWayland。请启用 XWayland 后重新启动 PrivateServe。'))
    const xid = this.win.getNativeWindowHandle().readUInt32LE()
    if (!xid) return Promise.reject(Error('无法获取主窗口。请使用 X11 或 XWayland 启动。'))
    this.status('loading')
    const child = this.child = spawn(path.join(this.root, 'cc-panel'), [], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
      env: { ...process.env, GDK_BACKEND: 'x11', CC_SWITCH_GDK_BACKEND: 'x11',
        PS_HOST_PID: String(process.pid), PS_HOST_XID: String(xid) }
    })
    const pipe = this.pipe = child.stdio[3]
    this.ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(Error('内嵌管理器启动超时，请重试。'))
        child.kill()
      }, 60000)
      child.once('error', () => reject(Error('无法启动 CC Switch，请检查安装包。')))
      child.once('close', () => {
        clearTimeout(timeout)
        this.connected = false
        this.ready = this.child = this.pipe = this.last = null
        this.finish?.(Error('管理器连接已断开'))
        const message = 'CC Switch 已停止。若已单独运行，请先退出独立版，再重新加载。'
        reject(Error(message))
        this.status('error', message)
      })
      if (!pipe) return
      const lines = createInterface({ input: pipe })
      lines.on('error', () => pipe.destroy())
      lines.on('line', line => {
        if (this.stopping) return
        if (line === 'ready' && !this.connected) {
          clearTimeout(timeout)
          this.connected = true
          this.setTheme(this.theme)
          this.place()
          this.status('ready')
          resolve()
        } else if (line === 'imported') this.finish?.()
        else if (line === 'failed') this.finish?.(Error('导入失败'))
      })
    })
    return this.ready
  }

  async importProvider (url) {
    if (typeof url !== 'string' || url.length > 16384 || !url.startsWith('ccswitch://v1/import?')) throw Error('无效的导入请求')
    const params = new URL(url).searchParams
    const endpoints = ['http://127.0.0.1:18780', 'http://127.0.0.1:18780/v1']
    if (params.get('resource') !== 'provider' || !endpoints.includes(params.get('endpoint')) ||
        !/^lmg_[\w-]{43}$/.test(params.get('apiKey')) || [...params.keys()].length !== new Set(params.keys()).size) {
      throw Error('无效的导入请求')
    }
    await this.start()
    if (this.finish) throw Error('正在导入，请稍后再试')
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.finish(Error('导入超时')), 15000)
      this.finish = error => {
        clearTimeout(timeout)
        this.finish = null
        if (error) reject(error)
        else resolve()
      }
      if (!this.send({ type: 'import', url })) this.finish(Error('管理器未就绪'))
    })
  }

  async stop () {
    this.stopping = true
    const child = this.child
    if (!child) return
    await new Promise(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 15000)
      child.once('close', () => { clearTimeout(timer); resolve() })
      if (this.pipe?.writable) this.pipe.end('{"type":"quit"}\n')
    })
  }
}

module.exports = { Panel, bounds }
