import { useId, useState, type ReactNode } from 'react'
import { api, type Settings } from '../ipc'
import { fail, save, set, t, useStore } from '../store'
import { EarthSettings } from '../Earth'
import { mac } from '../format'
import { AirportField, Dialog, Icon, Segments, Switch } from '../ui'
import { Mixer } from './Flight'

function Row({ title, note, children }: { title: string; note?: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return <div className="setting"><div><b id={id}>{title}</b>{note && <p>{note}</p>}</div>{children(id)}</div>
}

function Minutes({ label, value, options, onChange }: { label: string; value: number; options: number[]; onChange: (n: number) => void }) {
  return <select aria-labelledby={label} value={value} onChange={(e) => onChange(+e.target.value)}>
    {[...new Set([...options, value])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{t(`${n}分`, `${n} min`)}</option>)}
  </select>
}

function List({ label, items, hint, suggestions, onChange }: { label: string; items: string[]; hint: string; suggestions?: string[]; onChange: (l: string[]) => void }) {
  const [text, setText] = useState('')
  const id = useId()
  const add = () => { if (text.trim()) onChange([...items, text]); setText('') }
  return (
    <div className="list">
      <form onSubmit={(e) => { e.preventDefault(); add() }}>
        <label className="field">{label}<input type="text" autoComplete="off" spellCheck={false} list={id} placeholder={hint} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <button type="submit" className="quiet">{t('追加', 'Add')}</button>
      </form>
      <datalist id={id}>{suggestions?.map((s) => <option key={s} value={s} />)}</datalist>
      <ul>{items.map((x) => <li key={x}>{x}<button type="button" className="icon" aria-label={t(`${x}を削除`, `Remove ${x}`)} onClick={() => onChange(items.filter((y) => y !== x))}><Icon name="close" size={16} /></button></li>)}</ul>
    </div>
  )
}

const os = mac ? 'Mac' : 'Windows'

export function SettingsScreen() {
  const s = useStore((x) => x.settings)
  const home = useStore((x) => x.home)
  const flying = useStore((x) => !!x.session)
  const [apps, setApps] = useState<string[]>()
  const [asking, setAsking] = useState(false)
  const block = (patch: Partial<Settings['block']>) => save({ block: { ...s.block, ...patch } })
  const say = (notice: string) => set({ notice })
  const toggle = (key: 'autostart' | 'notify' | 'effects' | 'showElapsed' | 'flightSounds' | 'paper' | 'ceremony' | 'calm' | 'announce') => (id: string) => <Switch labelledby={id} checked={s[key]} onChange={(v) => save({ [key]: v })} />

  const restore = () => {
    setAsking(false)
    api.restore().then((settings) => { if (settings) { set({ settings }); say(t('バックアップから復元しました。', 'Restored from the backup.')) } },
      (e) => (e === 'not-a-backup' ? say(t('FocusFlightのバックアップではないようです。いまのデータはそのままです。', 'That is not a FocusFlight backup. Your data is unchanged.')) : fail(e)))
  }

  return (
    <div className="page settings">
      <h1>{t('設定', 'Settings')}</h1>
      <section><h2>{t('表示', 'Appearance')}</h2>
        <Row title={t('テーマ', 'Theme')}>{() => <Segments label={t('テーマ', 'Theme')} value={s.theme} onChange={(theme) => save({ theme })} options={[['system', t(`${os}に合わせる`, `Match ${os}`)], ['light', t('ライト', 'Light')], ['dark', t('ダーク', 'Dark')]]} />}</Row>
        <Row title={t('言語', 'Language')}>{() => <Segments label={t('言語', 'Language')} value={s.lang} onChange={(lang) => save({ lang })} options={[['ja', '日本語'], ['en', 'English']]} />}</Row>
        <Row title={t('画質', 'Graphics')} note={t('自動では、描画が遅れると解像度を下げます。', 'Automatic lowers the resolution when drawing falls behind.')}>{() => <Segments label={t('画質', 'Graphics')} value={s.quality} onChange={(quality) => save({ quality })} options={[['auto', t('自動', 'Automatic')], ['eco', t('省電力', 'Eco')], ['balanced', t('標準', 'Balanced')], ['cinematic', t('シネマ', 'Cinematic')]]} />}</Row>
        <Row title={t('最大フレームレート', 'Frame rate limit')}>{() => <Segments label={t('最大フレームレート', 'Frame rate limit')} value={String(s.fps)} onChange={(v) => save({ fps: +v })} options={[['30', '30 fps'], ['60', '60 fps']]} />}</Row>
        <Row title={t('動きを控えめにする', 'Reduce motion')} note={mac ? t('振動、カメラの揺れ、雲の流れを抑えます。Macの「視差効果を減らす」がオンのときは、つねに控えめです。', 'Less shaking, camera drift and moving cloud. Always on when your Mac is set to reduce motion.') : t('振動、カメラの揺れ、雲の流れを抑えます。Windowsのアニメーション設定がオフのときは、つねに控えめです。', 'Less shaking, camera drift and moving cloud. Always on when Windows animations are off.')}>{toggle('calm')}</Row>
      </section>
      <EarthSettings Row={Row} />
      <section><h2>{t('フライト', 'Flights')}</h2>
        <Row title={t('拠点の空港', 'Home airport')}>{() => <AirportField label={t('拠点', 'Home')} value={home} onChange={(a) => { set({ home: a }); save({ home: a.iata }) }} />}</Row>
        <Row title={t('搭乗者名', 'Passenger name')} note={t('搭乗券に印字します。このコンピューターの外には出ません。', 'Printed on your boarding pass. It never leaves this computer.')}>{(id) => <input type="text" name="passenger" autoComplete="off" maxLength={30} aria-labelledby={id} placeholder={t('ゲスト', 'Guest')} defaultValue={s.passenger} onBlur={(e) => { if (e.target.value !== s.passenger) save({ passenger: e.target.value }) }} />}</Row>
        <Row title={t('いつもの集中時間', 'Usual focus time')}>{(id) => <Minutes label={id} value={s.focusMin} options={[15, 25, 30, 45, 50, 60, 90, 120]} onChange={(focusMin) => save({ focusMin })} />}</Row>
        <Row title={t('休憩までの時間', 'Focus between breaks')}>{(id) => <Minutes label={id} value={s.roundMin} options={[15, 20, 25, 30, 45, 50, 60]} onChange={(roundMin) => save({ roundMin })} />}</Row>
        <Row title={t('休憩の長さ', 'Break length')}>{(id) => <Minutes label={id} value={s.breakMin} options={[3, 5, 10, 15, 20]} onChange={(breakMin) => save({ breakMin })} />}</Row>
        <Row title={t('離陸と着陸を見せる', 'Show departures and arrivals')} note={t('オフでは、最初から最後まで巡航の景色です。集中時間は変わりません。', 'When off, the whole flight is a cruise. Focus time stays the same.')}>{toggle('ceremony')}</Row>
        <Row title={t('機内アナウンスを表示する', 'Show announcements')} note={t('離陸、巡航、降下の始まりに、短い文を画面に出します。', 'A short line as take-off, cruise and descent begin.')}>{toggle('announce')}</Row>
        <Row title={t('経過時間を表示する', 'Show elapsed time')} note={t('オフでは残り時間を表示します。', 'When off, the time remaining is shown.')}>{toggle('showElapsed')}</Row>
      </section>
      <section><h2>{t('音と通知', 'Sound and notifications')}</h2>
        <Mixer />
        <Row title={t('飛行に合わせた音', 'Sounds of the flight')} note={t('エンジン、フラップ、脚、接地、空港のざわめき。', 'Engines, flaps, gear, touchdown and the terminal.')}>{toggle('flightSounds')}</Row>
        <Row title={t('搭乗券の発券と切り取りの音', 'Printing and tearing the pass')}>{toggle('paper')}</Row>
        <Row title={t('搭乗と到着のチャイム', 'Boarding and arrival chimes')}>{toggle('effects')}</Row>
        <Row title={t(`${os}の通知`, `${os} notifications`)} note={t('休憩と到着をお知らせします。', 'Tells you about breaks and arrivals.')}>{toggle('notify')}</Row>
      </section>
      <section><h2>{t('集中保護', 'Focus protection')}</h2>
        <Row title={mac ? t('飛行中はアプリを制限する', 'Limit apps in flight') : t('飛行中はアプリとサイトを制限する', 'Limit apps and sites in flight')} note={mac ? t('対象のアプリを隠します。アプリを終了させることも、Macの設定を変えることもありません。', 'Hides the app. It never closes an app or changes Mac settings.') : t('対象のウィンドウを最小化します。アプリを終了させることも、Windowsの設定を変えることもありません。', 'Minimises the window. It never closes an app or changes Windows settings.')}>{(id) => <Switch labelledby={id} checked={s.block.enabled} onChange={(enabled) => block({ enabled })} />}</Row>
        {s.block.enabled && <>
          <Row title={t('アプリの制限方法', 'Apps')}>{() => <Segments label={t('アプリの制限方法', 'Apps')} value={s.block.allowOnly ? 'allow' : 'block'} onChange={(v) => block({ allowOnly: v === 'allow' })} options={[['block', t('一覧のアプリを制限', 'Block these')], ['allow', t('一覧のアプリだけ許可', 'Allow only these')]]} />}</Row>
          <div onFocus={() => { if (!apps) api.apps().then(setApps, fail) }}>
            <List label={t('アプリ', 'App')} items={s.block.apps} suggestions={apps} hint={mac ? 'discord…' : 'discord.exe…'} onChange={(l) => block({ apps: l })} />
          </div>
          {/* Reading another app's address bar on a Mac would need the Accessibility permission. */}
          {!mac && <><List label={t('制限するサイト', 'Blocked site')} items={s.block.sites} hint="youtube.com…" onChange={(l) => block({ sites: l })} />
          <p className="muted">{t('サイトは、前面のブラウザのアドレス欄を見て判断し、ブラウザごと最小化します。通信そのものは止めません。管理者として実行中のアプリには効きません。', 'Sites are recognised from the address bar of the browser in front, and the whole window is minimised. Network traffic is not blocked. Apps running as administrator are not affected.')}</p></>}
        </>}
      </section>
      <section><h2>{t('アプリとデータ', 'App and data')}</h2>
        <Row title={mac ? t('ログイン時に起動する', 'Open at login') : t('Windowsと一緒に起動する', 'Start with Windows')} note={mac ? t('メニューバーで静かに待ちます。', 'Waits quietly in the menu bar.') : t('トレイで静かに待ちます。', 'Waits quietly in the tray.')}>{toggle('autostart')}</Row>
        <Row title={t('バックアップ', 'Backup')} note={t('履歴、設定、実績を1つのファイルに保存します。', 'Saves your log, settings and achievements to one file.')}>{() => <button type="button" className="quiet" onClick={() => api.backup().then((p) => p && say(t(`保存しました: ${p}`, `Saved to ${p}`)), fail)}>{t('保存する', 'Save')}</button>}</Row>
        <Row title={t('復元', 'Restore')} note={flying ? t('フライトが終わると復元できます。', 'Available after this flight.') : t('いまの履歴と設定は、ファイルの内容に置き換わります。', 'Replaces your current log and settings.')}>{() => <button type="button" className="quiet" disabled={flying} onClick={() => setAsking(true)}>{t('ファイルを選ぶ', 'Choose file')}</button>}</Row>
      </section>
      {asking && <Dialog title={t('いまのデータを置き換えますか', 'Replace your current data?')} onClose={() => setAsking(false)}>
        <p>{t('履歴、設定、実績がすべてバックアップの内容に置き換わります。元には戻せません。', 'Your log, settings and achievements are replaced by the backup. This cannot be undone.')}</p>
        <div className="row"><button type="button" className="primary" onClick={restore}>{t('置き換えて復元する', 'Replace and restore')}</button><button type="button" className="quiet" autoFocus onClick={() => setAsking(false)}>{t('やめる', 'Cancel')}</button></div>
      </Dialog>}
    </div>
  )
}
