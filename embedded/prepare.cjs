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
fs.copyFileSync(path.join(__dirname,'use-host-theme.ts'),path.join(root,'src/components/use-host-theme.ts'))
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
  if (!s.includes('commands::set_window_theme,')) throw Error('Missing CC Switch theme command')
  return s.replace('mod window_fit;', 'mod window_fit;\nmod private_serve;')
    .replace('commands::set_window_theme,', 'commands::set_window_theme,\n            private_serve::private_serve_theme,')
    .replace('.with_denylist(&[tray_panel::PANEL_LABEL])','.with_denylist(&[tray_panel::PANEL_LABEL, "main"])')
    .replace('.setup(|app| {', '.setup(|app| {\n            private_serve::attach(app.handle())?;')
    .replace('tray::reveal_main_window(&window, "single-instance");','let _ = window;')
})
// Embedded appearance is owned by the host. Avoid reading or overwriting
// the standalone application's localStorage, including before React mounts.
modify('src/index.html', s => cut(s, '    <script>(function(){try{var t=localStorage.getItem("cc-switch-theme")', '  </head>'))
modify('src/components/theme-provider.tsx', s => {
  s = cut(s, '  defaultTheme = "system",', '}: ThemeProviderProps) {')
  s = cut(s, '  const getInitialTheme =', '    const isDark =',
    '  const theme = useHostTheme();\n\n  React.useLayoutEffect(() => {\n')
  s = cut(s, '      setTheme: (nextTheme: Theme)', '    }),')
  return s.replace('  useState,\n', '').replace('  setTheme: (theme: Theme) => void;\n', '')
    .replace('type Theme =', 'import { useHostTheme } from "./use-host-theme";\n\ntype Theme =')
})
modify('src/components/settings/sections/GeneralSection.tsx', s => {
  s = cut(s, '            label={t("settings.theme")}', '          <SettingsRow\n            label={t("settings.general.quotaDisplay")}',
    '            label={t("settings.theme")}\n' +
    '            control={<span>PrivateServe · {t(theme === "dark" ? "settings.themeDark" : theme === "light" ? "settings.themeLight" : "settings.themeSystem")}</span>}\n' +
    '          />\n')
  return s.replace('ChevronRight, Monitor, Moon, Sun', 'ChevronRight').replace('{ theme, setTheme }', '{ theme }')
})
modify('src/App.tsx', s => s.replace('value={useAppWindowControls ? <WindowControls /> : null}', 'value={null}'))
modify('src/main.tsx', s => s + '\n// Electron owns title bar dragging and maximizing.\n' +
  'document.addEventListener("mousedown", e => { if (e.target instanceof Element && e.target.hasAttribute("data-tauri-drag-region")) e.target.removeAttribute("data-tauri-drag-region") },true)\n')
