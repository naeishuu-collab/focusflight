// Writes the licences of every library inside the exe: node tools/notices.mjs <out file>
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const texts = (dir) => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|copying|notice|unlicense|copyright)/i.test(f.name)).map((f) => readFileSync(join(dir, f.name), 'utf8').replace(/\r\n/g, '\n').trim()) : []
const cargo = (...args) => execFileSync('cargo', [...args, '--offline', '--locked'], { cwd: 'src-tauri', encoding: 'utf8', maxBuffer: 1 << 28 })
const target = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/host: (\S+)/)[1]
// Only what is linked into the app: no build tools, no tests.
const used = new Set(cargo('tree', '-e', 'normal', '--target', target, '--prefix', 'none', '-f', '{p}').split('\n').map((l) => l.match(/^(\S+) v(\S+)/)).filter(Boolean).map((m) => `${m[1]} ${m[2]}`))
const found = JSON.parse(cargo('metadata', '--format-version', '1', '--filter-platform', target)).packages.filter((p) => p.source && used.has(`${p.name} ${p.version}`))
  .map((p) => ({ name: `${p.name} ${p.version}`, licence: p.license ?? 'see text', url: p.repository ?? `https://crates.io/crates/${p.name}`, by: p.authors.join(', '), texts: texts(dirname(p.manifest_path)) }))
for (const n of ['@tauri-apps/api', 'react', 'react-dom', 'scheduler', 'three']) {
  const p = JSON.parse(readFileSync(`node_modules/${n}/package.json`, 'utf8'))
  found.push({ name: `${n} ${p.version}`, licence: p.license, url: p.homepage ?? `https://www.npmjs.com/package/${n}`, texts: texts(`node_modules/${n}`) })
}
const by = new Map()
for (const f of found) for (const t of f.texts) by.set(t, [...(by.get(t) ?? []), f.name])
const bare = found.filter((f) => !f.texts.length)
const text = [
  'FocusFlight uses the libraries below, unchanged. Source code is at the address given for each, including those under MPL-2.0.',
  'Map and airport data are credited in the app, under Settings.', '',
  ...found.map((f) => `${f.name}  (${f.licence})  ${f.url}${f.texts.length ? '' : `  by ${f.by}; the licence text is the usual one, found below under other names`}`), '',
  ...[...by].flatMap(([t, names]) => ['='.repeat(78), names.join(', '), '-'.repeat(78), t, '']),
].join('\n')
// Untouched when nothing changed, so that the app is not linked again.
if (!existsSync(process.argv[2]) || readFileSync(process.argv[2], 'utf8') !== text) writeFileSync(process.argv[2], text)
console.log(`${found.length} libraries, ${by.size} texts; without a text of their own: ${bare.map((f) => `${f.name} (${f.licence})`).join(', ') || 'none'}`)
