import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { problem } from './adapters.mjs'

const bundled = fileURLToPath(new URL('../bohr.exe', import.meta.url))
const local = fileURLToPath(new URL('../node_modules/@dptech-corp/bohr-cli-windows-amd64/bin/bohr.exe', import.meta.url))
const executable = existsSync(bundled) ? bundled : local
const invalid = () => problem(502, '玻尔 CLI 返回格式异常，请检查版本或重新授权。')
const relogin = () => problem(401, '玻尔授权失效，请重新登录。')
const profileId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Use bohr schemas errors. CLI messages and hints can include private arguments.
export function bohrProblem (error) {
  const code = String(error?.code || '')
  const http = Number(error?.http)
  if (code === 'NETWORK_ERROR') return problem(503, '无法连接玻尔，请检查网络或代理设置。', 'network')
  if (code === 'UPSTREAM_TIMEOUT' || http === 504) return problem(504, '玻尔响应超时，请稍后重试。', 'timeout')
  if (code === 'AUTH_CANCELLED') return problem(400, '已取消玻尔授权。')
  if (/^AUTH_/.test(code) || code === 'UPSTREAM_INVALID_GRANT' || http === 401) return relogin()
  if (code === 'PERMISSION_DENIED' || http === 403) return problem(403, '玻尔拒绝访问，请检查账号权限。')
  if (code === 'BILLING_INSUFFICIENT') return problem(402, '玻尔光子余额不足，请刷新光子。')
  if (http === 402) return problem(402, '玻尔光子不足或计费权限受限，请核对余额和套餐。')
  if (code === 'QUOTA_EXCEEDED') return problem(429, '玻尔用量已达上限，请检查额度和重置时间。')
  if (code === 'RATE_LIMITED' || http === 429) return problem(429, '玻尔请求过于频繁，请稍后再试。')
  if (http === 400 || /VALIDATION/.test(code)) return problem(400, '请检查玻尔模型和请求参数。')
  if (code === 'UPSTREAM_INVALID_RESPONSE') return invalid()
  if (code === 'UPSTREAM_UNAVAILABLE') return problem(503, '玻尔服务暂不可用，请稍后重试。')
  return problem(502, '玻尔请求失败，上游未说明具体原因。', 'unclassified')
}

// Do not inherit credentials, issuer overrides, or the user's active CLI profile.
function execute (home, args, { signal, timeout = 20000 } = {}) {
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home }
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return new Promise((resolve, reject) => {
    const child = execFile(executable, [...args, '--no-interactive', '--output', 'json'], {
      env, cwd: home, windowsHide: true, timeout, signal, maxBuffer: 8 * 1024 * 1024
    }, (err, stdout) => {
      if (signal?.aborted || err?.killed) return reject(problem(504, '玻尔操作超时或已取消。'))
      if (err?.code === 'ENOENT') return reject(problem(503, '未找到玻尔 CLI 或本机账号目录。'))
      let result
      try { result = JSON.parse(stdout) } catch { return reject(invalid()) }
      if (err || result?.ok === false) return reject(bohrProblem(result?.error))
      resolve(result?.ok === true ? result.data : result)
    })
    child.stdin?.end()
  })
}

function rowsFrom (data) {
  const rows = new Map()
  const list = Array.isArray(data) ? data : data?.models ?? data?.items ?? data?.list ?? data?.data
  for (const item of Array.isArray(list) ? list : []) {
    const id = typeof item === 'string' ? item : item?.model_id ?? item?.model ?? item?.id ?? item?.name
    if (typeof id !== 'string' || !/^[a-z0-9._:/+@-]{1,138}$/i.test(id) || item.enabled === false) continue
    if (/embed|rerank|image[-_]?gen|tts|whisper|video|dall-e/i.test(id)) continue
    if (item.type && /image|video|audio|embedding/i.test(item.type)) continue
    if (item.protocols?.length && ![item.protocols].flat().some(p => /chat|^openai$/i.test(p))) continue
    rows.set(id, { raw_id: id, display_name: id, tool_call: false, images: false, routes: { chat: true } })
  }
  // The CLI's documented chat default also works without a Coding Plan catalog.
  if (!rows.size) rows.set('gpt-5-nano', { raw_id: 'gpt-5-nano', display_name: 'gpt-5-nano', tool_call: false, images: false, routes: { chat: true } })
  return [...rows.values()]
}

function textRequest (id, body) {
  if (body.tools?.length || body.functions?.length || body.n > 1 || (body.response_format?.type && body.response_format.type !== 'text')) {
    throw problem(400, '玻尔 CLI 仅支持单条文本回复，暂不支持工具或结构化输出。')
  }
  if (!Array.isArray(body.messages) || !body.messages.length) throw problem(400, '请提供对话消息。')
  const messages = body.messages.map(message => {
    const role = message?.role
    let content = message?.content
    if (Array.isArray(content) && content.every(p => p?.type === 'text' && typeof p.text === 'string')) {
      content = content.map(p => p.text).join('\n')
    }
    if (!['system', 'user', 'assistant'].includes(role) || typeof content !== 'string' || message.tool_calls?.length) {
      throw problem(400, '玻尔 CLI 仅接收纯文本消息。')
    }
    return { role, content }
  })
  const payload = { model: id, messages, stream: false }
  for (const key of ['max_tokens', 'temperature', 'top_p', 'presence_penalty', 'frequency_penalty', 'stop']) {
    if (body[key] != null) payload[key] = body[key]
  }
  return payload
}

