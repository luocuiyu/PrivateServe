// Timers belong to an individual message. Time in the tray, behind a modal,
// under the pointer or with keyboard focus does not count as reading time.
const feedbackUI = (() => {
  const stack = document.getElementById('feedback-stack')
  const prompt = document.getElementById('update-prompt')
  const confirmDialog = document.getElementById('confirm-dialog')
  const clocks = new Map()
  const dismissed = new Set()
  let updateVersion = '', confirming = false

  function sync () {
    const paused = document.hidden || !!document.querySelector('dialog[open]')
    for (const [node, clock] of clocks) {
      const hold = paused || node.matches(':hover, :focus-within')
      if (hold && clock.timer) {
        clearTimeout(clock.timer)
        clock.timer = 0
        clock.left -= performance.now() - clock.start
      } else if (!hold && !clock.timer) {
        clock.start = performance.now()
        clock.timer = setTimeout(clock.close, Math.max(0, clock.left))
      }
    }
  }

  function stop (node) {
    clearTimeout(clocks.get(node)?.timer)
    clocks.delete(node)
  }

  function schedule (node, duration, close) {
    stop(node)
    clocks.set(node, { left: duration, close })
    sync()
  }

  function observe (node) {
    for (const type of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
      node.addEventListener(type, () => queueMicrotask(sync))
    }
  }

  function remove (node) {
    if (!clocks.has(node)) return
    stop(node)
    node.inert = true
    node.classList.add('leaving')
    Promise.allSettled(node.getAnimations().map(animation => animation.finished))
      .then(() => node.remove())
  }

  function notify (message, error = false) {
    const text = String(message || (error ? '操作未完成，请重试' : '已完成'))
    const tone = error ? 'error' : 'status'
    const visible = [...stack.children].filter(n => clocks.has(n))
    let node = visible.find(n => n.dataset.tone === tone && n.querySelector('span').textContent === text)
    if (!node) {
      if (visible.length >= 3) remove(visible.find(n => n.dataset.tone === 'status') || visible[0])
      node = document.createElement('div')
      node.className = 'feedback-item'
      node.dataset.tone = tone
      node.innerHTML = '<i aria-hidden="true"></i><span></span><button type="button" aria-label="关闭提示">×</button>'
      node.querySelector('span').setAttribute('role', error ? 'alert' : 'status')
      node.querySelector('button').onclick = () => remove(node)
      observe(node)
      stack.append(node)
      node.querySelector('span').textContent = text
    }
    schedule(node, Math.min(15000, Math.max(error ? 8500 : 2800, text.length * 125)), () => remove(node))
  }

  function hideUpdate (remember = true) {
    if (remember && updateVersion) dismissed.add(updateVersion)
    stop(prompt)
    prompt.hidden = true
    updateVersion = ''
  }

  function showUpdate (version) {
    if (!version || dismissed.has(version) || updateVersion === version) return
    updateVersion = version
    document.getElementById('update-prompt-version').textContent = 'PrivateServe ' + version
    prompt.hidden = false
    schedule(prompt, 12000, () => hideUpdate())
  }

  function ask (title, detail, action = '移除', destructive = true) {
    if (confirming || document.querySelector('dialog[open]')) return Promise.resolve(false)
    confirming = true
    document.getElementById('confirm-title').textContent = title
    document.getElementById('confirm-detail').textContent = detail
    const proceed = document.getElementById('confirm-action')
    proceed.textContent = action
    proceed.classList.toggle('destructive', destructive)
    confirmDialog.returnValue = 'cancel'
    return new Promise(resolve => {
      confirmDialog.addEventListener('close', () => {
        confirming = false
        resolve(confirmDialog.returnValue === 'accept')
      }, { once: true })
      confirmDialog.showModal()
    })
  }

  // One operation per control or logical group, including Enter on a form.
  const pending = new Set()
  async function run (button, task, group = button) {
    if (!button || pending.has(group) || button.disabled) return
    pending.add(group)
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    try { return await task() }
    catch (error) { notify(error.message, true) }
    finally {
      pending.delete(group)
      button.removeAttribute('aria-busy')
      button.disabled = false
    }
  }

  observe(prompt)
  document.addEventListener('visibilitychange', sync)
  const modals = new MutationObserver(sync)
  for (const dialog of document.querySelectorAll('dialog')) modals.observe(dialog, { attributes: true, attributeFilter: ['open'] })
  addEventListener('hashchange', () => {
    // Completed actions from the previous page can cover the next page's controls.
    for (const item of stack.querySelectorAll('[data-tone="status"]')) remove(item)
    for (const menu of document.querySelectorAll('.account-menu:popover-open')) menu.hidePopover()
    for (const dialog of document.querySelectorAll('dialog[open]:not(#key-dialog)')) dialog.close('cancel')
    if (!prompt.hidden) hideUpdate()
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.querySelector('dialog[open], .account-menu:popover-open') && !prompt.hidden) {
      hideUpdate()
    }
  })
  return { notify, ask, run, showUpdate, hideUpdate }
})()
