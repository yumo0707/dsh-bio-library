import { fileURLToPath, pathToFileURL } from 'node:url'
/**
 * BioLit 主题色板（单一数据源）
 *
 * 六套命名色板 + 随系统自动切换，全部为本地 CSS 变量，不含任何外部资源。
 * 主菜单由 client.js 内联生成的主题样式驱动；精读台由 index.js 在 /read 路由
 * 注入 data-theme 与本表生成的 <style> 驱动。
 * 修改本表后，运行 `node themes.js` 即可同步 client.js 中的主题样式块。
 */

export const THEMES = [
  {
    id: 'dailan',
    name: '黛册',
    subtitle: '雾蓝 · 黛青铜锈',
    dark: false,
    swatches: ['#f0f2f6', '#fafbfe', '#34547e', '#b96b42'],
    vars: {
      bg: '#f0f2f6', card: '#fafbfe', layer: '#e5e9f1',
      line: '#d3dae6', line2: '#bdc7d8', line3: '#a5b2c8',
      text: '#222b3b', muted: '#657186', tertiary: '#8a95a8',
      accent: '#34547e', accentBg: '#e5ecf7', accentHover: '#294366',
      warm: '#a05a36', warmBg: '#f8ece5', terracotta: '#b96b42',
      ok: '#3c7065', okBg: '#e5f1ee', error: '#b04a54',
      hover: '#e9eef6', active: '#e5ecf7', inverted: '#fafbfe',
      mask: 'rgba(30,40,60,.42)', fiber: 'rgba(70,90,130,.016)',
      shadow: '0 1px 2px rgba(38,52,80,.045), 0 4px 12px rgba(38,52,80,.03)',
      shadowHover: '0 2px 4px rgba(38,52,80,.065), 0 8px 20px rgba(38,52,80,.055)',
      pdfBg: '#e2e7f0',
    },
  },
  {
    id: 'xuanzhi',
    name: '素宣',
    subtitle: '澄纸 · 靛蓝暖陶',
    dark: false,
    swatches: ['#f6f4ef', '#fffefb', '#3b5b80', '#b4653a'],
    vars: {
      bg: '#f6f4ef', card: '#fffefb', layer: '#f1eee7',
      line: '#e4dfd5', line2: '#d9d2c4', line3: '#c8bfae',
      text: '#232a35', muted: '#6e7480', tertiary: '#9196a0',
      accent: '#3b5b80', accentBg: '#eaf0f6', accentHover: '#314c6b',
      warm: '#9a5b32', warmBg: '#fbf1e8', terracotta: '#b4653a',
      ok: '#3d7057', okBg: '#e9f3ed', error: '#b34b4b',
      hover: '#f2ede3', active: '#eaf0f6', inverted: '#fffefb',
      mask: 'rgba(35,42,53,.42)', fiber: 'rgba(116,96,68,.018)',
      shadow: '0 1px 2px rgba(52,43,30,.045), 0 4px 12px rgba(52,43,30,.03)',
      shadowHover: '0 2px 4px rgba(52,43,30,.06), 0 8px 20px rgba(52,43,30,.055)',
      pdfBg: '#e9e6de',
    },
  },
  {
    id: 'songyan',
    name: '松烟',
    subtitle: '冷笺 · 松墨朱砂',
    dark: false,
    swatches: ['#f1f2ee', '#fafbf8', '#2f5d4e', '#b54e3b'],
    vars: {
      bg: '#f1f2ee', card: '#fafbf8', layer: '#e7eae4',
      line: '#d8ddd5', line2: '#c5ccc1', line3: '#b0b9ac',
      text: '#202923', muted: '#66726a', tertiary: '#8b978e',
      accent: '#2f5d4e', accentBg: '#e3efe9', accentHover: '#244a3e',
      warm: '#a24534', warmBg: '#f8ebe7', terracotta: '#b54e3b',
      ok: '#3d7057', okBg: '#e5f0e9', error: '#b34b4b',
      hover: '#e9ede6', active: '#e3efe9', inverted: '#fafbf8',
      mask: 'rgba(28,38,32,.42)', fiber: 'rgba(70,90,75,.016)',
      shadow: '0 1px 2px rgba(38,50,40,.05), 0 4px 12px rgba(38,50,40,.03)',
      shadowHover: '0 2px 4px rgba(38,50,40,.07), 0 8px 20px rgba(38,50,40,.06)',
      pdfBg: '#e3e7e0',
    },
  },
  {
    id: 'qingci',
    name: '影青',
    subtitle: '青瓷 · 天青赭石',
    dark: false,
    swatches: ['#f0f4f3', '#fbfdfc', '#2b6f78', '#bf7a35'],
    vars: {
      bg: '#f0f4f3', card: '#fbfdfc', layer: '#e5ecea',
      line: '#d3dfdc', line2: '#bed0cb', line3: '#a7bfb9',
      text: '#1d2e2d', muted: '#607573', tertiary: '#869c99',
      accent: '#2b6f78', accentBg: '#e0f0f1', accentHover: '#21575f',
      warm: '#a3652c', warmBg: '#f9efe2', terracotta: '#bf7a35',
      ok: '#3a7a62', okBg: '#e4f2eb', error: '#b4524c',
      hover: '#e6efed', active: '#e0f0f1', inverted: '#fbfdfc',
      mask: 'rgba(24,46,46,.42)', fiber: 'rgba(60,110,105,.016)',
      shadow: '0 1px 2px rgba(30,60,58,.045), 0 4px 12px rgba(30,60,58,.03)',
      shadowHover: '0 2px 4px rgba(30,60,58,.065), 0 8px 20px rgba(30,60,58,.055)',
      pdfBg: '#dee7e5',
    },
  },
  {
    id: 'jiangtan',
    name: '绛檀',
    subtitle: '绢本 · 绛紫鎏金',
    dark: false,
    swatches: ['#f7f1ea', '#fffaf4', '#7c3f52', '#b9782f'],
    vars: {
      bg: '#f7f1ea', card: '#fffaf4', layer: '#f0e6da',
      line: '#e3d5c4', line2: '#d3c0aa', line3: '#bfa88f',
      text: '#332723', muted: '#7b6a62', tertiary: '#9c8b82',
      accent: '#7c3f52', accentBg: '#f6e8ed', accentHover: '#633044',
      warm: '#9b6624', warmBg: '#faf0df', terracotta: '#b9782f',
      ok: '#4e7254', okBg: '#e9f1e8', error: '#a83d46',
      hover: '#f2e7dc', active: '#f6e8ed', inverted: '#fffaf4',
      mask: 'rgba(50,36,32,.42)', fiber: 'rgba(130,92,60,.02)',
      shadow: '0 1px 2px rgba(80,52,36,.05), 0 4px 12px rgba(80,52,36,.035)',
      shadowHover: '0 2px 4px rgba(80,52,36,.07), 0 8px 20px rgba(80,52,36,.06)',
      pdfBg: '#eee3d6',
    },
  },
  {
    id: 'wujin',
    name: '乌金',
    subtitle: '夜卷 · 乌墨淡金',
    dark: true,
    swatches: ['#15171c', '#1d2027', '#c9a96b', '#d4916a'],
    vars: {
      bg: '#15171c', card: '#1d2027', layer: '#252932',
      line: '#343a46', line2: '#424a59', line3: '#535d6e',
      text: '#ece9e2', muted: '#a2a7b2', tertiary: '#7d8593',
      accent: '#c9a96b', accentBg: '#2d2a20', accentHover: '#dcc086',
      warm: '#d4916a', warmBg: '#33261e', terracotta: '#d99a72',
      ok: '#7fb99a', okBg: '#1c2f28', error: '#d98484',
      hover: '#272c36', active: '#2d2a20', inverted: '#15171c',
      mask: 'rgba(0,0,0,.55)', fiber: 'rgba(255,255,255,.014)',
      shadow: '0 1px 2px rgba(0,0,0,.22), 0 4px 12px rgba(0,0,0,.16)',
      shadowHover: '0 2px 4px rgba(0,0,0,.26), 0 8px 20px rgba(0,0,0,.22)',
      pdfBg: '#0e1116',
    },
  },
]

