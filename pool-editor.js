// The picker edits a local selection. Only a confirmed change writes the pool.
function createPoolEditor () {
  const esc = escapeHtml
  const dialog = $('pool-picker')
  const target = $('picker-target')
  const query = $('picker-query')
  const indexSearch = $('pool-index-search')
  let active = '', saving = false, generation = 0, choices = [], filtered = []
  const picked = new Set()
  const groups = () => [{ id: '', name: '默认组', models: sourcePool.models }, ...sourcePool.groups]
  const sort = $('pool-index-sort')
  const preferenceKey = 'private-serve-pool-index'
  const preferences = { sort: 'manual', pins: [], order: [] }
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey))
    if (Array.isArray(saved?.pins)) preferences.pins = saved.pins
    if (Array.isArray(saved?.order)) preferences.order = saved.order
    if (['name', 'count'].includes(saved?.sort)) sort.value = preferences.sort = saved.sort
  } catch { /* Use the default ordering if preferences are unavailable. */ }
  const displayedGroups = () => ConsoleData.poolIndex(groups(), preferences)
  function storeIndex () {
    try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)) }
    catch { notice('分组显示设置仅在本次使用中有效。', true) }
  }
  sort.onchange = () => {
    preferences.sort = sort.value
    storeIndex()
    renderIndex()
  }
  const current = id => groups().find(g => g.id === id)
  const sourceName = model => modelSources.find(s => s.id === groupOf(model))?.name || model.region || '其他'
  const matches = (text, input) => input.trim().toLowerCase().split(/\s+/).every(term => text.toLowerCase().includes(term))
  const option = (value, name) => `<option value="${esc(value)}">${esc(name)}</option>`
  const memberIds = (pool, id) => id ? pool.groups.find(g => g.id === id).models : pool.models
  const creating = () => target.value === '@new'
  const existing = () => current(target.value)?.models || []
  const error = message => {
    $('picker-error').textContent = message
    $('picker-error').hidden = !message
  }
  const policyDialog = $('pool-failover')
  const conditions = {
    rate: '请求限流 · 429', quota: '额度不足 · 402',
    auth: '认证或权限 · 401 / 403', missing: '模型不存在 · 404',
    network: '连接或网关异常 · 502', timeout: '超时 · 408 / 504',
    server: '其他服务错误 · 5xx', other: '其他错误 · 含 400 / 422'
  }
  const defaults = { strategy: 'round-robin', maxSwitches: 2, timeoutSeconds: 45,
    conditions: Object.keys(conditions).filter(key => key !== 'other') }
  const legacy = { ...defaults, maxSwitches: null, conditions: Object.keys(conditions) }
  let creatingPolicy = defaults
  const policySummary = policy => {
    const {strategy, maxSwitches, conditions} = policy || legacy
    const count = maxSwitches === 0 || !conditions.length ? '不切换' :
      maxSwitches === null ? '最多一轮' : '最多切换 ' + maxSwitches + ' 次'
    return (strategy === 'priority' ? '顺序优先' : '轮询') + ' · ' + count +
      (conditions.length && maxSwitches !== 0 ? ' · ' + conditions.length + ' 种条件' : '')
  }
  function explainPolicy () {
    const max = $('failover-max').value
    const any = $('failover-conditions').querySelector(':checked')
    $('failover-hint').textContent = !any || max === '0' ? '仅调用一次，失败后直接返回。' :
      !max ? '不限制次数，最多尝试一轮。填 0 关闭切换。' :
      '首次调用不计入切换次数，最多尝试 ' + (Number(max) + 1) + ' 个不同模型。填 0 关闭切换。'
  }
  function fillPolicy (policy) {
    $('failover-strategy').value = policy.strategy
    $('failover-max').value = policy.maxSwitches ?? ''
    $('failover-timeout').value = policy.timeoutSeconds ?? 45
    $('failover-conditions').innerHTML = Object.entries(conditions).map(([key,label]) =>
      `<label><input type="checkbox" value="${key}" ${policy.conditions.includes(key) ? 'checked' : ''}>${label}</label>`).join('')
    $('failover-error').hidden = true
    explainPolicy()
  }
  function editPolicy () {
    const adding = dialog.open
    $('failover-id').textContent = 'pool/' + (adding ? $('picker-id').value.trim().toLowerCase() : active)
    $('failover-save').textContent = adding ? '应用到新分组' : '保存设置'
    fillPolicy(adding ? creatingPolicy : current(active).failover || legacy)
    policyDialog.showModal()
  }
  $('picker-policy').onclick = editPolicy
  $('failover-cancel').onclick = () => policyDialog.close()
  $('failover-reset').onclick = () => fillPolicy(defaults)
  $('failover-form').oninput = explainPolicy
  policyDialog.oncancel = e => { if (saving) e.preventDefault() }
  $('failover-form').onsubmit = e => {
    e.preventDefault()
    const max = $('failover-max')
    const policy = {
      strategy: $('failover-strategy').value,
      maxSwitches: max.value === '' ? null : max.valueAsNumber,
      timeoutSeconds: $('failover-timeout').valueAsNumber,
      conditions: [...$('failover-conditions').querySelectorAll(':checked')].map(box => box.value)
    }
    if (policy.maxSwitches !== null && !Number.isSafeInteger(policy.maxSwitches)) {
      $('failover-error').textContent = '切换次数超出有效整数范围。'
      $('failover-error').hidden = false
      return
    }
    if (dialog.open) {
      creatingPolicy = policy
      $('picker-policy-summary').textContent = policySummary(policy)
      policyDialog.close()
    } else {
      save(draft => { draft.groups.find(g => g.id === active).failover = policy }, '已更新 pool/' + active + ' 的故障切换设置')
    }
  }

  let dragging = null
  const grip = name => `<button type="button" draggable="true" class="pool-grip" aria-label="调整${esc(name)}顺序"
    title="拖动调整顺序，或聚焦后按方向键"><svg viewBox="0 0 12 18" aria-hidden="true">
    <circle cx="3" cy="3" r="1.6"/><circle cx="9" cy="3" r="1.6"/>
    <circle cx="3" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/>
    <circle cx="3" cy="15" r="1.6"/><circle cx="9" cy="15" r="1.6"/></svg></button>`

  function renderIndex () {
    const names = new Map(modelsData.map(m => [m.id, m.display_name]))
    const rows = displayedGroups().filter(g => !indexSearch.value || matches([g.name, g.id ? 'pool/' + g.id : 'pool/auto',
      ...g.models.flatMap(id => [id, names.get(id)])].join(' '), indexSearch.value))
    const list = $('pool-index-list')
    const previous = list.querySelector('[data-pool-id][aria-pressed="true"]')?.dataset.poolId
    const pins = new Set(preferences.pins)
    list.innerHTML = rows.map(g => {
      const pinned = pins.has(g.id)
      const label = (pinned ? '取消置顶' : '置顶') + '「' + esc(g.name) + '」'
      return `<div class="pool-index-row" data-group-row="${esc(g.id)}">
        ${grip(g.name)}
        <button type="button" data-pool-id="${esc(g.id)}" aria-pressed="${active === g.id}">
          <span>${esc(g.name)}<small>${g.id ? 'pool/' + esc(g.id) : '参与全局路由'}</small></span>
          <b>${g.models.length}</b>
        </button>
        <button type="button" class="pool-pin" aria-label="${label}" title="${label}" aria-pressed="${pinned}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h8l-1 2v5l4 4v1H5v-1l4-4V5zM12 15v6"/></svg>
        </button>
      </div>`
    }).join('') || '<p class="hint">没有匹配的分组</p>'
    const selected = list.querySelector('[data-pool-id][aria-pressed="true"]')?.parentElement
    if (selected && previous !== active && list.clientHeight) {
      selected.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' })
    }
  }
  function renderMembers () {
    const group = current(active)
    const ids = group.models
    const rows = ids.map((id, i) => {
      const model = modelsData.find(m => m.id === id)
      return `<li data-member-row="${i}">
        <span class="pool-order">${grip('第 ' + (i + 1) + ' 个模型')}${i + 1}</span>
        <div class="pool-model-info"><strong>${esc(model?.display_name || id)}</strong>
          <small>${model ? esc(sourceName(model)) + ' · ' + esc(id) : '当前目录未列出此模型'}</small></div>
        <div class="pool-moves">
          <button class="btn" data-action="up" data-index="${i}" aria-label="上移第 ${i+1} 项" title="上移" ${!i ? 'disabled' : ''}>↑</button>
          <button class="btn" data-action="down" data-index="${i}" aria-label="下移第 ${i+1} 项" title="下移" ${i === ids.length-1 ? 'disabled' : ''}>↓</button>
          <button class="btn danger" data-action="remove" data-index="${i}">移除</button>
        </div></li>`
    })
    $('pool-members').innerHTML = `
      <div class="pool-line">
        <div class="pool-model-info"><h2>${esc(group.name)}</h2>
          <small>${ids.length} 个模型 · ${ids.filter(supportsNativeResponses).length} 个支持 Responses</small></div>
        <button class="button primary" data-action="add">＋ 添加模型</button>
      </div>
      ${!active ? '<p class="hint">默认组使用全局入口 pool/auto。需要单独调用时，请新建分组。</p>' :
        `<div class="pool-line pool-manage">
          <div class="pool-route"><code>pool/${esc(active)}</code><button class="btn" data-action="copy">复制 ID</button></div>
          <div><button class="btn" data-action="rename">重命名</button>
          <button class="btn danger" data-action="delete">删除分组</button></div>
        </div>
        <div class="pool-line pool-policy"><span>${policySummary(group.failover)}</span>
          <button class="btn" data-action="policy">故障切换</button></div>`}
      ${ids.length ? '<ol class="pool-items">'+rows.join('')+'</ol>' :
        '<div class="pool-blank"><strong>还没有模型</strong><p>点击「添加模型」搜索并勾选线路，可一次添加多个。</p><a class="text-link" href="#sources" id="pool-connect">还没接入模型？先连接来源 →</a></div>'}`
    if ($('pool-connect')) $('pool-connect').onclick = () => showSourceView('status')
  }
  function render () {
    if (!poolReady || dragging) return
    if (!current(active)) active = ''
    const {groups: custom, strategy, adaptive, last} = sourcePool
    const valid = new Set(['', ...custom.map(g => g.id)])
    if ([...preferences.pins, ...preferences.order].some(id => !valid.has(id))) {
      preferences.pins = preferences.pins.filter(id => valid.has(id))
      preferences.order = preferences.order.filter(id => valid.has(id))
      storeIndex()
    }
    const configured = groups().filter(g => g.models.length)
    const count = new Set(configured.flatMap(g => g.models)).size
    $('dashboard-group-count').textContent = String(custom.length)
    $('source-pool-badge').textContent = count ? '已配置' : '待配置'
    $('source-pool-detail').textContent = count ? `${configured.length} 个分组 · ${count} 个模型` : '添加模型后可用 pool/auto 调用'
    $('pool-summary').textContent = count ? `通过全局入口调用 ${configured.length} 个非空分组中的 ${count} 个模型。` : '先向默认组添加模型，或创建自己的分组。'
    $('pool-group-count').textContent = '自定义 ' + custom.length + ' 个'
    $('pool-create').disabled = saving
    $('source-pool-strategy').value = strategy
    $('source-pool-adaptive').checked = Boolean(adaptive)
    $('source-pool-adaptive').disabled = $('source-pool-strategy').disabled = saving
    $('pool-mode').textContent = (strategy === 'priority' ? '默认组优先' : '分组轮换') + (adaptive ? ' · 可用性优先' : '')
    $('source-pool-last').textContent = last ? '上次路由 · ' + (last.routeId ? 'pool/' + last.routeId + ' · ' : '') + (protocolNames[last.protocol] || '') + ' · ' + (last.model || last.reason || '未找到可用模型') + ' · 尝试 ' + last.attempts + ' 次 · ' + new Date(last.at).toLocaleTimeString('zh-CN') : '暂无路由记录'
    renderIndex()
    renderMembers()
    if (dialog.open && !saving) indexChoices()
  }
  async function load (poll = false) {
    if (saving || dragging || dialog.open || policyDialog.open) return
    const request = ++generation
    try {
      const data = await json('/admin/source-pool')
      if (dragging || request !== generation || document.querySelector('dialog[open],.account-menu:popover-open') && poolReady) return
      if (poll && poolReady && JSON.stringify(sourcePool) === JSON.stringify(data)) return
      poolReady = true
      sourcePool = data
      render()
      if (modelsData.length) renderModels()
    } catch (e) {
      if (!poolReady) $('pool-summary').textContent = '读取失败，请稍后重试。'
      $('source-pool-detail').textContent = e.message
    }
  }
  async function save (change, message, select = active) {
    if (saving || !poolReady) return
    const draft = structuredClone(sourcePool)
    change(draft)
    const {models, groups, strategy, adaptive} = draft
    saving = true
    generation++
    $('pool').inert = true
    $('picker-form').inert = true
    $('failover-form').inert = true
    try {
      const result = await json('/admin/source-pool', {method:'POST', body:JSON.stringify({models,groups,strategy,adaptive})})
      sourcePool = {...result, last:sourcePool.last}
      if (policyDialog.open) policyDialog.close()
      if (dialog.open) dialog.close()
      if (select !== active) indexSearch.value = ''
      active = select
      toast(message)
      loadModels()
    } catch (e) {
      if (policyDialog.open) {
        $('failover-error').textContent = e.message
        $('failover-error').hidden = false
      } else if (dialog.open) error(e.message)
      else notice(e.message, true)
    } finally {
      saving = false
      $('pool').inert = false
      $('picker-form').inert = false
      $('failover-form').inert = false
      render()
      renderModels()
    }
  }

  function indexChoices () {
    const sources = new Set()
    const seen = new Set()
    choices = []
    for (const model of modelsData) {
      const id = model.id
      if (!id || seen.has(id) || model.region === 'pool' || id.startsWith('pool/')) continue
      seen.add(id)
      const source = sourceName(model)
      sources.add(source)
      const name = model.display_name || id
      choices.push({id, name, source, index:[name,id,source,model.raw_id,vendorOf(model),model.account_name].join(' ')})
    }
    const prev = $('picker-source').value
    $('picker-source').innerHTML = option('', '全部来源') + [...sources].map(s => option(s,s)).join('')
    if (sources.has(prev)) $('picker-source').value = prev
    renderList()
  }
  function available () {
    const members = new Set(existing())
    return filtered.filter(row => !members.has(row.id) && !picked.has(row.id))
  }
  function updateCount () {
    const count = picked.size
    const base = existing().length
    $('picker-count').textContent = `${filtered.length} 条线路`
    $('picker-status').textContent = (base ? `组内 ${base} · ` : '') + `已选 ${count} 项`
    $('picker-clear').disabled = !count
    $('picker-all').disabled = !available().length
    $('picker-submit').textContent = creating() ? (count ? `创建并加入 ${count} 项` : '创建空分组') : (count ? `添加 ${count} 个模型` : '添加模型')
    $('picker-submit').disabled = !creating() && !count
  }
  function renderList () {
    const members = new Set(existing())
    const source = $('picker-source').value
    filtered = choices.filter(row => (!source || source === row.source) && matches(row.index, query.value) &&
      (!$('picker-only').checked || picked.has(row.id)))
    $('picker-list').innerHTML = filtered.map(({id,name,source}) => {
      const added = members.has(id)
      return `<label class="picker-row"><input type="checkbox" value="${esc(id)}" ${added ? 'checked disabled' : picked.has(id) ? 'checked' : ''}>
        <span class="pool-model-info"><strong>${esc(name)}</strong><small>${esc(id)}</small></span>
        <span class="picker-origin">${added ? '已在组内' : esc(source)}</span></label>`
    }).join('') || '<div class="pool-blank">' + (!choices.length ? '没有可选模型，请先在「来源与账号」连接模型。' :
      $('picker-only').checked && !picked.size ? '暂无已选项，取消「只看已选」可继续选择。' : '没有找到匹配的模型，试试更换关键词或来源。') + '</div>'
    updateCount()
  }
  function setTarget () {
    $('picker-new').hidden = !creating()
    $('picker-title').textContent = creating() ? '新建分组' : '添加模型'
    error('')
    renderList()
  }
  function open (id, model) {
    if (!poolReady || saving || dialog.open) return
    $('picker-form').reset()
    error('')
    picked.clear()
    const list = displayedGroups()
    creatingPolicy = defaults
    $('picker-policy-summary').textContent = policySummary(creatingPolicy)
    target.innerHTML = list.map(g => option(g.id,g.name + (g.id ? ' · pool/' + g.id : '') + '（' + g.models.length + '）')).join('') +
      option('@new','＋ 新建分组')
    if (model) {
      const first = list.find(g => !g.models.includes(model))
      id = first?.id ?? '@new'
      picked.add(model)
    }
    target.value = id
    target.dataset.previous = id
    $('picker-target-row').hidden = id === '@new' && !model
    let serial = 1
    while (current('group-' + serial)) serial++
    $('picker-id').value = 'group-' + serial
    $('picker-source').value = ''
    indexChoices()
    $('picker-new').hidden = !creating()
    $('picker-title').textContent = creating() ? '新建分组' : '添加模型'
    dialog.showModal()
    $('picker-list').scrollTop = 0
    if (model) $('picker-list').querySelector('input:checked:not(:disabled)')?.scrollIntoView({block:'nearest'})
    if (creating()) $('picker-name').focus()
    else query.focus()
  }
  target.onchange = () => {
    const remaining = [...picked].filter(id => !existing().includes(id))
    if (picked.size && !remaining.length) {
      target.value = target.dataset.previous
      return error('所选模型都已在目标分组中，请选择其他分组。')
    }
    target.dataset.previous = target.value
    for (const id of existing()) picked.delete(id)
    setTarget()
  }
  dialog.addEventListener('cancel', e => { if (saving) e.preventDefault() })
  $('picker-close').onclick = $('picker-cancel').onclick = () => dialog.close()
  query.oninput = $('picker-source').onchange = $('picker-only').onchange = e => {
    if (e.target === $('picker-only') && e.target.checked) {
      query.value = ''
      $('picker-source').value = ''
    }
    $('picker-list').scrollTop = 0
    renderList()
  }
  query.onkeydown = e => {
    if (e.isComposing || e.key !== 'Enter') return
    e.preventDefault()
    const box = $('picker-list').querySelector('input:enabled:not(:checked)')
    if (box) { box.click(); query.select() }
  }
  $('picker-list').onchange = e => {
    if (e.target.checked) picked.add(e.target.value)
    else picked.delete(e.target.value)
    if ($('picker-only').checked) renderList()
    else updateCount()
  }
  $('picker-clear').onclick = () => { picked.clear(); $('picker-only').checked = false; renderList() }
  $('picker-all').onclick = () => {
    available().forEach(row => picked.add(row.id))
    renderList()
  }
  $('picker-form').onsubmit = e => {
    e.preventDefault()
    if (saving) return
    const id = creating() ? $('picker-id').value.trim().toLowerCase() : target.value
    const name = creating() ? $('picker-name').value.trim() : current(id).name
    if (!name) { $('picker-name').focus(); return error('请填写分组名称。') }
    if (creating()) {
      if (!/^[a-z][a-z0-9-]{1,31}$/.test(id) || id === 'auto' || current(id)) {
        $('picker-id').focus()
        return error('请使用未占用的调用 ID，以字母开头，共 2–32 位，不能使用 auto。')
      }
    } else if (!picked.size) return
    const known = new Set(choices.map(m => m.id))
    if ([...picked].some(key => !known.has(key))) return error('模型目录已变化，请清空后重新选择。')
    const adding = creating()
    save(draft => {
      if (adding) draft.groups.push({id,name,models:[...picked],failover:creatingPolicy})
      else memberIds(draft,id).push(...picked)
    }, adding ? `已创建「${name}」，共 ${picked.size} 个模型` : `已将 ${picked.size} 个模型加入「${name}」`, id)
  }

  // Dragging a group changes only the local index. Member order is part of the saved route.
  const board = $('pool')
  const rowOf = node => node.closest('[data-group-row],[data-member-row]')
  function canMove (from, to) {
    if (!to || from === to || from.parentElement !== to.parentElement) return false
    if (from.hasAttribute('data-member-row')) return true
    return preferences.pins.includes(from.dataset.groupRow) === preferences.pins.includes(to.dataset.groupRow)
  }
  async function moveRow (from, to, keyboard = false) {
    if (saving || !canMove(from, to)) return
    let moved
    if (from.hasAttribute('data-group-row')) {
      const ids = displayedGroups().map(group => group.id)
      const start = ids.indexOf(from.dataset.groupRow), end = ids.indexOf(to.dataset.groupRow)
      ids.splice(end, 0, ...ids.splice(start, 1))
      preferences.order = ids
      preferences.sort = sort.value = 'manual'
      storeIndex()
      renderIndex()
      moved = [...$('pool-index-list').children].find(row => row.dataset.groupRow === from.dataset.groupRow)
    } else {
      const start = Number(from.dataset.memberRow), end = Number(to.dataset.memberRow)
      const group = active
      const member = current(group).models[start]
      await save(draft => {
        const ids = memberIds(draft, group)
        ids.splice(end, 0, ...ids.splice(start, 1))
      }, '已调整模型顺序')
      const position = current(group).models.indexOf(member)
      moved = board.querySelector(`[data-member-row="${position}"]`)
    }
    if (keyboard) moved?.querySelector('.pool-grip').focus({preventScroll:true})
    moved?.scrollIntoView({block:'nearest', inline:'nearest'})
  }
  function clearDrag () {
    dragging?.classList.remove('pool-dragging')
    board.querySelector('[data-drop]')?.removeAttribute('data-drop')
    dragging = null
  }
  board.addEventListener('dragstart', event => {
    if (saving || !event.target.matches('.pool-grip')) return
    dragging = rowOf(event.target)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-privateserve-row', 'move')
    event.dataTransfer.setDragImage(dragging, 14, dragging.offsetHeight / 2)
    const origin = dragging
    requestAnimationFrame(() => { if (dragging === origin) origin.classList.add('pool-dragging') })
  })
  board.addEventListener('dragover', event => {
    if (!dragging) return
    const to = rowOf(event.target)
    board.querySelector('[data-drop]')?.removeAttribute('data-drop')
    if (!canMove(dragging, to)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    to.dataset.drop = dragging.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING ? 'after' : 'before'
  })
  board.addEventListener('dragleave', event => {
    if (dragging && !board.contains(event.relatedTarget)) board.querySelector('[data-drop]')?.removeAttribute('data-drop')
  })
  board.addEventListener('drop', event => {
    if (!dragging) return
    event.preventDefault()
    const from = dragging
    clearDrag()
    moveRow(from, rowOf(event.target))
  })
  board.addEventListener('dragend', clearDrag)
  board.addEventListener('keydown', event => {
    if (!event.target.matches('.pool-grip') || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) return
    event.preventDefault()
    const from = rowOf(event.target)
    moveRow(from, ['ArrowDown','ArrowRight'].includes(event.key) ? from.nextElementSibling : from.previousElementSibling, true)
  })

  $('pool-create').onclick = () => open('@new')
  indexSearch.oninput = renderIndex
  $('pool-index-list').onclick = e => {
    if (e.target.closest('.pool-pin')) {
      const id = e.target.closest('[data-group-row]').dataset.groupRow
      const pinned = preferences.pins.includes(id)
      preferences.pins = pinned ? preferences.pins.filter(key => key !== id) : [...preferences.pins, id]
      storeIndex()
      renderIndex()
      const row = [...$('pool-index-list').children].find(row => row.dataset.groupRow === id)
      row?.querySelector('.pool-pin').focus({preventScroll:true})
      row?.scrollIntoView({block:'nearest',inline:'nearest'})
      return
    }
    const item = e.target.closest('[data-pool-id]')
    if (!item) return
    active = item.dataset.poolId
    renderIndex()
    renderMembers()
  }
  $('source-pool-adaptive').onchange = e => save(draft => { draft.adaptive = e.target.checked }, '已更新可用性设置')
  $('source-pool-strategy').onchange = e => save(draft => { draft.strategy = e.target.value }, '已更新调用顺序')
  $('pool-members').onclick = async e => {
    const button = e.target.closest('[data-action]')
    if (!button || saving) return
    const {action,index} = button.dataset
    const {name,id} = current(active)
    if (action === 'add') return open(id)
    if (action === 'policy') return editPolicy()
    if (action === 'copy') return copyText('pool/' + id,'分组模型 ID 已复制')
    if (action === 'rename') {
      const next = (await editValue('分组名称', name))?.trim()
      if (next && next !== name) save(draft => { draft.groups.find(g => g.id === id).name = next }, '分组名称已更新')
    } else if (action === 'delete') {
      if (await ask('删除模型分组？','删除「' + name + '」及其成员列表，原始模型仍然保留。','删除')) {
        save(draft => { draft.groups = draft.groups.filter(g => g.id !== id) }, '已删除分组', '')
      }
    } else {
      save(draft => {
        const ids = memberIds(draft,id)
        const i = Number(index)
        if (action === 'remove') ids.splice(i,1)
        else {
          const j = i + (action === 'up' ? -1 : 1)
          ;[ids[i],ids[j]] = [ids[j],ids[i]]
        }
      }, action === 'remove' ? '已从分组移除模型' : '已调整模型顺序')
    }
  }
  return {load,render,openFromMarket: model => open('',model)}
}
