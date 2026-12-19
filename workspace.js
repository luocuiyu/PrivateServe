// Classic script, initialized after the account and catalog controllers in index.html.
const workspace = (() => {
  const D = ConsoleData
  const esc = text => escapeHtml(text)
  const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '—'
  const pct = n => n == null ? '—' : (100 * n).toFixed(1) + '%'
  const delay = n => n == null ? '—' : n < 1000 ? Math.round(n) + ' ms' : (n / 1000).toFixed(2) + ' s'
  const time = t => new Date(t).toLocaleTimeString('zh-CN', { hour12: false })
  const dateTime = t => new Date(t).toLocaleString('zh-CN', { hour12: false })
  const nameOf = id => modelSources.find(s => s.id === id)?.name || id
  const current = () => document.querySelector('.view:not([hidden])')?.id
  let days = 1, pane = 'summary', expiryDays = 7, rows = [], stats = new Map(), measured = false
  let loading, refreshing, livePending, sourceCards, pendingRender, historyError = ''
  const chosen = new Map()
  const setHTML = (node, html) => {
    if (node._rendered !== html) {
      node.innerHTML = html
      node._rendered = html
    }
  }

  function applyTheme (mode) {
    document.documentElement.dataset.theme = mode
    for (const btn of $('theme-switch').children) btn.setAttribute('aria-pressed', btn.dataset.themeMode === mode)
    const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    document.querySelector('meta[name=theme-color]').content = dark ? '#17181e' : '#f7f7f9'
    window.desktop?.ccTheme?.(dark ? 'dark' : 'light').catch(() => notice('CC Switch 主题同步失败，请重新选择主题。', true))
  }

  function drawTrend () {
    const now = Date.now()
    const report = D.trend(rows, days, now)
    $('trend-title').textContent = days === 1 ? '今日请求' : '近 ' + days + ' 天请求'
    $('trend-total').textContent = measured ? fmt(report.count) : '—'
    $('trend-success').textContent = pct(report.success)
    $('trend-success-bar').hidden = report.success == null
    $('trend-success-bar').value = report.success == null ? 0 : report.success * 100
    $('trend-first').textContent = delay(report.first)
    const tokens = (days === 1 ? report : D.trend(rows, 1, now)).tokens
    $('desk-tokens').textContent = tokens == null ? '—' : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 }).format(tokens)
    $('desk-tokens').title = fmt(tokens)
    const todayStart = new Date(now).setHours(0,0,0,0)
    const today = rows.filter(row => row.at >= todayStart && row.at <= now)
    const input = today.map(row => row.inputTokens).filter(Number.isFinite).reduce((a,b)=>a+b,0)
    const output = today.map(row => row.outputTokens).filter(Number.isFinite).reduce((a,b)=>a+b,0)
    $('desk-token-bar').hidden = tokens == null || input + output === 0
    $('desk-token-bar').style.setProperty('--token-input-share', (input + output ? input / (input + output) * 100 : 0) + '%')
    $('desk-token-breakdown').textContent = tokens == null ? '暂无上报数据 · 查看明细' : `输入 ${fmt(input)} · 输出 ${fmt(output)}`
    $('trend-error').textContent = historyError
    if (!report.count) {
      setHTML($('trend-plot'), '<div class="quiet-chart">' + (measured ? '这段时间还没有请求' : historyError ? '暂无统计' : '正在读取用量…') + '</div>')
      return
    }
    const { buckets } = report
    const peak = Math.max(...buckets.map(b => b.count))
    const points = buckets.map((b, i) => [1000 * i / (buckets.length - 1), 105 - 94 * b.count / peak])
    const line = points.filter((_, i) => buckets[i].at <= now)
    const last = line.at(-1)
    const labels = buckets.map((b, i) => {
      const [x, y] = points[i]
      const show = i === 0 || i === buckets.length - 1 || (i % Math.ceil(buckets.length / 5) === 0 && i < buckets.length - 2)
      return `<span class="plot-slot ${i === line.length - 1 ? 'current' : ''} ${i > buckets.length / 2 ? 'end' : ''}" style="left:${x / 10}%;width:${100 / buckets.length}%">
        ${show ? '<small>' + b.label + '</small>' : ''}
        ${b.at > now ? '' : `<i style="top:${y / 1.15}%"></i><b>${b.label} · ${b.count} 次<br>成功 ${b.good} 次</b>`}
      </span>`
    }).join('')
    setHTML($('trend-plot'), `<div class="plot" aria-label="请求量，峰值 ${peak} 次">
      <svg viewBox="0 0 1000 115" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="wash" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".24"/><stop offset="100%" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
        <polygon points="0,115 ${line.join(' ')} ${last[0]},115" fill="url(#wash)"/>
        <polyline points="${line.join(' ')}" fill="none" stroke="currentColor" stroke-width="2.3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
      </svg>${labels}<span class="peak">${fmt(peak)}</span></div>`)
  }

  function providers () {
    const wb = Object.entries(wbState?.regions || {}).flatMap(([region, group]) => group.accounts.map(a => {
      const credit = wbCredits.get(a.id)
      return { ...a, enabled: true, daily: region === 'cn', name: (a.name || a.id) + (region === 'cn' ? ' · 国内版' : ' · 国际版'),
        amount: credit?.remaining, total: credit?.total, issue: credit?.error, loading: credit?.loading }
    }))
    const qu = (quworkState?.accounts || []).map(a => {
      const item = quworkBalances.get(a.id)
      return { ...a, amount: item?.balance?.total, expiring: item?.balance?.expiring,
        issue: item?.error || a.message, loading: item?.loading,
        reward: checkinResults.get(a.id) || (a.reward?.day === checkinDay() ? a.reward : null) }
    })
    const kb = kbotState?.available ? [{ id: 'kbot', enabled: true, name: kbotState.name || '夸克账号',
      amount: kbotState.usage?.credits, total: kbotState.usage?.total, issue: !kbotState.usage && '额度暂不可用' }] : []
    const list = [
      { id: 'workbuddy', unit: '积分', accounts: wb, refresh: () => loadWorkbuddyPool('refresh') },
      { id: 'quwork', unit: '积分', accounts: qu, refresh: () => loadQuwork(true) },
      { id: 'kbot', unit: '额度', accounts: kb, refresh: () => loadKbot(true) },
      ...accountState.filter(g => g.method || g.browser || g.accounts.length).map(g => ({
        id: g.source, tab: 'accounts', name: g.name, unit: g.accounts.find(a => a.balance)?.balance.unit || (g.id === 'bohrium' ? '光子' : '额度'),
        accounts: g.accounts.map(a => ({
          ...a, id: a.uid, amount: a.balance?.remaining, total: a.balance?.total, lastStatus: a.last,
          daily: g.source === 'krowork-cn' && a.enabled && !a.needsLogin && (a.renewable || a.expires > Date.now()),
          issue: (a.needsLogin || (!a.renewable && g.id !== 'bohrium' && a.expires <= Date.now())) ? '授权失效' :
            a.error || a.balanceError || a.lastError || (a.depleted && '额度已耗尽')
        })),
        refresh: async () => {
          await accountRequest({ action: 'refresh', source: g.source })
          clearAccountTests(g.source)
        }
      }))
    ]
    const spent = new Map()
    const today = D.dayStart(Date.now())
    for (const r of rows) {
      if (r.at < today) break
      if (!Number.isFinite(r.points)) continue
      const id = D.sourceOf(r.model)
      spent.set(id, (spent.get(id) || 0) + r.points)
    }
    return list.map(p => {
      const enabled = p.accounts.filter(a => a.enabled)
      for (const a of enabled) {
        if (!a.issue && a.lastStatus && !(a.lastStatus >= 200 && a.lastStatus < 300)) {
          a.issue = a.lastStatus === 'network-error' ? '网络连接失败' : failureTitle(a.lastStatus)
        }
      }
      const known = enabled.filter(a => Number.isFinite(a.amount))
      const eligible = enabled.filter(a => p.id !== 'quwork' || a.creditsAvailable)
      return { tab: p.id, name: nameOf(p.id), ...p, enabled, eligible,
        amount: D.sum(known.map(a => a.amount)), spent: spent.get(p.id),
        total: known.length === enabled.length && known.every(a => a.total > 0) ? D.sum(known.map(a => a.total)) : null,
        partial: known.length < enabled.length, errors: enabled.filter(a => a.issue), expiring: D.expiring(enabled, 7) }
    })
  }

  function providerCard (p, detail = false) {
    const n = p.enabled.length, busy = refreshing || p.enabled.some(a => a.loading)
    const signed = p.eligible.filter(a => a.reward?.state === 'done').length
    const badge = $(({ workbuddy: 'upstream', quwork: 'quwork', kbot: 'kbot' }[p.id] || 'direct') + '-badge')
    const unavailable = badge.textContent === '不可用'
    const status = unavailable ? '读取失败' : p.errors.length ? p.errors.length + ' 个需检查' : n ? '已启用' : p.accounts.length ? '已停用' : '未连接'
    const ratio = p.total && p.amount != null ? Math.min(100, Math.max(0, p.amount / p.total * 100)) : null
    const meta = [
      ['已启用', n + ' / ' + p.accounts.length], ['今日上报消耗', p.spent == null ? '未上报' : fmt(p.spent)],
      ...(p.id === 'quwork' && p.eligible.length ? [['今日签到', signed + ' / ' + p.eligible.length],
        ['7 天内到期', fmt(D.sum(p.expiring.map(e => e.amount)))]] : [])
    ]
    return `<article class="provider">
      <div class="desk-line"><h3>${esc(p.name)}</h3><span class="badge" data-tone="${unavailable || p.errors.length ? 'error' : n ? 'online' : 'idle'}">${status}</span></div>
      <div class="amount"><strong>${fmt(p.amount)}</strong> ${esc(p.unit)}${p.total ? ' / ' + fmt(p.total) : ''}${p.partial ? ' · 部分未知' : ''}</div>
      ${ratio == null ? '' : `<meter min="0" max="100" value="${ratio}" aria-label="余额占总额度的比例"></meter>`}
      <dl>${meta.map(([k,v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
      ${detail ? p.accounts.map(a => `<div class="balance-line"><span>${esc(a.name)}<small>${esc(a.id)}</small></span><b>${a.enabled ? fmt(a.amount) : '已停用'}</b></div>`).join('') : ''}
      <footer><button class="btn" data-manage="${esc(p.id)}">${p.accounts.length ? '管理账号' : '连接账号'}</button>
      ${p.eligible.length ? `<button class="btn" data-refresh-credits="${esc(p.id)}" ${busy ? 'disabled' : ''}>${busy ? '刷新中…' : '刷新余额'}</button>` : ''}
      ${p.id === 'quwork' && p.eligible.length ? '<button class="btn" data-sign="all" ' + (quworkBusy ? 'disabled' : '') + '>全部签到</button>' : ''}
      </footer></article>`
  }

  function alerts (list) {
    return list.flatMap(p => p.errors.map(a => `<div class="record"><span>${esc(p.name)} · ${esc(a.name)}</span><span class="problem">${esc(a.issue)}</span><button class="btn" data-manage="${esc(p.id)}">查看账号</button></div>`)).join('')
  }

  function renderAccounts () {
    const list = providers()
    const enabled = list.flatMap(p => p.enabled)
    const errors = list.flatMap(p => p.errors)
    const expired = D.expiring(enabled, 7)
    const other = Array.from(sourceGrid.children).filter(row => !['workbuddy','kbot','quwork','accounts'].includes(row.dataset.sourceTab) && row.getAttribute('href') !== '#pool')
    const known = other.filter(row => row.querySelector('.badge').dataset.tone === 'online' ||
      (row.dataset.sourceTab === 'external' && externalData?.entries?.some(e => e.enabled))).length
    $('desk-sources').textContent = known + list.filter(p => p.enabled.length).length + ' / ' + (list.length + other.length)
    $('desk-accounts').textContent = enabled.length + ' / ' + list.flatMap(p => p.accounts).length
    $('desk-alert').textContent = errors.length ? errors.length + ' 个账号需检查' : '查看账号余额'
    setHTML($('desk-notices'), (errors.length ? `<a href="#health">${errors.length} 个账号需检查 →</a>` : '') +
      (expired.length ? `<a href="#credits" data-expiry>QuWork 有 ${fmt(D.sum(expired.map(e => e.amount)))} 积分将在 7 天内到期 →</a>` : ''))
    const cards = list.filter(p => p.accounts.length || p.tab !== 'accounts')
    setHTML($('desk-providers'), cards.map(p => providerCard(p)).join(''))
    setHTML(sourceCards, list.map(p => providerCard(p)).join(''))
    if (current() === 'credits') drawCredits(list)
    if (current() === 'health') drawHealth(list)
  }

  function schedule () {
    if (pendingRender) return
    pendingRender = requestAnimationFrame(() => { pendingRender = null; renderAccounts() })
  }

  async function refresh (id) {
    if (refreshing) return
    refreshing = true
    const buttons = document.querySelectorAll('[data-refresh-credits="all"]')
    buttons.forEach(b => { b.disabled = true; b.textContent = '刷新中…' })
    schedule()
    try {
      const targets = providers().filter(p => (id === 'all' || p.id === id) && p.eligible.length)
      const results = await Promise.allSettled(targets.map(p => p.refresh()))
      if (targets.some(p => p.tab === 'accounts')) await loadAccounts()
      const failed = results.some(r => r.status === 'rejected' || r.value === false) ||
        providers().some(p => targets.some(t => t.id === p.id) && (p.partial || p.errors.length))
      notice(!targets.length ? '暂无可刷新余额的账号' : failed ? '刷新完成，部分账号需检查' : '余额已刷新', failed || !targets.length)
    } finally {
      refreshing = false
      buttons.forEach(b => { b.disabled = false; b.textContent = '刷新全部余额' })
      schedule()
    }
  }

  const empty = text => `<p class="blank">${esc(text)}</p>`
  const panel = (title, content) => `<section class="block report"><h2>${title}</h2>${content}</section>`
  const record = (...cells) => `<div class="record">${cells.map(c => '<span>' + esc(c) + '</span>').join('')}</div>`

  const daily = new Map()
  function dailyButton (source, account) {
    const id = account.uid || account.id
    const result = daily.get(id)
    const state = result?.state || 'ready'
    const label = ({ pending: '领取中…', done: '已领取', failed: '重试领取', inactive: '暂不可领' })[state] || '领积分'
    return '<button type="button" class="daily-credit" data-daily="' + esc(id) + '" data-provider="' + esc(source) +
      '" data-state="' + state + '" title="' + esc(result?.message || '查询并领取今日积分') +
      '" aria-label="' + esc(account.name + ' ' + id + ' · ' + label) + '"' +
      (state === 'pending' ? ' disabled aria-busy="true"' : state === 'done' ? ' disabled' : '') + '>' + label + '</button>'
  }
  function updateDaily (source, account, result) {
    const id = account.id
    if (result) daily.set(id, result)
    else daily.delete(id)
    for (const button of document.querySelectorAll('[data-daily]')) {
      if (button.dataset.daily === id) button.outerHTML = dailyButton(source, account)
    }
    schedule()
  }
  async function claimDaily (source, id) {
    const account = providers().find(p => p.id === source)?.accounts.find(a => a.daily && a.id === id)
    if (!account || ['pending', 'done'].includes(daily.get(id)?.state)) return
    const day = checkinDay()
    updateDaily(source, account, { state: 'pending', message: '正在核对今日签到状态…' })
    let result
    try {
      result = source === 'workbuddy'
        ? await json('/admin/workbuddy/checkin', { method: 'POST', body: JSON.stringify({ accountId: id }) })
        : await accountRequest({ source, uid: id, action: 'checkin' })
      if (result.uid !== id || !['done', 'inactive'].includes(result.state)) throw new Error('未能确认该账号的领取结果。')
    } catch (error) {
      result = { state: 'failed', message: error.message }
    }
    updateDaily(source, account, { ...result, day })
    notice(account.name + '（' + id.slice(-12) + '）' + result.message, result.state === 'failed')
    if (result.state !== 'done') return
    if (source === 'workbuddy') {
      // Discard any balance request that started before the claim.
      wbCredits.delete(id)
      await readWbBalance(id, true)
    } else {
      clearAccountTests(source)
      await loadAccounts()
    }
    schedule()
  }
  function expireDaily () {
    const day = checkinDay()
    for (const [id, result] of daily) {
      if (!result.day || result.day === day) continue
      daily.delete(id)
      for (const p of providers()) {
        const account = p.accounts.find(a => a.daily && a.id === id)
        if (account) updateDaily(p.id, account)
      }
    }
  }

  function drawCredits (list) {
    const qu = list.find(p => p.id === 'quwork')
    let html
    for (const b of $('credit-tabs').children) {
      b.classList.toggle('active', b.dataset.pane === pane)
      b.setAttribute('aria-pressed', b.dataset.pane === pane)
    }
    if (pane === 'summary') {
      html = '<p class="hint">余额按来源对应的单位显示；未提供明确单位时统称额度，仅统计已启用账号。今日上报消耗只统计本机请求中上游明确返回的 points_used 或 credits_used；未上报不代表零消耗。</p>' +
        '<div class="provider-grid">' + list.filter(p => p.accounts.length || p.tab !== 'accounts').map(p => providerCard(p, true)).join('') + '</div>'
    } else if (pane === 'expiry') {
      const items = D.expiring(qu.enabled, expiryDays)
      const choices = [0, 3, 7, 30].map(d => `<button data-window="${d}" aria-pressed="${expiryDays === d}">${d ? d + ' 天内' : '今天'}</button>`).join('')
      html = `<div class="choice">${choices}</div>` + panel('QuWork · 已知到期积分',
        items.map(item => record(item.name + ' · ' + item.id, item.type === 'limited' ? '限时积分' : '订阅积分', fmt(item.amount), dateTime(item.at))).join('') ||
        empty('所选时段暂无已知到期记录')) + '<p class="hint">仅显示有明确到期时间的额度。其他平台及未返回日期的积分到期时间未知。</p>'
    } else if (pane === 'events') {
      const names = new Map(list.flatMap(p => p.accounts.map(a => [a.id, a.name])))
      const events = rows.filter(r => Number.isFinite(r.points)).map(r =>
        ({ at: r.at, cells: [dateTime(r.at), nameOf(D.sourceOf(r.model)) + ' · ' + (names.get(r.account) || r.account || '账号未知'), r.model, '消耗 ' + fmt(r.points)] }))
      for (const a of qu.accounts) {
        if (a.reward?.state !== 'done') continue
        events.push({ at: a.reward.at || Date.now(), cells: [a.reward.day || checkinDay(), 'QuWork · ' + a.name, '签到', a.reward.message] })
      }
      html = panel('最近 100 条记录', events.sort((a,b) => b.at - a.at).slice(0,100).map(e => record(...e.cells)).join('') || empty('暂无已上报的积分流水')) +
        '<p class="hint">仅包含本机调用中上报的消耗与 QuWork 今日签到。未提供的活动奖励、历史签到和过期流水未知。</p>'
    } else {
      const disabled = quworkBusy ? 'disabled' : ''
      const tools = `<div class="desk-line"><label><input type="checkbox" id="center-auto" ${quworkState?.autoCheckin ? 'checked' : ''} ${disabled}> 每日自动签到</label>
        <button class="button" data-sign="all" ${disabled}>全部签到</button></div>`
      html = panel('QuWork · 北京时间 ' + checkinDay(), qu.eligible.length ? tools + qu.eligible.map(a =>
        `<div class="record"><span>${esc(a.name)}<small>${esc(a.id)}</small></span><span>${esc(a.reward?.message || '今日尚未确认')}</span>
          ${a.reward?.state === 'done' ? '' : `<button class="btn" data-sign="${esc(a.id)}" ${disabled}>${a.reward?.state === 'failed' ? '重试' : a.reward?.state === 'unknown' ? '核对签到' : '签到'}</button>`}</div>`).join('') +
        `<p role="status" class="hint">${esc(checkinStatus.textContent)}</p>` : empty('请先用网页登录 QuWork，模型令牌不支持签到。'))
      for (const p of list) {
        const accounts = p.accounts.filter(a => a.daily)
        if (!accounts.length) continue
        html += panel(p.id === 'workbuddy' ? 'WorkBuddy 国内版' : 'KroWork 国内版', accounts.map(a =>
          '<div class="record"><span>' + esc(a.name) + '<small>' + esc(a.id) + '</small></span><span>' +
          esc(daily.get(a.id)?.message || '点击后先查询今日状态') + '</span>' + dailyButton(p.id, a) + '</div>').join(''))
      }
    }
    setHTML($('credit-content'), html)
  }

  function drawHealth (list) {
    const recent = rows.filter(r => r.at >= Date.now() - 86400000)
    const summary = D.health(recent).map(s => record(nameOf(s.id), s.count + ' 次 · 成功率 ' + pct(s.success), '平均首字 ' + delay(s.first),
      s.failures ? '连续失败 ' + s.failures + ' 次 · ' + reason(s.last) : '最近成功 ' + time(s.last.at))).join('')
    const events = recent.filter(r => !r.ok || r.attempts > 1).slice(0,30)
    const history = events.map(r => record(time(r.at), r.model, r.pool || protocolNames[r.protocol] || '—',
      (r.ok ? '成功' : reason(r)) + (r.attempts > 1 ? ' · 尝试 ' + r.attempts + ' 次' : ''))).join('')
    setHTML($('health-content'), panel('账号提醒', alerts(list) || empty('暂无已知账号异常')) +
      panel('来源表现 · 最近 24 小时', summary || empty(historyError || '暂无调用记录')) +
      panel('失败与切换 · 最近 24 小时', history || empty('暂无失败或切换记录')))
  }

  const reason = r => r.status === 499 ? '连接中断' : r.status === 200 ? '响应中途失败' : failureTitle(r.status) + ' · HTTP ' + r.status

  async function live () {
    if (livePending || current() !== 'health' || document.hidden) return
    livePending = true
    try {
      const data = await json('/admin/usage/live', { signal: AbortSignal.timeout(4500) })
      const active = data.active.map(r => record(r.model, protocolNames[r.protocol] || r.protocol, '已耗时 ' + delay(Date.now() - r.started))).join('')
      const cool = data.cooldowns.map(c => record(c.model, protocolNames[c.protocol], '至 ' + time(c.until))).join('')
      const switches = data.last?.failures.map(f => record(f.model, reason(f), data.last.model ? '最终使用 ' + data.last.model : '全部失败')).join('')
      const paused = (quworkState?.accounts || []).filter(a => a.coolingUntil > Date.now()).map(a => record('QuWork · ' + a.name, '冷却中', '至 ' + time(a.coolingUntil))).join('')
      setHTML($('live-requests'), `<div class="desk-line"><h2>进行中 · ${data.active.length}</h2><small>每 5 秒刷新 · ${time(Date.now())}</small></div>` +
        (active || empty('当前没有进行中的请求')) + paused +
        (cool ? '<h3>近期受限或故障的模型</h3>' + cool : '') +
        (switches ? '<h3>上次模型池调用</h3>' + switches : '') +
        `<a class="text-link" href="#pool">模型池故障降级${sourcePool.adaptive ? '已开启 · 60 秒后恢复优先级' : '未开启'} →</a>`)
    } catch { setHTML($('live-requests'), empty('实时状态不可用，正在重试')) }
    finally { livePending = false }
  }

  async function historyData () {
    if (loading) return
    loading = true
    try {
      const history = await json('/admin/usage', { signal: AbortSignal.timeout(10000) })
      rows = history.rows
      stats = D.indexDay(rows)
      measured = true
      historyError = rows.length >= 10000 ? '已达本机保存上限，仅统计最近 10,000 条记录。' : ''
      if (current() === 'models' && !batchRunning) renderModels()
    } catch { historyError = '用量读取失败' + (measured ? '，显示上次结果。' : '。') }
    finally { loading = false; drawTrend(); schedule() }
  }

  function market (matches) {
    const sort = $('market-sort').value
    return D.market(matches, stats, $('market-filter').value, sort)
  }

  function card (group) {
    const key = D.key(group[0])
    const m = group.find(m => m.id === chosen.get(key)) || group[0]
    const vendor = vendorOf(m), id = esc(m.id), saved = favorites.has(m.id)
    const name = esc(m.display_name || m.raw_id || m.id)
    const data = stats.get(m.id)
    const label = item => nameOf(groupOf(item)) + (groupOf(item) === 'workbuddy' ? (item.region === 'cn' ? ' 国内版' : ' 国际版') + (item.display_name?.match(/^【.*?】/)?.[0] || '') :
      item.region === 'external' ? ' · ' + item.vendor : '')
    const route = group.length === 1 ? esc(label(m)) :
      `<select data-route aria-label="选择调用来源">${group.map(item => `<option value="${esc(item.id)}" ${m === item ? 'selected' : ''}>${esc(label(item))} · ${esc(item.id)}</option>`).join('')}</select>`
    const options = m.protocols || ['chat','messages', ...(['quwork','free-llm'].includes(m.region) ? ['responses'] : [])]
    const tags = options.map(p => (protocolNames[p] || p) + ((m.native && !m.native.includes(p)) || (p === 'messages' && ['external','opencode','kilo'].includes(m.region)) ? '（转换）' : ''))
    if (m.tool_call === true) tags.push('工具')
    if (m.images) tags.push('视觉')
    if (m.reasoning) tags.push('推理')
    const status = testView(m)
    const slots = data?.slots || D.availability([], Date.now())
    const strip = slots.map(s => {
      const tone = !s.count ? 'none' : s.good === s.count ? 'ok' : !s.good ? 'bad' : 'mix'
      return `<i data-slot="${tone}" title="${time(s.at)} 起 · ${s.count ? s.good + ' / ' + s.count + ' 成功' : '无记录'}"></i>`
    }).join('')
    const inPool = sourcePool.models.includes(m.id) || sourcePool.groups.some(g => g.models.includes(m.id))
    const groupCount = new Set(group.map(item => item.region === 'external' ? item.id.split('/')[1] : groupOf(item))).size
    const facts = [m.credit_multiplier != null ? '倍率 ×' + fmt(m.credit_multiplier) : '', m.max_input ? '输入 ' + fmt(m.max_input) : ''].filter(Boolean)
    return `<article class="model-row" data-model-id="${id}">
      <div class="market-main">
        <div class="model-origin">${vendorIcon(vendor)}<span>${esc(vendor)}</span>
          <button type="button" data-favorite="${id}" aria-label="收藏 ${id}" title="${saved ? '取消收藏' : '收藏模型'}" aria-pressed="${saved}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.85 5.8 6.4.93-4.63 4.5 1.1 6.37L12 17.6l-5.72 3 1.1-6.37-4.63-4.5 6.4-.93Z"/></svg></button>
        </div>
        <div class="model-name"><strong title="${name}">${name}</strong></div>
        <div class="route-select">${group.length > 1 ? groupCount + ' 来源 · ' + group.length + ' 线路' : ''}${route}</div>
        <div class="model-code"><code title="${id}">${id}</code><button class="copy-model" data-copy-model="${id}" title="复制模型 ID" aria-label="复制模型 ID ${id}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg></button></div>
        <div class="tag-row">${tags.map(t => '<span>' + esc(t) + '</span>').join('')}<small>${facts.join(' · ')}</small></div>
      </div>
      <div class="market-stats"><dl><div><dt>成功率</dt><dd>${pct(data?.success)}</dd></div><div><dt>平均首字</dt><dd>${delay(data?.first)}</dd></div>
        <div title="输出 Token 总数除以相应请求总耗时，含首字等待"><dt>输出速度</dt><dd>${data?.speed == null ? '—' : data.speed.toFixed(1) + ' t/s'}</dd></div></dl>
        <div class="desk-line"><small>近 24 小时</small><small>${data ? data.count + ' 次请求' : measured ? '无记录' : '无数据'}</small></div>
        <div class="slots">${strip}</div>
      </div>
      <div class="market-footer"><span class="model-status is-${status.kind}" data-status role="status">${statusContent(m,status)}</span>
        <div class="model-actions"><button class="btn" data-test-model="${id}" ${batchRunning || runningTests.has(m.id) ? 'disabled' : ''}>测试</button>
        ${m.region === 'pool' ? '' : `<button class="btn" data-add-model="${id}" title="选择分组或新建分组" ${!poolReady ? 'disabled' : ''}>${inPool ? '加入其他组' : '加入模型池'}</button>`}
        ${ccAvailable ? `<button class="btn" data-connect="${id}" aria-label="接入 CC Switch">CC Switch</button>` : ''}</div>
      </div>${poolMemberList(m)}</article>`
  }

  function layout (mode) {
    $('models-list').dataset.layout = mode
    for (const b of $('market-view').children) b.setAttribute('aria-pressed', b.dataset.layout === mode)
  }

  function enter () {
    if (document.hidden) return
    if (['overview','credits','health','models','sources'].includes(current())) historyData()
    if (['credits','health'].includes(current())) {
      loadQuwork()
      loadAccounts()
    }
    live()
    schedule()
  }

  function start () {
    const theme = () => applyTheme(document.documentElement.dataset.theme)
    theme()
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', theme)
    $('theme-switch').onclick = event => {
      const mode = event.target.dataset.themeMode
      if (!mode) return
      applyTheme(mode)
      try { localStorage.setItem('private-serve-theme', mode) } catch { toast('主题仅在本次生效') }
    }
    sourceCards = document.createElement('div')
    sourceCards.className = 'provider-grid'
    sourceList.prepend(sourceCards)
    for (const row of sourceGrid.children) {
      if (['workbuddy','quwork','kbot','accounts'].includes(row.dataset.sourceTab)) row.hidden = true
    }
    const observer = new MutationObserver(schedule)
    for (const node of [sourceGrid, $('wb-credit-status'), $('quwork-list'), $('account-groups'), checkinStatus, $('kbot-tip')]) {
      observer.observe(node, { childList: true, subtree: true, characterData: true })
    }
    $('trend-range').onclick = event => {
      if (!event.target.dataset.days) return
      days = Number(event.target.dataset.days)
      for (const b of $('trend-range').children) b.setAttribute('aria-pressed', b === event.target)
      drawTrend()
    }
    $('credit-tabs').onclick = event => {
      if (event.target.dataset.pane) { pane = event.target.dataset.pane; schedule() }
    }
    $('credit-content').onchange = async event => {
      if (event.target.id === 'center-auto') {
        event.target.disabled = true
        await updateQuwork('autoCheckin', '', event.target.checked)
        $('credit-content')._rendered = null
        schedule()
      }
    }
    document.addEventListener('click', async event => {
      const dailyAction = event.target.closest('[data-daily]')
      if (dailyAction) return claimDaily(dailyAction.dataset.provider, dailyAction.dataset.daily)
      const el = event.target.closest('[data-manage],[data-refresh-credits],[data-expiry],[data-window],[data-sign]')
      if (!el) return
      const d = el.dataset
      if (d.refreshCredits) return refresh(d.refreshCredits)
      if ('expiry' in d) { pane = 'expiry'; expiryDays = 7; schedule() }
      if (d.window) { expiryDays = Number(d.window); schedule() }
      if (d.manage) {
        const provider = providers().find(p => p.id === d.manage)
        if (!provider) return
        showSourceView(provider.tab)
        location.hash = '#sources'
        requestAnimationFrame(() => {
          if (provider.tab === 'accounts') {
            const target = [...$('account-groups').children].find(g => g.dataset.source === d.manage)
            target?.scrollIntoView({ block: 'center' })
          } else window.scrollTo(0, 0)
        })
      }
      if (d.sign && !quworkBusy) {
        const task = updateQuwork('checkin', d.sign)
        schedule()
        await task
        toast(checkinStatus.textContent)
        schedule()
      }
    })
    let preferred
    try { preferred = localStorage.getItem('private-serve-market') } catch {}
    layout(preferred === 'list' ? 'list' : 'cards')
    $('market-view').onclick = event => {
      const mode = event.target.dataset.layout
      if (!mode) return
      layout(mode)
      try { localStorage.setItem('private-serve-market', mode) } catch {}
    }
    for (const id of ['market-sort','market-filter']) $(id).onchange = () => {
      if (id === 'market-sort') chosen.clear()
      modelPage = 1
      renderModels()
    }
    $('models-list').onchange = event => {
      if (!event.target.matches('[data-route]')) return
      const model = modelsData.find(m => m.id === event.target.value)
      if (model) { chosen.set(D.key(model), model.id); renderModels() }
    }
    $('models-list').addEventListener('click', event => {
      const button = event.target.closest('[data-add-model]')
      if (button) poolEditor.openFromMarket(button.dataset.addModel)
    })
    $('health-refresh').onclick = () => feedbackUI.run($('health-refresh'), async () => {
      await Promise.all([loadSourcePool(true), live(), historyData(), loadAccounts(), loadQuwork()])
      schedule()
    })
    addEventListener('hashchange', enter)
    document.addEventListener('visibilitychange', enter)
    document.addEventListener('visibilitychange', expireDaily)
    setInterval(live, 5000)
    setInterval(() => {
      expireDaily()
      if (!document.hidden && !document.querySelector('dialog[open],.account-menu:popover-open') &&
          ['overview','health','credits'].includes(current())) {
        historyData()
        if (!quworkBusy) loadQuwork()
        loadAccounts()
      }
    }, 30000)
    enter()
  }

  return { start, card, market, dailyButton }
})()
