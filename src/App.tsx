import { useEffect, useRef, useSyncExternalStore } from 'react'
import { timer } from './format'
import { api } from './ipc'
import { ArrivalScreen } from './screens/Arrival'
import { Book } from './screens/Book'
import { Boarding, InFlight, Mini } from './screens/Flight'
import { Home } from './screens/Home'
import { Passport } from './screens/Passport'
import { SettingsScreen } from './screens/Settings'
import { set, t, useClock, useStore, type Screen } from './store'

const darkQuery = matchMedia('(prefers-color-scheme: dark)')
export const useDark = () => useSyncExternalStore(
  (f) => (darkQuery.addEventListener('change', f), () => darkQuery.removeEventListener('change', f)),
  () => darkQuery.matches,
)

function Aloft() {
  const session = useStore((s) => s.session)!
  const c = useClock()!
  return (
    <button type="button" className="aloft" onClick={() => set({ screen: 'flight' })}>
      <i data-on={session.running || undefined} />
      <span translate="no">{session.plan.origin.iata} – {session.plan.dest.iata}</span>
      {session.phase !== 'boarding' && <time>{timer(session.phase === 'break' ? c.phaseLeftMs : c.leftMs)}</time>}
    </button>
  )
}

function Nav({ screen, stage }: { screen: Screen; stage: boolean }) {
  const flying = useStore((s) => !!s.session)
  const items: [Screen, string][] = [
    ['home', t('ホーム', 'Home')], ['book', t('予約', 'Book')], 
    ['passport', t('パスポート', 'Passport')], ['settings', t('設定', 'Settings')],
  ]
  return (
    <nav data-stage={stage || undefined} aria-label={t('メイン', 'Main')}>
      <span className="brand">
        <svg width="26" height="18" viewBox="0 0 26 18" aria-hidden="true"><path d="M1 17C9 13 16 8 22 1" fill="none" stroke="var(--lamp)" strokeWidth="2.4" strokeLinecap="round" /><path d="M1 17Q13 9 25 17" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" /></svg>
        {t('雲路', 'Kumoji')}
      </span>
      <div>
        {items.map(([id, text]) => (
          <button type="button" key={id} aria-current={screen === id ? 'page' : undefined} onClick={() => set({ screen: id })}>{text}</button>
        ))}
      </div>
      <div className="nav-end">{flying && <Aloft />}</div>
    </nav>
  )
}

function Notice() {
  const notice = useStore((s) => s.notice)
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => set({ notice: '' }), 5000)
    return () => clearTimeout(id)
  }, [notice])
  return <div className="notice" role="status" data-on={!!notice || undefined}>{notice}</div>
}

export function App() {
  const screen = useStore((s) => s.screen)
  const session = useStore((s) => s.session)
  const arrival = useStore((s) => s.arrival)
  const mini = useStore((s) => s.mini)
  const lang = useStore((s) => s.settings.lang)
  const theme = useStore((s) => s.settings.theme)
  const main = useRef<HTMLElement>(null)
  const dark = useDark()
  // The globe stands in space whatever the theme, and the bars around it with it.
  const flying = useStore((s) => !!s.session)
  const stage = screen === 'home' || (screen === 'book' && !flying)
  const aloft = screen === 'flight' && !!(session || arrival)

  useEffect(() => { document.documentElement.lang = lang }, [lang])
  useEffect(() => { api.chrome(aloft || stage || dark ? 0x000000 : 0xffffff, aloft || stage ? 'dark' : theme).catch(console.error) }, [aloft, stage, dark, theme])
  useEffect(() => { main.current?.scrollTo(0, 0) }, [screen])

  if (mini && session) return <Mini />
  if (aloft) return <>{!session ? <ArrivalScreen arrival={arrival!} /> : session.phase === 'boarding' ? <Boarding key={session.id} /> : <InFlight key={session.id} />}<Notice /></>
  return (
    <>
      <Nav screen={screen} stage={stage} />
      <main ref={main} tabIndex={-1} data-stage={screen === 'book' && stage || undefined}>
        {screen === 'home' && <Home />}
        {screen === 'book' && <Book />}
        {screen === 'passport' && <Passport />}
        {screen === 'settings' && <SettingsScreen />}
      </main>
      <Notice />
    </>
  )
}
