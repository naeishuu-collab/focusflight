// Drives the real app window through the WebView2 debugging port. No dependencies.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function launch(exe, { data, port = 9333, args = [] }) {
  return spawn(exe, args, {
    stdio: 'ignore',
    env: { ...process.env, FOCUSFLIGHT_DATA_DIR: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-backgrounding-occluded-windows` },
  })
}

export async function connect(port = 9333, timeout = 15_000) {
  let target
  for (const end = Date.now() + timeout; !target && Date.now() < end; await sleep(40)) {
    const list = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).catch(() => [])
    target = list.find((t) => t.type === 'page')
  }
  if (!target) throw new Error('no page to drive')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  let id = 0
  const waiting = new Map(), errors = [], heard = new Map()
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id) }
    else if (heard.has(m.method)) heard.get(m.method)(m.params)
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text)
  }
  const send = (method, params = {}) => new Promise((ok, no) => {
    const n = ++id
    const late = setTimeout(() => { waiting.delete(n); no(new Error(`${method} timed out`)) }, 15_000)
    waiting.set(n, (m) => { clearTimeout(late); m.error ? no(new Error(m.error.message)) : ok(m.result) })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  await send('Runtime.enable')
  await send('Log.enable')
  const page = {
    send, errors, sleep, close: () => ws.close(),
    /** Listens to one kind of event; returns how to stop. */
    on(method, f) { heard.set(method, f); return () => heard.delete(method) },
    async eval(code) {
      const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
      return r.result.value
    },
    async until(code, ms = 8000) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await page.eval(`!!(${code})`).catch(() => false)) return
      throw new Error(`never true: ${code}`)
    },
    text: () => page.eval('document.body.innerText'),
    /** Clicks a button, radio label or option by its visible text or aria-label. */
    async click(name) {
      const find = `[...document.querySelectorAll('button, label, [role=option], summary')].find((e) => !e.closest('[hidden]') && (e.innerText.trim() === ${JSON.stringify(name)} || e.getAttribute('aria-label') === ${JSON.stringify(name)}))`
      await page.until(find)
      await page.eval(`${find}.click()`)
    },
    async type(text) { await send('Input.insertText', { text }) },
    async key(key, code = key, vk = 0) {
      for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, text: type === 'keyDown' && key.length === 1 ? key : undefined })
    },
    async shot(path) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(path, Buffer.from(data, 'base64'))
    },
  }
  return page
}
