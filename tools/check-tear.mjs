// Tears the pass with real pointer events, in the page or in the real app:
//   node tools/check-tear.mjs <folder for screenshots>
import { openPage } from './harness.mjs'
import { strict as assert } from 'node:assert'

const out = process.argv[2] ?? '.'
const path = (x, y, dx, dy, n) => Array.from({ length: n }, (_, i) => [x + (dx * i) / (n - 1), y + (dy * i) / (n - 1)])
const departs = (p) => p.eval(`__me.calls.filter((c) => c[0] === 'depart').length`)
const torn = (p) => p.eval(`+document.querySelector('.pass-stub').getAttribute('aria-valuenow')`)

async function check({ scale, width, height }, port) {
  const p = await openPage({ scale, width, height, port })
  await p.until(`document.querySelector('.pass-stub canvas')`)
  await p.sleep(500)
  const b = await p.box('.pass-stub'), x = b.x + b.w * 0.5, y = b.y + b.h * 0.4
  if (scale === 1) await p.shot(`${out}/tear-0-whole.png`)

  await p.drag(path(x, y, 0, 2, 3))
  await p.sleep(200)
  assert.equal(await departs(p), 0, 'a click must not depart')

  await p.drag(path(x, y, 34, 88, 24), { release: false })
  await p.sleep(120)
  const half = await torn(p)
  assert.ok(half > 15 && half < 95, `half torn: ${half}`)
  if (scale === 1) await p.shot(`${out}/tear-1-half.png`)
  await p.mouse('mouseReleased', x + 34, y + 88)
  await p.sleep(700)
  const left = await torn(p)
  assert.ok(left >= half && left < 95, `what is torn stays torn: ${half}, then ${left}`)
  if (scale === 1) await p.shot(`${out}/tear-1-let-go.png`)
  assert.equal(await departs(p), 0)

  if (scale > 1) {
    // A flick, let go long before the paper could follow: it finishes by itself.
    await p.drag(path(x, y, 20, 200, 4), { wait: 4 })
    await p.until(`__me.calls.some((c) => c[0] === 'depart')`, 3000)
    await p.sleep(400)
    assert.equal(await departs(p), 1, 'a flick departs once')
    assert.deepEqual(p.errors, [])
    p.quit()
    return console.log('ok, flicked', `${width}x${height} at ${scale * 100}%`)
  }
  // Off the stub and past the edge of the window, as a real hand would.
  await p.drag([...path(x, y, 60, 150, 20), ...path(x + 60, y + 150, 400, height, 12)], { release: false })
  if (scale === 1) { await p.sleep(60); await p.shot(`${out}/tear-2-off.png`) }
  await p.mouse('mouseReleased', x + 460, y + 150 + height)
  await p.until(`__me.calls.some((c) => c[0] === 'depart')`, 3000)
  await p.sleep(400)
  assert.equal(await departs(p), 1, 'departs once')
  assert.ok(await p.eval(`__me.calls.filter((c) => c[0] === 'rip').length > 8`), 'sounds along the way')
  assert.deepEqual(p.errors, [])
  p.quit()
  console.log('ok', `${width}x${height} at ${scale * 100}%`)
}

await Promise.all([
  check({ scale: 1, width: 1240, height: 800 }, 9451),
  check({ scale: 1.25, width: 1100, height: 700 }, 9454),
  check({ scale: 1.5, width: 960, height: 640 }, 9452),
  check({ scale: 2.25, width: 1600, height: 900 }, 9453),
])
