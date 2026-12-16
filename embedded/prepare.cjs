// Run against a fresh, pinned checkout. Fail if upstream host hooks have moved.
const fs = require('node:fs')
const path = require('node:path')
const {execFileSync} = require('node:child_process')
const root = path.resolve(process.argv[2])
const revision = '9b6e62e8c4303783a14e6961db6cb5cda53471d7'
if (execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim() !== revision)
  throw Error('Expected CC Switch v4.0.56 at '+revision)
function modify(file, fn) {
  const dest = path.join(root, file)
  const text = fs.readFileSync(dest,'utf8').replace(/\r\n/g,'\n')
  const result = fn(text)
  if (text === result) throw Error('Upstream hook missing in '+file)
  fs.writeFileSync(dest,result)
}
function cut(s, a, b, insert='') {
  const i = s.indexOf(a)
  const j = s.indexOf(b,i+1)
  if (i < 0 || j < 0) throw Error('Upstream hook missing: '+a+' / '+b)
  return s.slice(0,i)+insert+s.slice(j)
}
fs.copyFileSync(path.join(__dirname,'panel.rs'),path.join(root,'src-tauri/src/private_serve.rs'))
modify('src-tauri/tauri.conf.json', text => {
  const config = JSON.parse(text)
  Object.assign(config.app.windows[0], {
    decorations:false, shadow:false, skipTaskbar:true, visible:false,
    minWidth:1, minHeight:1, resizable:false, maximizable:false, minimizable:false
  })
  return JSON.stringify(config,null,2)
})
modify('src-tauri/src/lib.rs', s => {
  s = cut(s,'    #[cfg(target_os = "windows")]\n    {\n        let startup_page_handled', '    let window_state =')
  s = cut(s,'            // 构建托盘：','            crate::services::auto_sync::start_worker')
  s = cut(s,'            // 静默启动：根据设置决定是否显示主窗口','            Ok(())\n        })\n        .invoke_handler')
  s = cut(s,'                    // 主窗口默认 visible:false','                    return Ok(());')
  return s.replace('mod window_fit;', 'mod window_fit;\nmod private_serve;')
    .replace('.with_denylist(&[tray_panel::PANEL_LABEL])','.with_denylist(&[tray_panel::PANEL_LABEL, "main"])')
    .replace('.setup(|app| {', '.setup(|app| {\n            private_serve::attach(app.handle())?;')
    .replace('tray::reveal_main_window(&window, "single-instance");','let _ = window;')
})
modify('src/App.tsx', s => s.replace('value={useAppWindowControls ? <WindowControls /> : null}', 'value={null}'))
modify('src/main.tsx', s => s + '\n// Electron owns title bar dragging and maximizing.\n' +
  'document.addEventListener("mousedown", e => { if (e.target instanceof Element && e.target.hasAttribute("data-tauri-drag-region")) e.target.removeAttribute("data-tauri-drag-region") },true)\n')
