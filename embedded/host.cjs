const net = require('node:net')
const { randomBytes } = require('node:crypto')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')

// Only the child we start knows the random local pipe name and handshake.
class Panel {
  constructor(app, window) {
    this.app = app
    this.window = window
    this.bounds = null
    this.child = null
    this.socket = null
    this.ready = null
    this.stopping = false
    this.theme = null
    this.themeReady = false
  }

  status(state, message = '') {
    if (!this.window.isDestroyed()) this.window.webContents.send('cc-switch:status', {state, message})
  }

  start() {
    if (this.stopping) return Promise.reject(Error('正在退出'))
    if (this.ready) return this.ready
    if (this.child) return Promise.reject(Error('组件正在停止，请稍后重试'))
    this.status('loading')
    this.ready = this.connect().catch(error => {
      this.ready = null
      this.status('error', error.message)
      throw error
    })
    return this.ready
  }

  connect() {
    const name = '\\\\.\\pipe\\PrivateServe-' + randomBytes(20).toString('hex')
    const token = randomBytes(32).toString('hex')
    const hwnd = this.window.getNativeWindowHandle().readBigUInt64LE().toString()
    const dir = this.app.isPackaged ? process.resourcesPath : path.join(__dirname,'..','release')
    const target = path.join(dir, 'embedded', 'PrivateServe-Panel.exe')
    return new Promise((resolve,reject) => {
      const server = net.createServer()
      let connected = false
      const timeout = setTimeout(() => fail('内嵌管理器启动超时，请检查 WebView2 运行环境。'), 60000)
      const fail = message => {
        clearTimeout(timeout)
        server.close()
        if (!connected) reject(Error(message))
      }
      server.on('error', () => fail('无法创建本机通信管道。'))
      server.on('connection', socket => {
        socket.on('error', () => socket.destroy())
        const lines = createInterface({input:socket})
        let authenticated = false
        lines.on('line', line => {
          if (!authenticated) {
            if (connected || line !== token || this.stopping) return socket.destroy()
            authenticated = connected = true
            clearTimeout(timeout)
            server.close()
            this.socket = socket
            this.themeReady = false
            this.layout(this.bounds)
            this.status('ready')
            resolve()
          } else if (line === 'theme-ready' && this.socket === socket) {
            // Older panels treat unknown messages as a request to hide.
            this.themeReady = true
            this.syncTheme()
          } else if (line === 'imported') this.ack?.()
        })
        socket.on('close', () => {
          if (this.socket !== socket) return
          this.socket = null
          this.themeReady = false
          this.ack?.(Error('导入连接已断开'))
        })
      })
      server.listen(name, () => {
        if (this.stopping) return fail('正在退出')
        const child = this.child = spawn(target, [], {
          cwd:path.dirname(target), windowsHide:true, stdio:'ignore',
          env:{...process.env, PS_HOST_PIPE:name, PS_HOST_TOKEN:token,
            PS_HOST_HWND:hwnd, PS_HOST_PID:String(process.pid)}
        })
        child.on('error', () => fail('无法启动内嵌管理器，请检查安装文件。'))
        child.once('close', () => {
          this.child = this.ready = null
          this.socket?.destroy()
          if (!connected) fail('内嵌管理器未启动。若已单独运行 CC Switch，请退出后重试。')
          else if (!this.stopping) this.status('error','管理器已停止，可以重新加载。')
        })
      })
    })
  }

  setTheme(value) {
    if (value !== 'light' && value !== 'dark') throw Error('无效的界面配色')
    if (this.theme === value) return
    this.theme = value
    this.syncTheme()
  }

  syncTheme() {
    if (this.theme && this.themeReady && this.socket && !this.socket.destroyed && !this.stopping) {
      this.send({type:'theme', value:this.theme})
    }
  }

  layout(rect) {
    this.bounds = rect
    if (!this.socket || this.socket.destroyed || this.stopping) return
    if (!rect) return this.send({type:'hide'})
    const [width,height] = this.window.getContentSize()
    const scale = require('electron').screen.getDisplayMatching(this.window.getBounds()).scaleFactor
    const zoom = this.window.webContents.getZoomFactor()
    const clamp = (value, max) => Math.max(0, Math.min(max, value * zoom))
    const x = clamp(rect.x,width), y = clamp(rect.y,height)
    const w = clamp(rect.w,width-x), h = clamp(rect.h,height-y)
    const px = n => Math.round(n*scale)
    this.send({type:'bounds',x:px(x),y:px(y),w:px(w),h:px(h)})
  }

  send(message) {
    this.socket.write(JSON.stringify(message)+'\n')
  }

  async importProvider(params) {
    await this.start()
    if (!this.socket || this.socket.destroyed || this.ack) throw Error('管理器未就绪')
    return new Promise((resolve,reject) => {
      const timer = setTimeout(()=>this.ack?.(Error('导入超时')),15000)
      this.ack = error => {
        clearTimeout(timer)
        this.ack = null
        if (error) reject(error)
        else resolve()
      }
      this.send({type:'import', url:'ccswitch://v1/import?' + new URLSearchParams(params)})
    })
  }

  stop() {
    this.stopping = true
    const child = this.child
    if (!child) return Promise.resolve()
    return new Promise(resolve => {
      const timer = setTimeout(() => child.kill(), 15000)
      child.once('close', () => { clearTimeout(timer); resolve() })
      this.socket?.end('{"type":"quit"}\n')
    })
  }
}

module.exports = {Panel}
