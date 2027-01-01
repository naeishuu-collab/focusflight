// On a Mac, with `npm run dev` going: node tools/mac-look.mjs <out dir>
// Shows the page in WKWebView, as the app does, with the stand-in for Rust, and takes pictures. No Rust build needed.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { standIn } from './harness.mjs'

const out = process.argv[2]
mkdirSync(out, { recursive: true })
execFileSync('swiftc', ['-o', join(out, 'look'), 'tools/mac-look.swift'], { stdio: 'inherit' })
const log = `window.__log = []; for (const k of ['error', 'warn']) { const f = console[k]; console[k] = (...a) => { __log.push(k + ': ' + a.map((x) => x?.stack ? x + ' ' + x.stack : String(x)).join(' ').slice(0, 3000)); f(...a) } }; addEventListener('error', (e) => __log.push('thrown: ' + e.message)); addEventListener('unhandledrejection', (e) => __log.push('rejected: ' + e.reason));`
const at = (ms) => `__me.at(${ms}, true); return 1`
const only = process.env.ONLY?.split(',')
const shots = [['home', { start: 'home' }, 'return 1'], ['globe', { settings: { view: 'globe' } }, at(600000)], ['window', { settings: { view: 'window' } }, at(600000)], ['chase', { settings: { view: 'chase' } }, at(600000)], ['landing', { settings: { view: 'window' } }, at(1440000)], ['gate', {}, 'return 1']]
for (const [name, options, go] of shots.filter((x) => !only || only.includes(x[0]))) {
  writeFileSync(join(out, 'in.js'), log + standIn(options))
  try { execFileSync(join(out, 'look'), ['http://localhost:5173', join(out, 'in.js'), go, join(out, `${name}.png`)], { stdio: 'inherit', timeout: 60_000 }) } catch (e) { console.log(name, e.message) }
}
