import { createHash, createHmac } from 'node:crypto'

const bohrium = 'https://open.bohrium.com/openapi/model-gateway/v1'
const astron = 'https://astronstudio-api-volces-prod.xf-yun.com'
const raccoon = 'https://xiaohuanxiong.com/api/web'
const huawei = 'https://snap-access.cn-north-4.myhuaweicloud.com'
const chat = '/chat/completions'
const protocols = { chat, responses: '/responses', messages: '/messages' }
const miniModels = ['MiniMax-M2.7', 'MiniMax-M2.7-highspeed', 'MiniMax-M3', 'MiniMax-M3.1-Flash']

export function problem (status, message, kind) {
  return Object.assign(new Error(message), { status, kind })
}

function number (n) {
  return (typeof n === 'number' || (typeof n === 'string' && n.trim())) && Number.isFinite(+n) ? +n : null
}

// Fixed HTTPS endpoints only. Never accept an absolute URL from a model catalog.
function model (id, data, routes) {
  const limits = data.gateway?.limits || data.params || data
  return {
    raw_id: id, display_name: data.display_name || data.model_name || data.name || id,
    vendor: data.owned_by || '', routes,
    max_input: number(limits.context_window_tokens ?? data.context_window ?? data.context_length ?? data.window?.context_length) || 0,
    max_output: number(limits.max_output_tokens ?? data.max_tokens) || 0,
    credit_multiplier: number(data.billing_effective_multiplier ?? data.billing_multiplier ?? data.credit_multiplier),
    tool_call: data.gateway?.capabilities?.tool_call ?? data.capabilities?.tools ?? null,
    reasoning: data.gateway?.capabilities?.reasoning === true || data.capabilities?.reasoning === true || null,
    images: data.gateway?.modalities?.input?.includes?.('image') ?? null
  }
}

function standardModels (payload, base, fallback = Object.keys(protocols)) {
  if (!Array.isArray(payload?.data)) return []
  return payload.data.filter(row => row && row.enabled !== false && !/embedding|rerank|image-generation|tts|whisper/i.test(row.id)).map(row => {
    const native = Array.isArray(row.protocols) ? row.protocols.map(p => String(p).toLowerCase()) : []
    const routes = {}
    for (const [key, suffix] of Object.entries(protocols)) {
      const match = { chat: /chat|^openai$/, messages: /messages|anthropic/, responses: /responses/ }[key]
      if (native.length ? native.some(p => match.test(p)) : fallback.includes(key)) routes[key] = base + suffix
    }
    return model(row.id, row, routes)
  })
}

function kroModels (data, region, base) {
  const table = data.models || {}
  const slots = data.slots?.[region] || {}
  const names = new Map(Object.values(slots).map(s => [s.model_id, s.display_name]))
  const rows = []
  for (const [id, spec] of Object.entries(table)) {
    if (!spec || spec.enabled === false || (names.size && !names.has(id))) continue
    let routes
    if (spec.provider_type === 'openai') routes = { responses: base + '/openai/v1/responses' }
    else if (spec.provider_type === 'anthropic') routes = { messages: base + '/anthropic/v1/messages' }
    else if (['dashscope', 'openai-chat'].includes(spec.provider_type)) {
      const prefix = (spec.proxy_path || '/openai/v1').replace(/\/+$/, '')
      if (!/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(prefix)) continue
      routes = { chat: base + prefix + chat }
    } else continue
    rows.push(model(id, { ...spec, display_name: names.get(id) || spec.display_name }, routes))
  }
  return rows
}

// Huawei Cloud APIG SDK-HMAC-SHA256, for these fixed paths without query parameters.
export function signCodeArts (url, body, config, date = new Date()) {
  const target = new URL(url)
  const stamp = date.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const headers = { host: target.host, 'content-type': 'application/json', 'x-sdk-date': stamp, 'x-language': 'zh-cn' }
  if (config.securityToken) headers['x-security-token'] = config.securityToken
  if (target.pathname === '/v1/model/builtin') headers['agent-type'] = 'PromptCenter'
  const keys = Object.keys(headers).sort()
  const signed = keys.join(';')
  const digest = value => createHash('sha256').update(value).digest('hex')
  const canonical = [body ? 'POST' : 'GET', target.pathname + '/', '',
    keys.map(key => key + ':' + headers[key] + '\n').join(''), signed, digest(body || '')].join('\n')
  const algorithm = 'SDK-HMAC-SHA256'
  const signature = createHmac('sha256', config.secret).update([algorithm, stamp, digest(canonical)].join('\n')).digest('hex')
  return { ...headers, Authorization: algorithm + ' Access=' + config.key + ', SignedHeaders=' + signed + ', Signature=' + signature }
}

