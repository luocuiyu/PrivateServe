import { randomBytes } from 'node:crypto'

export function failure (status, message) {
  return Object.assign(new Error(message), { status })
}

function token (value) {
  if (typeof value !== 'string' || !/^[!-~]{1,8192}$/.test(value.trim())) {
    throw failure(400, '请提供有效的 QuWork 令牌。')
  }
  return value.trim()
}

export function sessionOf (input) {
  const session = { llmToken: token(input?.llmToken) }
  if (input.accessToken) {
    session.accessToken = token(input.accessToken)
    const expires = Number(input.expiresAt)
    session.expiresAt = Number.isFinite(expires) && expires > 0 ? (expires < 1e12 ? expires * 1000 : expires) : 0
    if (/^[a-z0-9_-]{1,128}$/i.test(String(input.userId ?? ''))) session.userId = String(input.userId)
  }
  return session
}

function initial () {
  return { version: 2, accounts: [], selectedId: '', rotate: false, strategy: 'round-robin', autoCheckin: false }
}

function label (name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw failure(400, '账号名需为 1–40 个字符。')
  return name.trim()
}

export function createAccounts (vault) {
  let data = initial()
  let loadError = null
  const ready = vault.load().then(saved => {
    if (!saved) return
    if (!saved.version && saved.llmToken) {
      // Keep the original encrypted file intact until the next successful update.
      data.accounts.push({ id: 'acc-legacy', name: '账号 1', enabled: true, ...sessionOf(saved) })
      data.selectedId = 'acc-legacy'
      return
    }
    if (saved.version !== 2 || !Array.isArray(saved.accounts)) throw Error()
    for (const account of saved.accounts) {
      if (!/^acc-(legacy|[a-f0-9]{12})$/.test(account.id)) throw Error()
      sessionOf(account)
    }
    data = saved
  }).catch(() => { loadError = '无法读取 QuWork 加密文件，请检查 Windows 用户权限或清除损坏的凭据。' })

  // Serialize disk writes. A failed DPAPI operation must not publish a draft
  // or overwrite a simultaneous login, refresh or reward update.
  let tail = ready
  function modify (edit, clear = false) {
    const pending = tail.then(async () => {
      if (loadError && !clear) throw failure(409, loadError)
      const draft = structuredClone(data)
      const result = edit(draft)
      if (!draft.accounts.some(a => a.enabled && a.id === draft.selectedId)) {
        draft.selectedId = draft.accounts.find(a => a.enabled)?.id || ''
      }
      if (draft.accounts.length) {
        await vault.save(draft)
        data = draft
      } else {
        await vault.clear()
        data = initial()
      }
      loadError = null
      return result
    })
    tail = pending.catch(() => {})
    return pending
  }

  function account (id, state = data) {
    const found = state.accounts.find(a => a.id === id)
    if (!found) throw failure(404, 'QuWork 账号不存在，请刷新账号列表。')
    return found
  }

  function upsert (session, name) {
    return modify(state => {
      const existing = state.accounts.find(a => a.llmToken === session.llmToken ||
        (session.userId && session.userId === a.userId))
      if (existing) {
        Object.assign(existing, session)
        if (name) existing.name = label(name)
        return existing.id
      }
      const id = 'acc-' + randomBytes(6).toString('hex')
      let n = 1
      while (state.accounts.some(a => a.name === '账号 ' + n)) n++
      state.accounts.push({ id, name: name ? label(name) : '账号 ' + n, enabled: true, ...session })
      return id
    })
  }

  function configure (input) {
    return modify(state => {
      if (input?.action === 'strategy' && ['round-robin', 'balance', 'expiry'].includes(input.value)) {
        state.strategy = input.value
        return
      }
      if (['rotate', 'autoCheckin'].includes(input?.action) && typeof input.value === 'boolean') {
        state[input.action] = input.value
        return
      }
      const item = account(input?.id, state)
      if (input.action === 'rename') item.name = label(input.value)
      else if (input.action === 'enabled' && typeof input.value === 'boolean') item.enabled = input.value
      else if (input.action === 'select' && item.enabled) {
        state.selectedId = item.id
        state.rotate = false
      } else throw failure(400, '请选择有效的 QuWork 账号操作。')
    })
  }

  function remove (id) {
    return modify(state => {
      if (!id && (loadError || state.accounts.length === 1)) state.accounts = []
      else state.accounts.splice(state.accounts.indexOf(account(id, state)), 1)
    }, !id)
  }
  return { ready, state: () => data, error: () => loadError, account, modify, configure, remove, upsert }
}
