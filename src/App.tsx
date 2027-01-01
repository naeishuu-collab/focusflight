import { useEffect, useRef, useSyncExternalStore } from 'react'
import { timer } from './format'
import { api } from './ipc'
import { ArrivalScreen } from './screens/Arrival'
import { Book } from './screens/Book'
import { Boarding, InFlight, Mini } from './screens/Flight'
import { Home } from './screens/Home'
import { Log } from './screens/Log'
import { Member } from './screens/Member'
import { SettingsScreen } from './screens/Settings'
import { Stats } from './screens/Stats'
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

function Nav({ screen }: { screen: Screen }) {
  const flying = useStore((s) => !!s.session)
  const items: [Screen, string][] = [
    ['home', t('ホーム', 'Home')], ['book', t('予約', 'Book')], ['log', t('搭乗記録', 'Log')],
    ['stats', t('統計', 'Statistics')], ['member', t('会員', 'Membership')], ['settings', t('設定', 'Settings')],
  ]
  return (
    <nav aria-label={t('メイン', 'Main')}>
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
  const aloft = screen === 'flight' && !!session && session.phase !== 'boarding'

  useEffect(() => { document.documentElement.lang = lang }, [lang])
  useEffect(() => { api.chrome(aloft || dark ? 0x000000 : 0xffffff, aloft ? 'dark' : theme).catch(console.error) }, [aloft, dark, theme])
  useEffect(() => { main.current?.scrollTo(0, 0) }, [screen])

  if (mini && session) return <Mini />
  if (aloft) return <><InFlight key={session.id} /><Notice /></>
  return (
    <>
      <Nav screen={screen} />
      <main ref={main} tabIndex={-1}>
        {screen === 'home' && <Home />}
        {screen === 'book' && <Book />}
        {screen === 'log' && <Log />}
        {screen === 'stats' && <Stats />}
        {screen === 'member' && <Member />}
        {screen === 'settings' && <SettingsScreen />}
        {screen === 'flight' && (session ? <Boarding /> : arrival && <ArrivalScreen arrival={arrival} />)}
      </main>
      <Notice />
    </>
  )
}
