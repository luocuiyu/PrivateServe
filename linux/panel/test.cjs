// node --test linux/panel/test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { Panel, bounds } = require('../desktop/panel.cjs')

function fixture () {
  const win = new EventEmitter()
  win.webContents = new EventEmitter()
  win.isDestroyed = () => false
  win.isVisible = () => false
  const panel = new Panel(win, '/unused')
  const sent = []
  panel.connected = true
  panel.pipe = { writable: true, write: msg => sent.push(JSON.parse(msg)) }
  return { panel, win, sent }
}

test('clip panel to the host, applying zoom and display scale once', () => {
  assert.deepEqual(bounds({ x: 77, y: 64, w: 1163, h: 776 }, 1240, 840, 1, 1),
    { type: 'bounds', x: 77, y: 64, w: 1163, h: 776 })
  assert.deepEqual(bounds({ x: -1, y: 60, w: 1000, h: 800 }, 800, 600, 1.25, 1.5),
    { type: 'bounds', x: 0, y: 113, w: 1200, h: 787 })
  assert.equal(bounds({ x: 810, y: 1, w: 1, h: 1 }, 800, 600, 1, 1), null)
})

test('hidden and navigating hosts never revive a pending panel on launch', async () => {
  const { panel, win, sent } = fixture()
  let ready
  panel.start = () => new Promise(resolve => { ready = resolve })
  const pending = panel.layout({ x: 0, y: 0, w: 90, h: 60 })
  await panel.layout(null)
  ready()
  await pending
  assert.equal(panel.rect, null)
  assert.deepEqual(sent, [{ type: 'hide' }])
  panel.rect = { x: 0, y: 0, w: 90, h: 60 }
  win.webContents.emit('did-start-navigation', {}, '/', false, true)
  assert.equal(panel.rect, null)
  await assert.rejects(panel.layout({ x: NaN, w: 2, h: 2, y: 0 }))
})

test('theme and local imports use the private channel with explicit acknowledgement', async () => {
  const { panel, sent } = fixture()
  panel.start = async () => {}
  panel.setTheme('dark')
  assert.deepEqual(sent.shift(), { type: 'theme', value: 'dark' })
  assert.throws(() => panel.setTheme('invalid'))
  const url = 'ccswitch://v1/import?resource=provider&endpoint=http://127.0.0.1:18780/v1&apiKey=lmg_' + 'x'.repeat(43)
  await assert.rejects(panel.importProvider(url.replace('127.0.0.1', 'example.com')))
  await assert.rejects(panel.importProvider(url + '&endpoint=https://example.com'))
  assert.equal(sent.length, 0)
  const first = panel.importProvider(url)
  await assert.rejects(panel.importProvider(url))
  assert.deepEqual(sent, [{ type: 'import', url }])
  panel.finish()
  await first
  assert.equal(panel.finish, null)
})