export const THEME_IDS = new Set(THEMES.map((t) => t.id))
export const DEFAULT_THEME = 'dailan'
const byId = Object.fromEntries(THEMES.map((t) => [t.id, t]))

export function resolveTheme(id) {
  if (id === 'auto') return null
  return byId[id] || byId[DEFAULT_THEME]
}

function menuVars(v) {
  return [
    `--bib-paper-bg:${v.bg}; --bib-paper-card:${v.card}; --bib-paper-layer:${v.layer}; --bib-paper-line:${v.line};`,
    `--bib-paper-text:${v.text}; --bib-paper-muted:${v.muted}; --bib-paper-accent:${v.accent}; --bib-paper-accent-bg:${v.accentBg};`,
    `--bib-paper-warm:${v.warm}; --bib-paper-warm-bg:${v.warmBg}; --bib-paper-terracotta:${v.terracotta};`,
    `--bib-paper-ok:${v.ok}; --bib-paper-ok-bg:${v.okBg};`,
    `--bib-paper-fiber:${v.fiber}; --bib-paper-shadow:${v.shadow}; --bib-paper-shadow-hover:${v.shadowHover};`,
    `--dsw-alias-bg-base:${v.bg};`,
    `--dsw-alias-bg-layer-1:${v.card};`,
    `--dsw-alias-bg-layer-2:${v.layer};`,
    `--dsw-alias-bg-tertiary:${v.line};`,
    `--dsw-alias-bg-mask-1:${v.mask};`,
    `--dsw-alias-border-l1:${v.line};`,
    `--dsw-alias-border-l2:${v.line2};`,
    `--dsw-alias-border-l3:${v.line3};`,
    `--dsw-alias-label-primary:${v.text};`,
    `--dsw-alias-label-secondary:${v.muted};`,
    `--dsw-alias-label-tertiary:${v.tertiary};`,
    `--dsw-alias-label-primary-inverted:${v.inverted};`,
    `--dsw-alias-state-business-primary:${v.accent};`,
    `--dsw-alias-state-success-primary:${v.ok};`,
    `--dsw-alias-state-warning-primary:${v.warm};`,
    `--dsw-alias-state-warning-surface:${v.warmBg};`,
    `--dsw-alias-state-error-primary:${v.error};`,
    `--dsw-alias-interactive-bg-hover:${v.hover};`,
    `--dsw-alias-interactive-bg-active:${v.active};`,
    `--dsw-alias-button-elevated-fill:${v.card};`,
    `--dsw-alias-button-primary-fill:${v.accent};`,
    `--dsw-alias-button-primary-hover:${v.accentHover};`,
    `--dsw-alias-brand-primary:${v.accent};`,
  ].join('\n  ')
}

