import { randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { problem } from './adapters.mjs'
import { verifyKroIdentity } from './krowork-login.mjs'

function spawnPlugin () {
  // Ignore host-specific plugin overrides, especially alternate authentication URLs.
  const worker = new Worker(new URL('./kro-plugin-worker.mjs', import.meta.url), {
    env: {}, execArgv: []
  })
  let stopped = false
  function stop () {
    stopped = true
    return worker.terminate()
  }
  function run (input) {
    if (stopped) throw problem(410, '登录已结束，请重新登录。')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { fail(); stop() }, 55000)
      function cleanup () {
        clearTimeout(timer)
        worker.off('message', finish)
        worker.off('error', fail)
        worker.off('exit', fail)
      }
      function finish (result) { cleanup(); resolve(result) }
      function fail () { cleanup(); reject(problem(502, 'KroWork 登录组件未响应，请重试。')) }
      worker.once('message', finish)
      worker.once('error', fail)
      worker.once('exit', fail)
      worker.postMessage(input)
    })
  }
  worker.on('error', () => { stopped = true })
  return { run, stop }
}

export function createKroPlugin (provider, call, now, spawn = spawnPlugin) {
  let nextSms = 0
  let active
  async function grant (result, old) {
    const { access, refresh } = result
    if (typeof access !== 'string' || access.length > 8192 ||
        (refresh && (typeof refresh !== 'string' || !/^[!-~]{1,16384}$/.test(refresh)))) {
      throw problem(502, 'KroWork 返回的授权信息不完整。')
    }
    const claims = await verifyKroIdentity(call, provider, access, 'krow-website', undefined, now)
    const subject = claims.sub
    if (!/^[!-~]{1,255}$/.test(subject) || (old && old.subject !== subject)) {
      throw problem(401, 'KroWork 账号身份不匹配，请重新登录。')
    }
    return {
      subject, name: String(claims.name || claims.preferred_username || claims.email || subject).slice(0, 50),
      config: { id: 'krowork', region: 'cn', mode: 'direct', userId: subject,
        key: access, deviceId: old?.config.deviceId || randomUUID() },
      plugin: true, browserClient: undefined, expires: claims.exp * 1000, refresh: refresh || old?.refresh
    }
  }

  function begin () {
    if (active) throw problem(409, '已有 KroWork 登录窗口，请先完成或关闭。')
    let worker, sent = false
    const flow = {
      id: 'krowork', region: 'cn', desktop: true, prompt: {}, expires: now() + 300000,
      async cancel () {
        if (active === flow) active = null
        const current = worker
        worker = null
        await current?.stop()
      },
      async submit (input) {
        if (active !== flow || now() >= flow.expires) throw problem(410, '登录已过期，请重试。')
        const action = input?.action
        let payload
        if (!sent && action === 'sms' && typeof input.phone === 'string' && /^1[3-9]\d{9}$/.test(input.phone)) {
          if (now() < nextSms) throw problem(429, '请在上次发送满 60 秒后再试。')
          nextSms = now() + 60000
          payload = { action, phone: input.phone }
        } else if (sent && action === 'verify' && typeof input.code === 'string' && /^\d{6}$/.test(input.code)) {
          payload = { action, code: input.code }
        } else if (!sent && action === 'email' && typeof input.email === 'string' && input.email.length <= 254 &&
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) && typeof input.password === 'string' &&
            input.password.length > 0 && input.password.length <= 1024) {
          payload = { action, email: input.email, password: input.password }
        } else throw problem(400, '请检查手机号、验证码或邮箱登录信息。')
        worker ??= spawn()
        const result = await worker.run(payload)
        if (active !== flow) throw problem(410, '登录已取消。')
        if (action === 'sms' && result.sent) {
          sent = true
          return { sent: true }
        }
        await flow.cancel()
        if (result.failed) throw problem(401, action === 'sms' ? '验证码发送失败，请检查手机号、网络或稍后重试。'
          : '登录未完成，请核对登录信息和网络。如需额外验证，请在 KroWork 官方页面完成验证。')
        return { grant: await grant(result) }
      }
    }
    active = flow
    return flow
  }

  async function renew (account) {
    if (!account.refresh) throw problem(401, '此账号需要重新登录。')
    const worker = spawn()
    try {
      const result = await worker.run({ action: 'refresh', refresh: account.refresh })
      if (result.failed) throw problem(result.expired ? 401 : 502,
        result.expired ? 'KroWork 登录已失效，请重新登录。' : 'KroWork 暂时无法续期，请稍后重试。')
      return await grant(result, account)
    } finally { await worker.stop() }
  }
  return { begin, renew }
}
