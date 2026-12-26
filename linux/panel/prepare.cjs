// Run on the pinned CC Switch checkout after embedded/prepare.cjs. Keep the
// shared theme and import UI, replacing only the native host and window policy.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(process.argv[2])
function adapt(file, edits) {
  const dest = path.join(root, file)
  let source = fs.readFileSync(dest, 'utf8').replaceAll('\r\n', '\n')
  for (const [pattern, replacement] of edits) {
    if (!source.includes(pattern)) throw Error('Missing CC Switch hook: ' + pattern)
    source = source.replace(pattern, replacement)
  }
  fs.writeFileSync(dest, source)
}
function replaceSection(file, start, end, value = '') {
  const source = fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n')
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  if (from < 0 || to <= from) throw Error('Missing CC Switch section: ' + start)
  adapt(file, [[source.slice(from, to), value]])
}

const lib = 'src-tauri/src/lib.rs'
replaceSection(lib, '            // 注册 deep-link URL 处理器', '            crate::services::auto_sync::start_worker')
adapt(lib, [
  ['use tauri::tray::TrayIconBuilder;', ''],
  ['use tauri_plugin_deep_link::DeepLinkExt;', ''],
  ['builder = builder.plugin(linux_window_geometry::init());', ''],
  ['    #[cfg(target_os = "linux")]\n    linux_window_geometry::save(app_handle);', ''],
  ['crate::app_update::spawn_background_loop(app.handle().clone());', ''],
  ['private_serve::attach(app.handle())?;', ''],
  ['            Ok(())\n        })\n        .invoke_handler',
    '            private_serve::attach(app.handle())?;\n            Ok(())\n        })\n        .invoke_handler']
])
// PrivateServe handles window settings, updates and resizing. Keep CC's
// own terminal preferences, tool updates and explicit language selection.
replaceSection('src/App.tsx', '  useEffect(() => {\n    // settingsData 未加载时跳过',
  '  useEffect(() => {\n    const checkEnvOnStartup')
replaceSection('src/components/settings/sections/GeneralSection.tsx',
  '          <SettingsSwitchRow\n            label={t("settings.launchOnStartup")}',
  '          <SettingsRow\n            label={t("settings.terminal.title")}')
replaceSection('src/contexts/UpdateContext.tsx', '  // 应用启动时自动检查更新', '  // 后端手里有下好的包')
replaceSection('src/components/settings/AboutSection.tsx', '        <Button\n          type="button"\n          variant={hasUpdate',
  '      <div className="flex flex-wrap items-center gap-2 px-5 py-4">',
  '        <span className="text-fg-2">PrivateServe</span>\n      </div>\n')
replaceSection('src/i18n/index.ts', '  const navigatorLang =', '};\n\nconst initialLanguage', '  return "zh";\n')
adapt('src-tauri/tauri.conf.json', [['"resizable": false', '"resizable": true']])
fs.copyFileSync(path.join(__dirname, 'panel.rs'), path.join(root, 'src-tauri/src/private_serve.rs'))
