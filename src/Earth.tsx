import { listen } from '@tauri-apps/api/event'
import { useEffect, useState } from 'react'
import { api, type Session, type TilesInfo } from './ipc'
import { readout } from './Globe'
import { fail, get, save, set, t, useStore } from './store'
import type { Tile } from './flight/tiles'
import { Dialog, Switch } from './ui'

const MB = 1 << 20
const size = (b: number) => (b < 10 * MB ? `${(b / MB).toFixed(1)} MB` : b < 1000 * MB ? `${Math.round(b / MB)} MB` : `${(b / 1024 / MB).toFixed(1)} GB`)

/** What is stored, and how a download is getting on. */
export function useTiles(): TilesInfo | null {
  const [info, setInfo] = useState<TilesInfo | null>(null)
  useEffect(() => {
    let gone = false, stop = () => {}
    api.tilesInfo().then((i) => { if (!gone) setInfo(i) }, console.error)
    listen<TilesInfo>('tiles', (e) => setInfo(e.payload)).then((f) => { if (gone) f(); else stop = f })
    return () => { gone = true; stop() }
  }, [])
  return info
}

const Page = ({ name, children }: { name: string; children: string }) => <button type="button" className="link" onClick={() => api.credit(name).catch(fail)}>{children}</button>

/** Who made the pictures. The wording is what each provider asks for; see docs/geodata.md. */
export function Credits() {
  return (
    <ul className="credits">
      <li><Page name="eox">EOxCloudless</Page> https://cloudless.eox.at by <Page name="eox">EOX IT Services GmbH</Page> (Contains modified Copernicus Sentinel data 2016 &amp; 2017), <Page name="ccby">CC BY 4.0</Page></li>
      <li><Page name="gsi">地理院タイル</Page> (https://maps.gsi.go.jp/development/ichiran.html) {t('全国最新写真（シームレス）を加工して作成', 'Seamless photographs of Japan, processed')}</li>
      <li>We acknowledge the use of imagery provided by services from <Page name="nasa">NASA&apos;s Global Imagery Browse Services (GIBS)</Page>, part of NASA&apos;s Earth Science Data and Information System (ESDIS).</li>
      <li><Page name="map">OpenFreeMap</Page> <Page name="omt">© OpenMapTiles</Page> <Page name="osm">Data from OpenStreetMap</Page></li>
      <li>{t('標高: ', 'Heights: ')}<Page name="terrain">Terrain Tiles</Page>. ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736; Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017; Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich; Canada terrain data contains information licensed under the Open Government Licence – Canada; Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers; Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration; Mexico terrain data source: INEGI, Continental relief, 2016; New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved); Norway terrain data © Kartverket; United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved; United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.</li>
      <li>{t('内蔵の地球: NASA Blue Marble、Black Marble。空港と滑走路: OurAirports。', 'Built-in Earth: NASA Blue Marble and Black Marble. Airports and runways: OurAirports.')}</li>
    </ul>
  )
}

/** Asked once, in plain words, before the app first reaches out. */
function Consent({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title={t('衛星画像と地形を取得しますか', 'Fetch satellite pictures and terrain?')} onClose={onClose}>
      <p>{t('窓の外を、実際の衛星写真、標高、建物の地図から描きます。飛行中に、いま飛んでいる場所の画像をEOX、国土地理院、NASA、OpenFreeMap、Amazon Web Servicesから取得します。', 'The view is drawn from real satellite photographs, heights and building maps. During a flight, pictures of the place you are over are fetched from EOX, the Geospatial Information Authority of Japan, NASA, OpenFreeMap and Amazon Web Services.')}</p>
      <p>{t(`提供元には、IPアドレスと見ている場所が伝わります。タスク名や記録は送りません。25分の便で50〜150 MBほど通信し、${get().settings.cacheMb} MBまでこのPCに保存します。設定でいつでも止められます。`, `They can see your IP address and the area you are over. Your tasks and log are never sent. A 25-minute flight uses about 50 to 150 MB, and up to ${get().settings.cacheMb} MB is kept on this PC. You can stop it at any time in Settings.`)}</p>
      <div className="row"><button type="button" className="primary" onClick={() => { save({ earth: 'online' }); onClose() }}>{t('取得する', 'Fetch them')}</button>
        <button type="button" className="quiet" autoFocus onClick={onClose}>{t('内蔵の地球のまま', 'Keep the built-in Earth')}</button></div>
    </Dialog>
  )
}

