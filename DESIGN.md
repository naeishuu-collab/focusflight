---
name: FocusFlight（雲路 Kumoji）
description: 集中時間を空の旅にする Windows アプリ。主役は地球の写真と大きな文字。
colors:
  page: "#ffffff"
  mist: "#f4f5f6"
  mist-2: "#e8eaec"
  ink: "#16181b"
  grey: "#5d6369"
  line: "#dfe2e5"
  lamp: "#ffb02e"
  lamp-ink: "#8a5200"
  ring: "#b36b00"
  error: "#b3261e"
  page-dark: "#000000"
  mist-dark: "#17191c"
  mist-2-dark: "#25282c"
  ink-dark: "#f3f4f5"
  grey-dark: "#a0a6ad"
  line-dark: "#2b2e33"
  lamp-ink-dark: "#ffc15c"
  error-dark: "#ff8a80"
  night-panel: "#1b1e22"
  mini: "#101215"
  pass-paper: "#fdfdfc"
  passport-paper: "#f3efe4"
  pass-navy: "#16365c"
  pass-cut: "#b9bec4"
  pass-shadow: "#0b1a2b2b"
  card-shadow: "#0b1a2b38"
  segment-dark: "#3a3e44"
  tip-text: "#d5d9dd"
  stratus: "#aeb8c2"
  stratus-low: "#dfe4e8"
  altocumulus: "#2f6ea8"
  altocumulus-low: "#9cc6e4"
  altocumulus-text: "#0c2238"
  cirrus: "#0c2a56"
  cirrus-low: "#3d78b4"
  noctilucent: "#04070f"
  noctilucent-mid: "#0b2338"
  noctilucent-low: "#3f8fa6"
typography:
  hero:
    fontFamily: "'Segoe UI Variable Display', 'Noto Sans JP', 'Yu Gothic UI', 'Segoe UI', sans-serif"
    fontSize: "clamp(46px, 5.6vw, 76px)"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-.03em"
  headline:
    fontSize: "48px"
    fontWeight: 600
    lineHeight: 1.16
    letterSpacing: "-.022em"
  title:
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-.01em"
  body:
    fontFamily: "'Segoe UI Variable Text', 'Noto Sans JP', 'Yu Gothic UI', 'Segoe UI', sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
  airport-code:
    fontSize: "54px"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-.035em"
  flight-clock:
    fontSize: "58px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-.035em"
  hero-short:
    fontSize: "46px"
  total:
    fontSize: "60px"
    lineHeight: 1.1
  lead:
    fontSize: "20px"
  place:
    fontSize: "16px"
  note:
    fontSize: "12.5px"
rounded:
  track: "2px"
  bar: "4px"
  focus: "6px"
  stamp: "8px"
  option: "9px"
  row: "10px"
  airport: "12px"
  chip: "17px"
  segments: "21px"
  button-wide: "25px"
  input: "11px"
  panel: "14px"
  pass: "16px"
  card: "18px"
  button: "23px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.page}"
    rounded: "{rounded.button}"
    padding: "0 24px"
    height: "46px"
  button-quiet:
    backgroundColor: "{colors.mist}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "0 24px"
    height: "46px"
  button-quiet-hover:
    backgroundColor: "{colors.mist-2}"
  nav-item:
    textColor: "{colors.grey}"
    rounded: "{rounded.airport}"
    padding: "0 14px"
    height: "40px"
  nav-item-current:
    textColor: "{colors.ink}"
  chip:
    backgroundColor: "{colors.mist}"
    textColor: "{colors.ink}"
    rounded: "{rounded.chip}"
    padding: "0 13px"
    height: "34px"
  chip-pressed:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.page}"
  input:
    backgroundColor: "{colors.mist}"
    textColor: "{colors.ink}"
    rounded: "{rounded.input}"
    padding: "0 14px"
    height: "44px"
  boarding-pass:
    backgroundColor: "{colors.pass-paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pass}"
    padding: "20px 22px"
  dialog:
    backgroundColor: "{colors.page}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "28px"
    width: "440px"
---

# Design System: FocusFlight（雲路 Kumoji）

値の正は `src/styles.css`。ここと食い違ったら CSS に合わせて直す。

## Overview

**Creative North Star: 「窓の外が主役」**

主役は地球の写真と大きな文字。UI は白、黒、グレーだけにし、色は「いま飛んでいる」ことに使う。ホーム、予約、搭乗、飛行中、到着は、テーマにかかわらず全面が宇宙か窓の外の景色になり、操作がなければ UI は退く。記録と設定は静かな紙。

1画面にひとつの主題、ひとつの主操作。文字は大きく、余白は広く、説明は短く。段階ごとの気持ちを決めてある: 予約は期待、発券は特別感、搭乗は非日常、離陸は高揚、巡航は静けさ、着陸は達成への期待、到着は達成感、記録は努力の可視化。集中中に注意を引く演出、報酬、通知は足さない。

## Colors

暗いテーマの値は `-dark`。CSS では同じ変数名のまま値だけが変わる。

