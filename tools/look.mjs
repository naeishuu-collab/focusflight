// Takes pictures of moments in a flight: node tools/look.mjs <out dir> view:ms[:hour[:weather]] ...
// Views: window chase exterior cinema globe gate arrived. Hours: auto dawn day dusk night.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openPage } from './harness.mjs'

const [out, ...shots] = process.argv.slice(2)
mkdirSync(out, { recursive: true })
const env = process.env
const page = await openPage({ width: +(env.W ?? 1240), height: +(env.H ?? 800), minutes: +(env.MIN ?? 25), aircraft: env.CRAFT ?? 'kamome', port: +(env.PORT ?? 9444), url: env.URL, dark: !!env.DARK, from: env.FROM ?? 'HND', to: env.TO ?? 'CTS', settings: { quality: env.Q ?? 'balanced', view: 'chase', earth: env.EARTH ? 'online' : 'offline' } })
const VIEW = { window: '窓', chase: '追従', exterior: '外観', cinema: 'シネマ', globe: '地球' }
const HOUR = { auto: '現地', dawn: '朝', day: '昼', dusk: '夕', night: '夜' }
const SKY = { any: 'おまかせ', clear: '晴れ', cloud: '曇り', rain: '雨', fog: '霧' }
try {
  for (const s of shots) {
    const [view, ms, hour = 'day', weather = 'clear'] = s.split(':')
    if (view === 'arrived') await page.eval('__me.land()')
    else if (view !== 'gate') {
      await page.eval(`__me.at(${ms}, true)`)
      await page.until(`document.querySelector('.flight:not(.at-gate)')`, 5000)
      await page.click(VIEW[view])
      if (view !== 'globe') { await page.click('眺め'); await page.click(HOUR[hour]); await page.click(SKY[weather]); await page.click('眺め') }
    }
    await page.until(`document.querySelector('.globe.ready')`, 30_000).catch(() => console.log('not ready'))
    await page.sleep(+(env.WAIT ?? 1500))
    if (view !== 'gate' && view !== 'arrived') { await page.eval(`__me.at(${ms}, false)`); await page.sleep(500) }
    const f = join(out, `${s.replaceAll(':', '-')}.png`)
    await page.shot(f)
    console.log(f)
  }
} finally { for (const e of new Set(page.errors)) console.log(String(e).slice(0, 1500)); page.quit() }
