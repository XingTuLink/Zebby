#!/usr/bin/env node
/**
 * 裸色值静态扫描：除 styles/tokens.css（色板唯一来源）外，
 * 组件源码不允许出现 hex/rgb/hsl 字面量与 Tailwind 调色板具名色工具类，
 * 颜色一律走 tokens.css 定义的语义变量（bg-surface / text-danger 等）。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const srcDir = join(root, 'src')
const ALLOW = ['tokens.css']
const EXT = new Set(['.ts', '.tsx', '.css', '.js', '.jsx', '.html'])

const palette =
  'white|black|slate|gray|grey|zinc|neutral|stone|red|orange|amber|yellow|lime|' +
  'green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const prefixes =
  'bg|text|border|ring|divide|from|via|to|fill|stroke|outline|caret|accent|decoration'
const patterns = [
  [/#[0-9a-fA-F]{3,8}\b/, 'hex 字面量'],
  [/\brgba?\s*\(/, 'rgb() 字面量'],
  [/\bhsla?\s*\(/, 'hsl() 字面量'],
  [new RegExp(`\\[(?:#|rgba?\\(|hsla?\\()`, 'i'), 'Tailwind 任意值颜色'],
  [
    new RegExp(`\\b(?:${prefixes})-(?:${palette})(?:-\\d+)?(?:\\/\\d+)?\\b`),
    'Tailwind 调色板具名色',
  ],
]

function walk(dir) {
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(p))
    else if (EXT.has(ent.name.slice(ent.name.lastIndexOf('.')))) out.push(p)
  }
  return out
}

const violations = []
for (const file of walk(srcDir)) {
  if (ALLOW.includes(file.split(/[\\/]/).pop())) continue
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  lines.forEach((line, i) => {
    for (const [re, label] of patterns) {
      if (re.test(line)) {
        violations.push(`${relative(root, file).replace(/\\/g, '/')}:${i + 1} [${label}] ${line.trim()}`)
      }
    }
  })
}

if (violations.length) {
  console.error(`发现 ${violations.length} 处裸色值（仅允许 styles/tokens.css 定义色值）：`)
  for (const v of violations) console.error('  ' + v)
  process.exit(1)
}
console.log('裸色值扫描通过：组件源码仅引用语义色变量。')