- **誘導灯** (`lamp`): 航路、進捗、ランクの高度目盛り、飛行中の点、文字選択の背景。
- **誘導灯の文字色** (`lamp-ink`): リンク、達成のチェック、入力カーソル。
- **フォーカス枠** (`ring`): 明るい画面用で、白地に 4.18:1。暗い画面と飛行中は `lamp`。
- **紙と墨** (`page`, `ink`): 背景と文字。主ボタンと「選択中」は2色の反転で示す。
- **霧** (`mist`, `mist-2`): 入力欄、控えめなボタン、選択行。`mist-2` は乗ったとき。
- **夜の面** (`night-panel`): 飛行中のダイアログ、通知、グラフの吹き出し。
- **宇宙** (`[data-stage]`): 地球を見せる画面の黒。テーマによらず同じで、変数を上書きする。
- **搭乗券と旅券** (`pass-*`, `passport-paper`): 紙なので、暗いテーマでも変えない。スタンプのインクは6色で、街ごとに決まる。
- **会員ランクの空**: 雲の名の色から `-low` へ、上から下のグラデーション。

**The 誘導灯 Rule.** 橙は飛行と到達に使う。ボタンや選択中の項目は塗らない。

## Typography

見出しと数字は Display、本文は Text。PC にある書体だけを使い、同梱しない。

- **hero** ホーム、**hero-short** 低い窓のホーム、**headline** 各画面、**title** 区画、**total** 統計の合計。
- **body** 本文、**lead** 導入文（最大 36em）、**label** 項目名、**note** 搭乗券の項目名とグラフの目盛り。
- **airport-code** 予約の空港、**flight-clock** 残り時間。

数値は `tabular-nums`。日本語の見出しは `word-break: auto-phrase` で折る。

## Layout

- ナビは高さ 52px。本文は最大 1120px（設定は 860px）、左右 40px、区画の間隔 28px。ホーム、搭乗、到着は中央揃え、ほかは左揃え。
- 予約は左に 468px の机、右に地球。地球は机の後ろで消え、文字と重ならない。
- 幅 1080px 以下で列と空港コードを、高さ 720px 以下で見出しと残り時間を縮める。列は崩さない。

## Elevation & Depth

画面は平ら。影は、実物の紙（搭乗券、到着の旅券、会員カード）と、重なって浮くもの（候補一覧、音の調整、通知、ダイアログ）にだけ付ける。

## Shapes

- 押すものは両端が丸く、入力欄は `input`、浮く面は `panel` から `card`。区切りは 1px の罫線。
- 搭乗券は 203.2×82.5 mm の厚紙で、角は 2.6 mm。ミシン目は 26 のつなぎ目。紙面の寸法はすべてミリで `src/ticket.ts` にある。
- アイコンは `ui.tsx` の `Icon` だけを使う。

## Components

- **Buttons**: 主操作は1画面にひとつ。押すと 0.97 倍、無効は不透明度 .38、フォーカスは 2.5px の `ring`。アイコンボタンは 40px の円。
- **Chips**: 時間や街の候補。押された状態は墨に反転する。
- **Segments**: 少数から1つ選ぶ。選択中だけ紙の色になって浮く。中身はラジオボタン。
- **Inputs**: 枠線なしの霧の面で、項目名は上。スイッチはオンで墨。
- **Navigation**: 文字だけ。飛行中は右端に便と誘導灯の点を示す。
- **Boarding pass**: このアプリの看板。文字は Bahnschrift。大きく刷るのは区間、搭乗口、搭乗開始、座席だけ。航空会社の色は先に刷られ、便の情報はあとから黒一色で印字される。半券を手で引くと、角がめくれ、つなぎ目が一つずつ切れる。途中で離すと切れたところは切れたまま少し開き、続きから引ける。8割を超えて離すと残りが裂ける。
- **Stamp**: 到着の印。形、インク、傾きは街から決まり、同じ街はいつも同じ印になる（`Stamp.tsx`）。
- **Pins**: 地球の上の街。白は未訪問、橙は訪問済み。同じ街は机の一覧と検索でも選べるので、キーボードでは地球を通らない。
- **景色の上の文字**: 白に、ぼけた影。影だけで読ませ、下に面を敷かない。
- **出典**: 写真を映しているあいだ、画面の隅に `note` の大きさで常に示す。
- **窓**: 視差は頭の動き（左右 3 cm、上下 3 mm）だけ。「動きを控えめにする」では止まる。
- **In flight**: 景色だけの表示（H）では何も残さない。ふだんは、操作がないと計器と道具が消え、残り時間と進捗が残る。

**動き**: 反応は 120〜200ms、画面の出入りは 500ms。大きな動きは、搭乗券の印刷 1.3 秒、半券が落ちる 640ms、到着印 500ms だけ。`prefers-reduced-motion` で止める。

## Do's and Don'ts

### Do:

- **Do** 色を足す前に、`styles.css` の変数で足りるか確かめる。
- **Do** 明るい画面、暗い画面、飛行中の3つで見え方を確かめる。

### Don't:

- **Don't** 搭乗券、旅券、会員カード以外をカードにしない。余白と罫線で分ける。
- **Don't** 装飾のグラデーション、発光、すりガラスを使わない。
- **Don't** 大文字だけのラベル、等幅フォント、絵文字のアイコンを使わない。
- **Don't** 白地に `lamp` で文字を書かない。