export const platforms = {
  bohrium: {
    name: '玻尔 Bohrium', auth: '模型网关 API Key', protocols: ['chat', 'messages', 'responses'],
    fields: [{ id: 'quotaToken', label: '额度访问令牌（可选）' }],
    async models (get) { return standardModels(await get(bohrium + '/models'), bohrium) },
    async quota (get, config) {
      const data = await get('https://platform-gateway.dp.tech/platform-gateway/v1/benefits/quota/info', config.quotaToken)
      return [data.data?.quotaAvailable, data.data?.quotaTotal, '额度']
    }
  },
  krowork: {
    name: 'KroWork', auth: '授权 ID Token', international: true, protocols: ['chat', 'messages', 'responses'],
    fields: [{ id: 'userId', label: '用户 ID' }, { id: 'deviceId', label: '授权设备 ID' }],
    async models (get, config) {
      const base = config.region === 'global' ? 'https://llm.kro.work' : 'https://llm.krowork.com'
      const data = await get(base + '/config/model-map')
      return kroModels(data.data || data, config.region, base)
    },
    async quota (get, config) {
      const base = config.region === 'global' ? 'https://api.kro.work' : 'https://api.krowork.com'
      const result = await get(base + '/krow/commerce/credit/balance')
      const data = result.data || result
      return [data.totalCredits, null, '积分']
    }
  },
  astudio: {
    name: '讯飞星辰 AStudio', auth: '模型网关访问令牌', protocols: ['responses'],
    async models (get) {
      const payload = await get(astron + '/api/v1/model-manager/models')
      return (payload.data?.models || []).filter(m => m.enabled !== false && !m.hidden)
        .map(m => model(m.slug, m, { responses: astron + '/model-gateway/v1/responses' }))
    }
  },
  minimax: {
    name: 'MiniMax Code', auth: 'MiniMax Code 授权令牌', international: true, protocols: ['messages'],
    async models (get, config) {
      const host = config.region === 'global' ? 'https://agent.minimax.io' : 'https://agent.minimax.cn'
      const profile = await get(host + '/matrix/api/v1/user/profile')
      if (!Object.keys(profile).length || Number(profile.base_resp?.status_code || 0) !== 0 || (profile.code != null && ![0, 200].includes(Number(profile.code)))) throw problem(401, '无法验证 MiniMax Code 授权。')
      return miniModels.map(id => model(id, {}, { messages: host + '/mavis/api/v1/llm/v1/messages' }))
    },
    async quota (get, config) {
      const host = config.region === 'global' ? 'https://agent.minimax.io' : 'https://agent.minimax.cn'
      const response = await get(host + '/minimax-cloud/api/v1/credit/details')
      const rows = (response.data || response).details
      if (!Array.isArray(rows) || !rows.length) return []
      const sum = key => rows.every(r => number(r[key]) != null) ? rows.reduce((total, r) => total + Number(r[key]), 0) : null
      return [sum('remaining_amount'), sum('granted_amount'), '额度']
    }
  },
  raccoon: {
    name: '小浣熊 Raccoon', auth: '授权访问令牌', protocols: ['chat'],
    async models (get) {
      const base = raccoon + '/llm/v2'
      const payload = await get(base + '/model_catalog')
      const categories = (payload.data || payload).categories || []
      return categories.filter(c => !c.type || c.type === 'chat').flatMap(c => (c.models || [])
        .filter(m => m.visible !== false && m.enabled !== false)
        .map(m => model(m.name || m.model_name, m, { chat: base + chat })))
    },
    async quota (get) {
      const data = await get(raccoon + '/points/v1/balance')
      return [(data.data || data).available_points, null, '积分']
    }
  },
  codearts: {
    name: '华为 CodeArts', auth: 'Access Key（AK）', protocols: ['chat'],
    fields: [{ id: 'secret', label: 'Secret Key（SK）' }, { id: 'securityToken', label: '临时安全令牌（临时 AK 必填）' }],
    async models (get) {
      const payload = await get(huawei + '/v1/model/builtin')
      return (payload.builtinModels || payload.result?.models || []).map(m =>
        model(m.model_id || m.model_name, m, { chat: huawei + '/api/v2/chat/completions' }))
    },
    async quota (get) {
      const data = await get(huawei + '/snap-manager/v1/statistics/plugin')
      const metric = data.metrics?.find(m => m.name === 'usageTotalPackageCredit')
      return [metric?.package_credit_remain, metric?.package_credit_amount, '额度']
    }
  }
}

const hub = 'http://127.0.0.1:8790/v1'

