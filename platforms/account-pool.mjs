import { randomUUID, createHash } from 'node:crypto'
import path from 'node:path'
import { createVault } from '../quwork-adapter/vault.mjs'
import { deviceLogin } from './device-login.mjs'
import { kroAppClient, kroRegistration } from './krowork-login.mjs'
import { dailyActions, kroDaily } from './daily-credits.mjs'
import { createBohr } from './bohrium.mjs'
import { adapter, platforms, problem, validateConfig } from './adapters.mjs'

const groups = Object.entries(platforms).flatMap(([id, p]) =>
  (p.international ? ['cn', 'global'] : ['cn']).map(region => ({
    id, region, source: id + '-' + region, name: p.name + (p.international ? (region === 'cn' ? ' 国内版' : ' 国际版') : '')
  })))
const sourceOf = model => model.split('/')[0]
const inGroup = (record, source) => record.config.id + '-' + record.config.region === source
const balanceTTL = 5 * 60 * 1000
function recentBalance (info) {
  if (!info.balanceError && !info.error && Date.now() - info.balance?.updatedAt < balanceTTL) return info.balance
}

// A zero balance is evidence about the account, not a replacement for an upstream error.
function describeFailure (info, error) {
  const balance = recentBalance(info)
  if (balance && (error.status === 402 || error.kind === 'unclassified')) {
    if (balance.remaining <= 0) {
      error.balanceHint = '额度已耗尽 · 剩余 0 ' + balance.unit
    } else if (error.status === 402) {
      error.balanceHint = '计费受限 · 剩余 ' + balance.remaining.toLocaleString('zh-CN', { maximumFractionDigits: 8 }) + ' ' + balance.unit
    }
  }
  info.lastError = error.status ? error.message : '上游请求失败，请稍后重试。'
  info.lastKind = error.kind
}
export const isAccountModel = model => typeof model === 'string' && model.includes('/') && groups.some(g => g.source === sourceOf(model))