/** While boarding: the offer of the real Earth, or of fetching this route before leaving. */
export function Ahead({ session: s }: { session: Session }) {
  const online = useStore((x) => x.settings.earth === 'online'), limit = useStore((x) => x.settings.cacheMb) * MB
  const info = useTiles()
  const [asking, setAsking] = useState(false)
  const [need, setNeed] = useState<{ list: Tile[]; bytes: number } | null>(null)
  const { origin, dest } = s.plan, busy = !!info && info.done < info.of
  useEffect(() => {
    if (!online || busy) return
    let gone = false
    Promise.all([import('./flight/where'), api.runway(origin.iata), api.runway(dest.iata)]).then(async ([{ tilesOf }, a, b]) => {
      const list = tilesOf({ from: origin, to: dest, ends: s.legs, runways: [a, b] })
      const { bytes } = await api.tilesEstimate(list)
      if (!gone) setNeed({ list, bytes })
    }).catch(console.error)
    return () => { gone = true }
  }, [online, busy, s.id])

  if (!online) return <>
    <button type="button" className="link" onClick={() => setAsking(true)}>{t('実際の衛星画像と地形で飛ぶ', 'Fly over real satellite pictures and terrain')}</button>
    {asking && <Consent onClose={() => setAsking(false)} />}
  </>
  if (busy) return <p className="ahead" role="status">{t(`景色を取得しています ${Math.floor((info.done / info.of) * 100)}%`, `Fetching the view ${Math.floor((info.done / info.of) * 100)}%`)}
    {info.away && <> {t('通信が途切れています。', 'The connection has dropped.')}</>} <button type="button" className="link" onClick={() => api.tilesPreload([]).catch(fail)}>{t('中止', 'Stop')}</button></p>
  if (!need || need.bytes < MB) return <p className="ahead">{need ? t('この路線で先に取得できる景色は、すべて保存済みです。', 'Everything that can be fetched ahead for this route is stored.') : ' '}</p>
  return <p className="ahead"><button type="button" className="link" title={t('標高、広域の写真、日本の航空写真を取得します。海外の細かい写真と建物は、飛行中に取得します。', 'Fetches heights, wide pictures and air photographs of Japan. Finer pictures elsewhere and buildings are fetched in flight.')}
    onClick={() => api.tilesPreload(need.list).catch(fail)}>{t(`この路線の景色を先に取得（約${size(need.bytes)}）`, `Fetch this route now (about ${size(need.bytes)})`)}</button>
    {need.bytes > limit * 0.8 && <> {t('保存の上限を超える分は、古いものから消えます。', 'Beyond the storage limit, the oldest is dropped.')}</>}</p>
}

/** Names of the providers, always in sight while their pictures may be. */
export function Sources() {
  const online = useStore((x) => x.settings.earth === 'online'), info = useTiles()
  const [open, setOpen] = useState(false)
  if (!online && !(info && info.bytes > MB)) return null
  return <>
    <button type="button" className="sources" onClick={() => setOpen(true)}>© EOX, {t('国土地理院', 'GSI Japan')}, NASA, OpenMapTiles, OpenStreetMap</button>
    {open && <Dialog title={t('景色のデータ', 'Where the view comes from')} onClose={() => setOpen(false)}><Credits /><div className="row"><button type="button" className="primary" autoFocus onClick={() => setOpen(false)}>{t('閉じる', 'Close')}</button></div></Dialog>}
  </>
}

/** In the sky panel: what the ground and the weather are made of just now. */
export function Ground() {
  const online = useStore((x) => x.settings.earth === 'online'), info = useTiles()
  // What was drawn a moment ago, not what the settings would lead one to expect.
  const [photo, setPhoto] = useState(0)
  useEffect(() => {
    const look = () => readout().then((r) => setPhoto(r?.photo ?? 0), () => {})
    look()
    const id = setInterval(look, 1000)
    return () => clearInterval(id)
  }, [])
  return <p className="muted wide">{photo > 0.9 ? t('地上は、衛星画像と標高データで描いています。建物の形は概略です。', 'The ground uses satellite pictures and measured heights. Buildings are approximate.')
    : photo > 0 ? t(`地上の${Math.round(photo * 100)}%は衛星画像で、残りは内蔵の地球です。`, `${Math.round(photo * 100)}% of the ground is satellite pictures, the rest the built-in Earth.`)
    : t('地上は、内蔵の地球で描いています。', 'The ground uses the built-in Earth.')} {online && info?.away && t('いまは通信できません。', 'There is no connection just now.')} {t('空模様は計算によるもので、実況ではありません。', 'The weather is simulated, not reported.')}</p>
}

const SIZES = [256, 512, 1024, 2048, 5120]

export function EarthSettings({ Row }: { Row: (p: { title: string; note?: string; children: (id: string) => React.ReactNode }) => React.ReactNode }) {
  const s = useStore((x) => x.settings), info = useTiles()
  const [now, setNow] = useState<TilesInfo | null>(null), [asking, setAsking] = useState(false)
  const used = (now ?? info)?.bytes ?? 0, on = s.earth === 'online'
  const clear = () => api.tilesClear().then((i) => { setNow(i); set({ notice: t('保存した景色を削除しました。', 'Stored pictures deleted.') }) }, fail)
  return (
    <section><h2>{t('外の景色', 'The view outside')}</h2>
      <Row title={t('衛星画像と地形を取得する', 'Fetch satellite pictures and terrain')} note={on
        ? t('飛行中に、いま飛んでいる場所の画像を取得します。通信が切れても、タイマーは止まりません。', 'Pictures of the place you are over are fetched in flight. The timer never waits for them.')
        : t('オフでは通信せず、保存済みの画像と内蔵の地球で描きます。', 'When off nothing is fetched; stored pictures and the built-in Earth are used.')}>
        {(id) => <Switch labelledby={id} checked={on} onChange={(v) => (v ? setAsking(true) : save({ earth: 'offline' }))} />}</Row>
      <Row title={t('保存する量の上限', 'Storage limit')} note={t(`いま${size(used)}を使っています。上限に達すると、使っていないものから消えます。`, `${size(used)} in use. At the limit, what was unused for longest is dropped.`)}>
        {(id) => <select aria-labelledby={id} value={s.cacheMb} onChange={(e) => save({ cacheMb: +e.target.value })}>{SIZES.map((n) => <option key={n} value={n}>{n < 1024 ? `${n} MB` : `${n / 1024} GB`}</option>)}</select>}</Row>
      <Row title={t('保存した景色', 'Stored pictures')}>{() => <button type="button" className="quiet" disabled={used < 100_000} onClick={clear}>{t('削除する', 'Delete')}</button>}</Row>
      <details><summary>{t('データの提供元', 'Data providers')}</summary><Credits /></details>
      {asking && <Consent onClose={() => setAsking(false)} />}
    </section>
  )
}
