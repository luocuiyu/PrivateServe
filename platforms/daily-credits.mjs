import { problem } from './adapters.mjs'

// Only explicit account actions may call these endpoints. Never follow redirects
// with credentials or retry a claim whose response was lost.
export function dailyActions () {
  const pending = new Map()
  return (id, task) => {
    if (!pending.has(id)) {
      pending.set(id, Promise.resolve().then(task).finally(() => pending.delete(id)))
    }
    return pending.get(id)
  }
}

const done = { state: 'done', message: '今日已领取' }
const inactive = { state: 'inactive', message: '当前没有可领取的每日积分' }
const uncertain = () => problem(502, '领取结果待确认，请稍后核对签到状态。')
function claimed (amount, delayed = false) {
  const valid = (typeof amount === 'number' || typeof amount === 'string' && amount.trim()) &&
    Number.isFinite(+amount) && +amount >= 0
  return { state: 'done', message: (valid ? '已领取 ' + Number(amount) + ' 积分' : '领取成功') +
    (delayed ? '，到账可能延迟' : '') }
}

async function call (request, url, options, submitting) {
  let response
  try {
    response = await request(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'error' })
  } catch {
    throw submitting ? uncertain() : problem(502, '签到状态查询失败，请检查网络后重试。')
  }
  const body = await response.json().catch(() => null)
  if (response.status === 429) throw problem(429, '签到请求过于频繁，请稍后再试。')
  return { status: response.status, ok: response.ok, body }
}

export async function workbuddyDaily (cred, agent, request = fetch) {
  if (cred.region !== 'cn' || !cred.accessToken) throw problem(400, '请选择已登录的 WorkBuddy 国内版账号。')
  const headers = { Authorization: 'Bearer ' + cred.accessToken, 'Content-Type': 'application/json',
    'X-Product': 'SaaS', 'X-User-Id': String(cred.uid || ''), 'User-Agent': agent }
  async function step (claim) {
    const url = 'https://www.workbuddy.cn/v2/billing/meter/' + (claim ? 'daily-checkin' : 'checkin-activity-status')
    const { status, ok, body } = await call(request, url, { method: 'POST', headers, body: '{}' }, claim)
    const code = body?.code
    if ([401, 403].includes(status) || [401, 403].includes(Number(code))) {
      throw problem(403, 'WorkBuddy 未允许本次签到，请在官方客户端的「Buddy 加油站」领取。若积分也无法刷新，请重新登录。')
    }
    if (ok || status === 400) {
      if (Number(code) === 1001) return done
      if (Number(code) === 1002) return { state: 'inactive', message: '此账号暂不符合签到条件' }
      if (Number(code) === 1003) return inactive
    }
    const data = body?.data
    if (!ok || ![0, '0'].includes(code) || !data || typeof data !== 'object' || Array.isArray(data)) {
      throw claim ? uncertain() : problem(502, '无法确认 WorkBuddy 签到状态，请在官方客户端查看活动。')
    }
    if (claim) {
      if (data.credit == null && data.credit_delayed !== true) throw uncertain()
      return claimed(data.credit, data.credit_delayed === true)
    }
    if (data.today_checked_in === true) return done
    if (data.active === false) return inactive
    if (data.active !== true || data.today_checked_in !== false) throw problem(502, '未取得明确的签到状态，未提交领取。')
    return step(true)
  }
  return step(false)
}

export async function kroDaily (config, request) {
  if (config.id !== 'krowork' || config.region !== 'cn' || config.mode !== 'direct' || !config.key) {
    throw problem(400, '请选择已登录的 KroWork 国内版账号。')
  }
  const headers = { Authorization: 'Bearer ' + config.key, Accept: 'application/json', 'X-User-Timezone': 'Asia/Shanghai' }
  async function step (claim) {
    const url = 'https://api.krowork.com/krow/commerce/checkin/' + (claim ? 'claim' : 'status')
    const { status, ok, body } = await call(request, url, { method: claim ? 'POST' : 'GET', headers }, claim)
    if ([401, 403].includes(status) || [401, 403].includes(Number(body?.status))) {
      throw problem(403, 'KroWork 拒绝签到，请检查登录状态和账号权限。')
    }
    if (ok && (Number(body?.status) === 40901 || /^(?:今日|今天)?已领取[。！!]?$/.test(body?.message))) return done
    const data = body?.data
    if (!ok || Number(body?.status) !== 200 || !data || typeof data !== 'object' || Array.isArray(data)) {
      throw claim ? uncertain() : problem(502, '无法确认 KroWork 签到状态，未提交领取。')
    }
    if (claim) {
      if (data.credits == null && data.claimedToday !== true) throw uncertain()
      return claimed(data.credits)
    }
    if (data.claimedToday === true) return done
    if (data.canClaim === false) return inactive
    if (data.canClaim !== true) throw problem(502, '未取得明确的签到状态，未提交领取。')
    return step(true)
  }
  return step(false)
}