export function createAccountPools (dir, request = fetch, vault = createVault(path.join(dir, 'accounts')), login = deviceLogin(request), bohr = createBohr(dir)) {
  const provider = group => group.id === 'bohrium' ? bohr : login
  const register = kroRegistration(request, region => createVault(path.join(dir, 'krowork-client-' + region)))
  const adapterFor = config => config.mode === 'cli' ? bohr.client(config) : adapter(config, request)
  let records = [], rotation = [], locked = false
  const runtime = new Map(), sessions = new Map(), cursors = new Map()
  const checkin = dailyActions()
  const ready = vault.load().then(saved => {
    if (!saved) return
    for (const account of saved.records) {
      // Show pre-suspension records, but don't contact the international
      // service until the user explicitly enables them or signs in again.
      if (inGroup(account, 'krowork-global') && !account.regionalLogin) {
        Object.assign(account, { enabled: false, fixed: false, regionalLogin: true })
      }
      if (account.config.mode === 'cli') {
        bohr.validate(account.config)
        continue
      }
      if (account.config.mode !== 'direct' || !groups.some(g => inGroup(account, g.source))) throw new Error()
      validateConfig(account.config)
    }
    records = saved.records
    rotation = saved.rotation
  }).catch(() => { locked = true })
  let tail = ready
  function write (change) {
    const task = tail.then(async () => {
      const state = { records: records.map(a => ({ ...a })), rotation: [...rotation] }
      change(state)
      if (state.records.length) await vault.save(state)
      else await vault.clear()
      records = state.records
      rotation = state.rotation
    })
    tail = task.catch(() => {})
    return task
  }
  function cache (uid) {
    if (!runtime.has(uid)) runtime.set(uid, { rows: [] })
    return runtime.get(uid)
  }
  function current (uid) {
    const item = records.find(r => r.uid === uid && r.enabled)
    if (!item) throw problem(409, '账号已停用或移除。')
    return item
  }

  async function client (uid, rejectedKey) {
    const account = current(uid)
    if (account.config.mode === 'cli') return bohr.client(account.config)
    const info = cache(uid)
    const stale = rejectedKey === account.config.key || account.expires <= Date.now() + (account.refresh ? 60000 : 0)
    if (stale && !info.renewing) {
      info.renewing = login.renew(account).then(grant => write(state => {
        const entry = state.records.find(a => a.uid === uid && a.config === account.config)
        if (entry) Object.assign(entry, grant, { name: entry.name })
      })).finally(() => { delete info.renewing })
    }
    await info.renewing
    return adapter(current(uid).config, request)
  }

  async function refresh (uid, force = false, credits = false) {
    const info = cache(uid)
    try {
      if (!info.loading && (force || !info.checked || Date.now() - info.checked > (info.error ? 60000 : 600000))) {
        info.loading = client(uid).then(api => api.discover()).then(rows => {
          Object.assign(info, { rows, error: null, needsLogin: false, errorStatus: null })
        }).catch(error => {
          info.error = error.status ? error.message : '模型更新失败。'
          info.errorStatus = error.status || 502
          info.needsLogin = error.status === 401
          if ([401, 403].includes(error.status)) info.rows = []
        }).finally(() => { info.checked = Date.now(); delete info.loading })
      }
      await info.loading
      if ((credits || !info.balanceChecked || Date.now() - info.balanceChecked > balanceTTL) && !info.error && !info.checkingBalance) {
        info.balanceChecked = Date.now()
        info.checkingBalance = client(uid).then(api => api.balance()).then(balance => {
          Object.assign(info, { balance, balanceError: null })
        }).finally(() => { delete info.checkingBalance })
      }
      await info.checkingBalance
    } catch (error) { info.balanceError = error.status ? error.message : '积分更新失败。' }
  }

  function selected (source) {
    const enabled = records.filter(a => inGroup(a, source) && a.enabled)
    if (rotation.includes(source)) return enabled
    const fixed = enabled.find(a => a.fixed) || enabled[0]
    return fixed ? [fixed] : []
  }

  function savedClient (group) {
    return records.findLast(a => a.browserClient && a.browserClient !== kroAppClient && inGroup(a, group.source))?.browserClient
  }

  function kroCallback (region, query) {
    for (const flow of sessions.values()) {
      if (flow.id === 'krowork' && !flow.loopback && flow.region === region && flow.accept?.(query)) return true
    }
    return false
  }

  async function status () {
    await ready
    return { locked, persistent: vault.persistent, groups: groups.map(g => {
      const rotating = rotation.includes(g.source)
      const chosen = !rotating && selected(g.source)[0]?.uid
      return { ...g, ...provider(g).availability(g.id, g.region, savedClient(g)), rotating,
        accounts: records.filter(a => inGroup(a, g.source)).map(({ uid, name, enabled, expires, refresh }) => {
          const info = cache(uid)
          const { rows, error, balance, balanceError, last, needsLogin, lastError, lastKind } = info
          return { uid, name, enabled, fixed: chosen === uid, models: rows.length, error, balance, balanceError, last, lastError, lastKind,
            depleted: recentBalance(info)?.remaining <= 0,
            expires, renewable: !!refresh, needsLogin: !!needsLogin }
        }) }
    }) }
  }

  // Only the Electron parent can start or submit an interactive KroWork login.
  async function desktopLogin (input) {
    await ready
    if (locked) throw problem(409, '账号存储不可用，请检查 Windows 用户权限。')
    if (!['begin', 'submit', 'cancel'].includes(input?.action)) throw problem(400, '无效的登录操作。')
    return authorize(input, groups.find(g => g.source === 'krowork-cn'), undefined, true)
  }

  async function authorize (input, group, port, desktop = false) {
    const { action, session, choice } = input
    const auth = provider(group)
    if (action === 'begin') {
      if (sessions.size >= 4) throw problem(409, '请先完成或取消已有登录。')
      const browser = group.id === 'krowork' && ['browser', 'app'].includes(input.method)
        ? { appLogin: input.method === 'app', port, client: input.clientId, savedClient: savedClient(group), register } : undefined
      const flow = desktop ? auth.beginDesktop() : await auth.begin(group.id, group.region, input.startUrl, browser)
      if (sessions.size >= 4) {
        await flow.cancel?.()
        throw problem(409, '请先完成或取消已有登录。')
      }
      const key = randomUUID()
      sessions.set(key, flow)
      flow.timer = setTimeout(() => {
        if (sessions.delete(key)) flow.cancel?.().catch(() => {})
      }, Math.max(0, flow.expires - Date.now())).unref()
      return { session: key, ...flow.prompt }
    }
    const flow = sessions.get(session)
    if (!flow || !!flow.desktop !== desktop || flow.id !== group.id || flow.region !== group.region) throw problem(410, '授权已结束，请重新登录。')
    if (action === 'cancel') {
      clearTimeout(flow.timer)
      sessions.delete(session)
      await flow.cancel?.()
      return { cancelled: true }
    }
    if (flow.busy) throw problem(409, '正在检查登录结果。')
    flow.busy = true
    let saved = false
    try {
      const result = desktop ? await flow.submit(input.data) : await auth.poll(flow, choice)
      if (!result.grant) return result
      const grant = result.grant
      if (group.source === 'krowork-global') grant.regionalLogin = true
      const uid = group.source + '-' + createHash('sha256').update(grant.subject).digest('hex').slice(0, 12)
      const rows = await adapterFor(grant.config).discover()
      clearTimeout(flow.timer)
      if (!sessions.delete(session) || Date.now() >= flow.expires) throw problem(410, '授权已结束，请重新登录。')
      let replaced
      await write(state => {
        const existing = state.records.find(r => r.uid === uid)
        replaced = existing?.config
        if (existing) Object.assign(existing, grant, { name: existing.name, enabled: true })
        else state.records.push({ ...grant, uid, enabled: true })
        const enabled = state.records.filter(a => inGroup(a, group.source) && a.enabled)
        if (!enabled.some(a => a.fixed)) enabled[0].fixed = true
      })
      saved = true
      if (replaced?.mode === 'cli') await bohr.remove(replaced)
      runtime.set(uid, { rows, checked: Date.now() })
      await refresh(uid, false, true)
      return status()
    } catch (error) {
      clearTimeout(flow.timer)
      sessions.delete(session)
      if (!saved) await flow.cancel?.()
      throw error
    } finally { flow.busy = false }
  }

  async function manage (input, port = 8780) {
    await ready
    if (locked) throw problem(409, '账号存储不可用，请检查 Windows 用户权限。')
    const group = groups.find(g => g.source === input?.source)
    if (!group) throw problem(400, '未知账号来源。')
    const { action, uid, source } = input
    if (['begin', 'poll', 'cancel'].includes(action)) return authorize(input, group, port)
    if (action === 'checkin') {
      if (source !== 'krowork-cn' || !uid || !inGroup(current(uid), source)) throw problem(400, '请选择 KroWork 国内版账号。')
      return checkin(uid, async () => {
        await client(uid) // Renew the selected account only, without using the rotation policy.
        const result = await kroDaily(current(uid).config, request)
        if (result.state === 'done') {
          const info = cache(uid)
          await info.checkingBalance?.catch(() => {})
          await refresh(uid, false, true)
        }
        return { uid, ...result }
      })
    }
    if (action === 'refresh') {
      const targets = records.filter(a => inGroup(a, source) && a.enabled && (!uid || a.uid === uid))
      if (!targets.length) throw problem(404, '没有可刷新账号。')
      await Promise.all(targets.map(a => refresh(a.uid, true, true)))
    } else {
      let removed
      await write(state => {
        const groupRows = state.records.filter(a => inGroup(a, source))
        const entry = groupRows.find(a => a.uid === uid)
        if (action === 'rotate' && groupRows.some(a => a.enabled)) {
          state.rotation = [...new Set([...state.rotation, source])]
          return
        }
        if (!entry) throw problem(404, '找不到账号。')
        if (action === 'remove') {
          removed = entry.config
          state.records = state.records.filter(a => a.uid !== uid)
          if (groupRows.length === 1) state.rotation = state.rotation.filter(s => s !== source)
        } else if (action === 'select' && entry.enabled) {
          for (const a of groupRows) a.fixed = a.uid === uid
          state.rotation = state.rotation.filter(s => s !== source)
        } else if (action === 'rename' && typeof input.name === 'string' && input.name.trim() && input.name.length <= 50) {
          entry.name = input.name.trim()
        } else if (action === 'enabled' && typeof input.enabled === 'boolean') {
          entry.enabled = input.enabled
          if (!entry.enabled) entry.fixed = false
        } else throw problem(400, '请检查账号操作或名称。')
        const enabled = state.records.filter(a => inGroup(a, source) && a.enabled)
        if (enabled.length && !enabled.some(a => a.fixed)) enabled[0].fixed = true
      })
      if (action === 'remove') runtime.delete(uid)
      if (removed?.mode === 'cli') await bohr.remove(removed)
      if (action === 'enabled' && input.enabled) await refresh(uid, true, true)
    }
    return status()
  }

  async function ensure (models, force = false) {
    await ready
    const sources = models && new Set(models.map(sourceOf))
    await Promise.all(records.filter(a => a.enabled && (!sources || sources.has(a.config.id + '-' + a.config.region)))
      .map(a => refresh(a.uid, force, force)))
  }
  function matches (model) {
    const source = sourceOf(model)
    return selected(source).flatMap(a => {
      const row = cache(a.uid).rows.find(row => row.raw_id === model.slice(source.length + 1))
      return row ? [{ uid: a.uid, row }] : []
    })
  }
  function supports (model, protocol) {
    return matches(model).some(({ row }) => row.routes[protocol] || (protocol === 'messages' && row.routes.chat))
  }
  async function catalog (force = false) {
    await ensure(null, force)
    const models = new Map()
    for (const { source, name } of groups) {
      for (const account of selected(source)) {
        const balance = recentBalance(cache(account.uid))
        for (const { routes, ...row } of cache(account.uid).rows) {
          const id = source + '/' + row.raw_id
          // Only warn for the whole model if every eligible account reports zero.
          const depleted = balance?.remaining <= 0 && models.get(id)?.depleted !== false
          const native = [...new Set([...(models.get(id)?.native || []), ...Object.keys(routes)])]
          const protocols = [...new Set([...native, ...(native.includes('chat') ? ['messages'] : [])])]
          models.set(id, { ...row, id, native, protocols, depleted, responses: native.includes('responses'), region: source,
            vendor: row.vendor || name, created_at: new Date(0).toISOString() })
        }
      }
    }
    return [...models.values()]
  }
  async function resolve (model, onAccount = () => {}) {
    await ensure([model])
    const id = sourceOf(model)
    const rows = matches(model)
    if (!rows.length) {
      const failed = selected(id).map(a => cache(a.uid)).find(info => info.error)
      throw problem(failed?.errorStatus || 400, failed?.error || '此账号没有可用的目标模型。')
    }
    const native = [...new Set(rows.flatMap(({ row }) => Object.keys(row.routes)))]
    return { id, name: groups.find(g => g.source === id).name, native, raw: rows[0].row.raw_id,
      async send (protocol, body, signal, version) {
        const candidates = matches(model).filter(({ row }) => row.routes[protocol])
        if (!candidates.length) throw problem(400, '当前账号不支持该协议或模型。')
        const key = model + ':' + protocol
        const offset = (cursors.get(key) || 0) % candidates.length
        if (candidates.length > 1) cursors.set(key, offset + 1)
        for (let i = 0; i < candidates.length; i++) {
          const { uid, row } = candidates[(offset + i) % candidates.length]
          if (!selected(id).some(a => a.uid === uid)) throw problem(409, '账号策略已更改，请重试。')
          onAccount(uid)
          const info = cache(uid)
          try {
            const api = await client(uid)
            const account = current(uid)
            const forward = target => target.forward(row, protocol, body, signal, version)
            let response
            try { response = await forward(api) } catch (error) {
              if (signal.aborted || error.status !== 401 || !account.refresh) throw error
              response = await forward(await client(uid, account.config.key))
            }
            if (info.needsLogin) Object.assign(info, { needsLogin: false, error: null, errorStatus: null })
            info.last = response.status
            info.lastError = null
            info.lastKind = null
            return response
          } catch (error) {
            info.last = error.status || 502
            describeFailure(info, error)
            if (info.last === 401) {
              info.needsLogin = true
              info.errorStatus = 401
              info.error = '授权已失效，请重新登录。'
              if (id === 'bohrium-cn') info.rows = []
            }
            if (signal.aborted || i + 1 === candidates.length || ![500, 502, 503, 504].includes(error.status)) throw error
          }
        }
      } }
  }
  return { status, manage, catalog, ensure, supports, resolve, kroCallback, desktopLogin }
}