function completion (model, data, request) {
  const answer = data?.choices ? data : data?.data ?? data
  const first = answer?.choices?.[0]
  const content = first?.message?.content ?? answer?.content ?? answer?.reply ?? (typeof answer === 'string' ? answer : null)
  if (typeof content !== 'string' || !content.trim()) throw problem(502, '玻尔未返回有效文本，请确认此模型支持文本对话。')
  const message = { role: 'assistant', content }
  const common = { id: 'chatcmpl-' + randomUUID(), model, created: Math.floor(Date.now() / 1000) }
  const finish = first?.finish_reason === 'length' ? 'length' : 'stop'
  const usage = {}
  for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (Number.isSafeInteger(answer.usage?.[k])) usage[k] = answer.usage[k]
  }
  if (!request.stream) return Response.json({ ...common, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage })
  // bohr completes before returning. Frame the completed text once, without simulating token timing.
  const chunk = (choices, extra = {}) => 'data: ' + JSON.stringify({ ...common, object: 'chat.completion.chunk', choices, ...extra }) + '\n\n'
  return new Response(chunk([{ index: 0, delta: message, finish_reason: null }]) +
    chunk([{ index: 0, delta: {}, finish_reason: finish }]) +
    (request.stream_options?.include_usage ? chunk([], { usage }) : '') + 'data: [DONE]\n\n',
  { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
}

export function createBohr (dir, run = execute) {
  const root = path.resolve(dir, 'bohr-profiles')
  function homeOf (config) {
    if (config?.id !== 'bohrium' || config.mode !== 'cli' || config.region !== 'cn' ||
        typeof config.profile !== 'string' || !profileId.test(config.profile)) throw invalid()
    return path.join(root, config.profile)
  }
  async function remove (config) {
    const home = homeOf(config)
    if (path.dirname(home) !== root) throw invalid()
    await fs.rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
  const availability = () => run === execute && !existsSync(executable)
    ? { reason: '未安装 Windows x64 版玻尔 CLI' }
    : { method: '官方 CLI 设备授权 · 文本对话 · 仅使用光子' }

  async function begin () {
    const config = { id: 'bohrium', region: 'cn', mode: 'cli', profile: randomUUID() }
    const home = homeOf(config)
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    await fs.mkdir(home, { mode: 0o700 })
    try {
      const data = await run(home, ['auth', 'login', '--device', '--no-wait', '--json'])
      const url = URL.parse(data?.verification_url_complete || data?.verification_url)
      if (!url || url.origin !== 'https://vouch.dp.tech' || url.username || url.password ||
          typeof data.user_code !== 'string' || !/^[a-z0-9-]{3,40}$/i.test(data.user_code) || !(data.expires_in > 0)) throw invalid()
      const expires = Date.now() + Math.min(900, data.expires_in) * 1000
      const controller = new AbortController()
      const flow = { id: config.id, region: config.region, config, expires, controller,
        prompt: { url: url.href, code: data.user_code, expires, interval: 1500 } }
      flow.cancel = async () => {
        controller.abort()
        await flow.task
        await remove(config)
      }
      return flow
    } catch (error) { await remove(config); throw error }
  }

  async function finish (flow) {
    const { config, controller, expires } = flow
    const home = homeOf(config)
    await run(home, ['auth', 'login', '--resume'], { signal: controller.signal, timeout: Math.max(1, expires - Date.now()) })
    const info = await run(home, ['auth', 'whoami'], { signal: controller.signal })
    const user = info?.user ?? info?.user_info ?? info
    const subject = user?.user_id ?? user?.userId ?? user?.id ?? info?.user_id ?? user?.email
    if (!['string', 'number'].includes(typeof subject) || !String(subject).trim()) throw invalid()
    const name = String(user.name || user.username || user.user_name || user.nickname || ('玻尔账号 · ' + String(subject).slice(-4))).slice(0, 50)
    return { config, name, subject: String(subject) }
  }
  async function poll (flow) {
    if (!flow.task) {
      flow.task = finish(flow).then(grant => { flow.grant = grant }, error => { flow.error = error })
    }
    if (flow.error) throw flow.error
    return flow.grant ? { grant: flow.grant } : { pending: true, interval: 1500 }
  }

  function client (config) {
    const home = homeOf(config)
    return {
      async discover () {
        const status = await run(home, ['auth', 'status', '--verify'])
        if (!status?.logged_in) throw relogin()
        const data = await run(home, ['models', 'list']).catch(error => {
          if (error.status !== 403) throw error
        })
        return rowsFrom(data)
      },
      async balance () {
        const data = await run(home, ['billing', 'photon', '--page-size', '1'])
        const remaining = data?.photon_balance ?? data?.photonBalance ?? data?.balance?.photon ?? data?.photon?.balance ?? data?.photon ?? data?.balance ?? data?.remaining
        if (!['number', 'string'].includes(typeof remaining) || !String(remaining).trim() || !Number.isFinite(Number(remaining))) {
          throw problem(502, '玻尔未提供可识别的光子余额。')
        }
        return { remaining: Number(remaining), total: null, unit: '光子', updatedAt: Date.now() }
      },
      async forward (row, protocol, body, signal) {
        if (protocol !== 'chat') throw problem(400, '玻尔 CLI 仅接受 Chat 请求。')
        const payload = textRequest(row.raw_id, body)
        const file = path.join(home, 'request-' + randomUUID() + '.json')
        // Same operation as bohr chat --dry-run. Keep prompts out of command-line arguments.
        try {
          await fs.writeFile(file, JSON.stringify(payload), { flag: 'wx', mode: 0o600 })
          const data = await run(home, ['api', 'POST', '/openapi/v4/chat/complete', '--data-file', file,
            '--payment-source', 'photon', '--yes'], { signal, timeout: 180000 })
          return completion(row.raw_id, data, body)
        } finally { await fs.rm(file, { force: true }) }
      }
    }
  }
  return { availability, begin, poll, client, remove, validate: homeOf }
}