export function validateConfig (input) {
  if (typeof input?.id !== 'string' || !Object.hasOwn(platforms, input.id)) throw problem(400, '未知平台。')
  const { id } = input
  const config = { id, mode: input.mode || 'direct', region: input.region || 'cn' }
  if (!['direct', 'hub'].includes(config.mode) || !['cn', 'global'].includes(config.region)) throw problem(400, '无效的接入方式或地区。')
  const fields = config.mode === 'hub' ? [] : platforms[id].fields || []
  for (const field of ['key', ...fields.map(f => f.id)]) {
    const value = String(input[field] || '').trim()
    if (!value && ['securityToken', 'quotaToken'].includes(field)) continue
    if (!/^[!-~]{1,8192}$/.test(value)) throw problem(400, '请检查所需的凭据和授权信息。')
    config[field] = value
  }
  return config
}

export function hasQuota (config) {
  return config.mode === 'hub' || Boolean(platforms[config.id].quota && (config.id !== 'bohrium' || config.quotaToken))
}

export function adapter (config, request) {
  const platform = platforms[config.id]
  const viaHub = config.mode === 'hub'
  async function send (url, key, payload, signal, version) {
    const body = payload && JSON.stringify(payload)
    const headers = !viaHub && config.id === 'codearts'
      ? signCodeArts(url, body, config)
      : { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
    headers.Accept = payload?.stream ? 'text/event-stream' : 'application/json'
    if (config.id === 'bohrium' && url.endsWith('/quota/info')) headers['X-Bohrium-Platform'] = 'web'
    if (url.endsWith('/messages')) headers['anthropic-version'] = version || '2023-06-01'
    if (!viaHub && config.id === 'krowork') {
      Object.assign(headers, { 'x-user-id': config.userId, 'x-device-id': config.deviceId, 'x-app': 'PrivateServe', 'x-source': 'PrivateServe' })
      if (payload) headers['x-model'] = payload.model
    }
    let response
    try {
      response = await request(url, { method: body ? 'POST' : 'GET', headers, body, signal, redirect: 'error' })
    } catch {
      if (signal?.aborted) throw problem(504, '上游请求超时或已取消。', 'timeout')
      throw problem(502, viaHub ? '无法连接本机 MiraiHub，请检查 8790 端口。' :
        platform.name + ' 网络连接失败，请检查网络或代理设置。', 'network')
    }
    if (!response.ok || /text\/html/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel().catch(() => {})
      const status = response.ok ? 502 : response.status
      const hint = {
        401: viaHub ? '本机 MiraiHub 授权失效，请检查凭据。' : '授权无效或已过期，请重新登录或更新凭据。',
        402: '积分不足或计费权限受限，请核对余额和套餐。',
        403: '访问被拒绝，请检查账号权限和地区限制。',
        408: '请求超时，请稍后重试。',
        429: '请求频率或用量受限，请稍后重试。',
        504: '上游响应超时，请稍后重试。'
      }[status] || (status >= 500 ? '上游服务异常，请稍后重试。' : '请求未被接受，请检查模型和参数。')
      const name = config.id === 'krowork' ? 'KroWork ' + (config.region === 'global' ? '国际版' : '国内版') : platform.name
      throw problem(status, name + ' 返回 HTTP ' + status + '。' + hint)
    }
    return response
  }

  async function get (url, key = config.key) {
    const response = await send(url, key, null, AbortSignal.timeout(15000))
    const payload = await response.json().catch(() => null)
    if (!payload || typeof payload !== 'object' || payload.error || payload.success === false) throw problem(502, '上游返回格式异常或授权不可用。')
    return payload
  }

  return {
    async discover () {
      const rows = viaHub ? standardModels(await get(hub + '/models'), hub, platform.protocols) : await platform.models(get, config)
      const unique = new Map()
      for (const row of rows) {
        const raw = row.raw_id
        if (typeof raw !== 'string' || !/^[a-zA-Z0-9._:/+@-]{1,138}$/.test(raw) || !Object.keys(row.routes).length) continue
        unique.set(raw, row)
      }
      if (!unique.size || unique.size > 1000) throw problem(502, '未获取到可用模型，请确认授权及平台目录。')
      return [...unique.values()]
    },
    async balance () {
      if (!hasQuota(config)) throw problem(400, '此授权不支持查询额度。')
      let fields
      if (viaHub) {
        const response = await get(hub + '/balance')
        const data = response.data || response
        if (data.reachable === false) throw problem(502, 'MiraiHub 未连接该平台。')
        fields = [data.available ?? data.balance ?? data.remaining, data.total]
      } else fields = await platform.quota(get, config)
      const remaining = number(fields[0])
      if (remaining == null) throw problem(502, '上游未提供余额。')
      return { remaining, total: number(fields[1]), unit: fields[2] || '额度', updatedAt: Date.now() }
    },
    forward (row, protocol, body, signal, version) {
      if (!row.routes[protocol]) throw problem(400, '此模型不支持所选协议。')
      return send(row.routes[protocol], config.key, { ...body, model: row.raw_id }, signal, version)
    }
  }
}
