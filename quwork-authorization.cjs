const { ipcRenderer } = require('electron')

window.addEventListener('DOMContentLoaded', () => {
  const finish = document.getElementById('finish')
  const cancel = document.getElementById('cancel')
  const hint = document.getElementById('hint')
  const instructions = hint.textContent
  finish.onclick = () => ipcRenderer.send('quwork:finish')
  cancel.onclick = () => ipcRenderer.send('quwork:cancel')
  ipcRenderer.on('quwork:busy', (_event, busy) => {
    finish.disabled = cancel.disabled = busy
    finish.querySelector('span').textContent = busy ? '授权中…' : '完成授权'
    hint.textContent = busy ? '请在确认窗口核对授权，保存后将自动关闭。' : instructions
  })
})