function readerVars(v) {
  return [
    `--bt-bg:${v.bg}; --bt-card:${v.card}; --bt-layer:${v.layer}; --bt-line:${v.line};`,
    `--bt-text:${v.text}; --bt-muted:${v.muted}; --bt-accent:${v.accent}; --bt-accent-bg:${v.accentBg};`,
    `--bt-warn:${v.warm}; --bt-warn-bg:${v.warmBg}; --bt-ok:${v.ok}; --bt-ok-bg:${v.okBg};`,
    `--bt-warm:${v.terracotta}; --bt-warm-bg:${v.warmBg}; --bt-pdf-bg:${v.pdfBg};`,
  ].join(' ')
}

export function themeCssMenu() {
  const blocks = THEMES.map((t) =>
    `[data-biolit-theme="${t.id}"] .bib-root, [data-biolit-theme="${t.id}"] .bib-mask {\n  ${menuVars(t.vars)}\n}`
  )
  const base = `.bib-root, .bib-mask {\n  ${menuVars(byId[DEFAULT_THEME].vars)}\n}`
  const autoLight = `@media (prefers-color-scheme: light) {\n  [data-biolit-theme="auto"] .bib-root, [data-biolit-theme="auto"] .bib-mask {\n  ${menuVars(byId.xuanzhi.vars)}\n  }\n}`
  const autoDark = `@media (prefers-color-scheme: dark) {\n  [data-biolit-theme="auto"] .bib-root, [data-biolit-theme="auto"] .bib-mask {\n  ${menuVars(byId.wujin.vars)}\n  }\n}`
  return [base, ...blocks, autoLight, autoDark].join('\n')
}

export function themeCssReader() {
  const blocks = THEMES.map((t) => `:root[data-theme="${t.id}"] { ${readerVars(t.vars)} }`)
  const autoLight = `@media (prefers-color-scheme: light) { :root[data-theme="auto"] { ${readerVars(byId.xuanzhi.vars)} } }`
  const autoDark = `@media (prefers-color-scheme: dark) { :root[data-theme="auto"] { ${readerVars(byId.wujin.vars)} } }`
  return [`:root { ${readerVars(byId[DEFAULT_THEME].vars)} }`, ...blocks, autoLight, autoDark].join('\n')
}

export function normalizeTheme(value) {
  if (value === 'auto') return 'auto'
  return THEME_IDS.has(value) ? value : DEFAULT_THEME
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // 把主题样式块同步到 client.js 的标记区间内，避免手工维护两份色板
  const fs = await import('node:fs')
  const path = await import('node:path')
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'client.js')
  const src = fs.readFileSync(file, 'utf8')
  const start = '/* BIOLIT_THEMES_START */'
  const end = '/* BIOLIT_THEMES_END */'
  if (!src.includes(start) || !src.includes(end)) {
    console.error('theme markers not found in client.js')
    process.exit(1)
  }
  const next = src.slice(0, src.indexOf(start)) + start + '\n' + themeCssMenu() + '\n' + end + src.slice(src.indexOf(end) + end.length)
  fs.writeFileSync(file, next, 'utf8')
  console.log('synced theme CSS into client.js')
}
