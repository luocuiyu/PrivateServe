import { failure, sessionOf } from './accounts.mjs'

const base = 'https://llm.rrzu.com/api/user/'
export const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)

export function createRewards (store, send) {
  const renewing = new Map()
  const claiming = new Map()
  const attempts = new Map()
  const problems = new Map()

  function active (id) {
    const account = store.account(id)
    if (!account.enabled) throw failure(400, '账号已停用。')
    if (!account.accessToken) throw failure(400, '查询积分和签到需要网页登录。')
    return account
  }

  async function api (account, path, claim = false) {
    const options = claim ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}
    const response = await send(base + path, account.accessToken, options)
    const result = await response.json().catch(() => null)
    if (result?.success === false && /^(401|403|token_expired|unauthorized)$/i.test(result.code || result.data?.error_code)) {
      throw failure(401, 'QuWork 登录已过期。')
    }
    if (!result?.data || result.success === false) throw failure(502, 'QuWork 账号服务暂不可用。')
    return result.data
  }

  function renew (id) {
    if (renewing.has(id)) return renewing.get(id)
    const account = active(id)
    const task = (async () => {
      try {
        const data = await api(account, 'refresh')
        if (!data.token) throw Error()
        const updated = sessionOf({ llmToken: account.llmToken, accessToken: data.token, expiresAt: data.expire })
        await store.modify(state => {
          const target = store.account(id, state)
          if (target.enabled && target.accessToken === account.accessToken) Object.assign(target, updated)
        })
        problems.delete(id)
      } catch (error) {
        if (error.status === 405) {
          problems.set(id, error.message)
          throw error
        }
        problems.set(id, '积分登录续期失败，请重新网页登录。')
        throw failure(401, problems.get(id))
      }
    })().finally(() => renewing.delete(id))
    renewing.set(id, task)
    return task
  }

  async function read (id, path) {
    const account = active(id)
    let data
    try { data = await api(account, path) }
    catch (error) {
      if (![401, 403].includes(error.status)) throw error
      if (active(id).accessToken === account.accessToken) await renew(id)
      data = await api(active(id), path)
    }
    active(id)
    problems.delete(id)
    return data
  }

  const balances = new Map()

  function expiry (value) {
    if (!value) return null
    const numeric = Number(value)
    const time = Number.isFinite(numeric) ? (numeric < 1e12 ? numeric * 1000 : numeric) : Date.parse(value)
    return Number.isFinite(time) && time > Date.now() ? time : null
  }

  async function fetchCredits (id) {
    await store.ready
    const data = await read(id || store.state().selectedId, 'self')
    const points = data.points_entitlement
    if (!points) throw failure(502, '暂未获取到积分。')
    const value = n => n != null && String(n).trim() && Number.isFinite(Number(n)) ? Number(n) : null
    const expiring = [
      { type: 'limited', amount: value(points.limited_points), at: expiry(points.limited_points_expires_at) },
      { type: 'subscription', amount: value(points.active_subscription?.remaining_points), at: expiry(points.active_subscription?.expires_at) }
    ].filter(entry => entry.amount > 0 && entry.at).sort((a, b) => a.at - b.at)
    return {
      expiresAt: expiring[0]?.at ?? null, ...(expiring.length ? { expiring } : {}),
      total: value(points.total_points), permanent: value(points.permanent_points),
      limited: value(points.limited_points), subscription: value(points.active_subscription?.remaining_points)
    }
  }

  async function credits (id, cached = false) {
    await store.ready
    id ||= store.state().selectedId
    active(id)
    let entry = balances.get(id)
    if (!entry) {
      entry = {}
      balances.set(id, entry)
    }
    if (entry.pending) return entry.pending
    if (cached && Date.now() - entry.at < 60000) return entry.value
    entry.pending = fetchCredits(id).then(value => {
      entry.value = value
      return value
    }).catch(error => {
      entry.value = null
      throw error
    }).finally(() => { entry.at = Date.now(); entry.pending = null })
    return entry.pending
  }

  async function prioritize (accounts, strategy, signal) {
    if (!['balance', 'expiry'].includes(strategy) || accounts.length < 2) return accounts
    const snapshots = new Map()
    const lookup = Promise.all(accounts.filter(a => a.accessToken).map(async account => {
      try { snapshots.set(account.id, await credits(account.id, true)) } catch { /* unknown balance */ }
    }))
    // Do not let a slow account service block inference. The fetch can still warm the cache.
    let timer
    try {
      await Promise.race([lookup, new Promise(resolve => { timer = setTimeout(resolve, 1800) })])
    } finally { clearTimeout(timer) }
    signal?.throwIfAborted()
    const now = Date.now()
    function rank (account) {
      const snapshot = snapshots.get(account.id)
      if (snapshot?.total === 0) return Infinity
      if (strategy === 'balance') return snapshot?.total > 0 ? -snapshot.total : 0
      return snapshot?.expiresAt > now ? snapshot.expiresAt : Number.MAX_SAFE_INTEGER
    }
    // Stable sort keeps the rotating order for tied or unknown balances.
    return accounts.slice().sort((a, b) => rank(a) - rank(b))
  }

  async function record (id, day, state, message, guard = false) {
    const reward = { day, state, message }
    await store.modify(draft => {
      const account = store.account(id, draft)
      if (guard && (!account.enabled || today() !== day)) throw failure(409, '签到条件已变化，请刷新。')
      account.reward = reward
    })
    return reward
  }

  async function claim (id, automatic) {
    const day = today()
    const previous = active(id).reward
    if (previous?.day === day && previous.state === 'done') return previous
    let status
    try {
      status = await read(id, 'daily-reward/status')
    } catch (error) {
      if (!error.status) throw error
      throw failure(error.status, '未能核对签到状态，本次未提交领取。' + error.message)
    }
    if (status.claimed === true) return record(id, day, 'done', '今日已签到')
    if (previous?.day === day && previous.state === 'unknown') return previous
    if (status.wechat_required) return record(id, day, 'blocked', '请先在 QuWork 绑定微信')
    if (status.can_claim !== true) return record(id, day, 'blocked', '当前不可领取')
    if (automatic && !store.state().autoCheckin) return
    // Persist the uncertainty before POST. A timeout or restart must never
    // cause a second claim for this account on the same Shanghai date.
    const pending = await record(id, day, 'unknown', '领取结果待确认，请到 QuWork 核对', true)
    if (today() !== day || (automatic && !store.state().autoCheckin)) return pending
    let result
    try {
      result = await api(active(id), 'daily-reward/claim', true)
    } catch (error) {
      if (error.status === 405) return record(id, day, 'unknown', '领取结果待确认，今天仅核对状态。' + error.message)
      return pending
    }
    if (result.granted !== true && result.claimed !== true) return pending
    const points = Number(result.points)
    const message = result.granted && points > 0 && Number.isFinite(points) ? '签到成功，+' + points + ' 积分' : '今日已签到'
    balances.delete(id)
    return record(id, day, 'done', message)
  }

  function checkin (id, automatic = false) {
    if (!claiming.has(id)) {
      const task = claim(id, automatic).finally(() => claiming.delete(id))
      claiming.set(id, task)
    }
    return claiming.get(id)
  }

  async function checkAll (automatic = false) {
    await store.ready
    const results = []
    for (const { id } of store.state().accounts) {
      if (automatic && !store.state().autoCheckin) break
      const account = store.state().accounts.find(item => item.id === id)
      if (!account?.enabled || !account.accessToken) continue
      if (automatic && (account.reward?.day === today() || attempts.get(id) === today())) continue
      if (automatic) attempts.set(id, today())
      try { results.push({ id, ...await checkin(id, automatic) }) }
      catch (error) {
        const message = error.status ? error.message : '签到失败，请稍后手动重试。'
        results.push({ id, state: 'failed', message })
        problems.set(id, message)
      }
    }
    return results
  }

  let running = false
  async function maintain () {
    if (running) return
    running = true
    try {
      await store.ready
      for (const account of store.state().accounts) {
        if (account.enabled && account.accessToken && account.expiresAt && account.expiresAt < Date.now() + 300000 && !problems.has(account.id)) {
          await renew(account.id).catch(() => {})
        }
      }
      if (store.state().autoCheckin) await checkAll(true)
    } finally { running = false }
  }
  return {
    credits, prioritize, checkin, checkAll, maintain, problem: id => problems.get(id),
    forget (id) { problems.delete(id); attempts.delete(id); balances.delete(id) }
  }
}
