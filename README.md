# FocusFlight for Windows

集中時間を「空の旅」に変える、Windows 11 向けのフォーカスタイマーです。目的地と時間を選んで搭乗券を切ると、集中しているあいだ飛行機が本物の大圏航路を飛び、着陸すると搭乗記録とマイルが残ります。

アプリ内の航空会社は架空の「雲路 Kumoji」です。iOS アプリ FocusFlight に着想を得た個人用の独自実装で、本家のコード、API、素材、ロゴは使っていません。無料で、アカウントもネット接続も要りません。

## できること

- **フライト** 世界の3,245空港から出発地と到着地を選び、1分から12時間まで集中。途中休憩（ポモドーロ）、一時停止、再開、途中着陸。
- **3D** 昼夜のある地球、追従視点、機内の窓。窓は朝、昼、夕、夜に切り替え可能。
- **記録** 搭乗記録の検索と絞り込み、日、週、月、年の統計、カテゴリ別とタスク別の集計、マイル、4段階のランク、実績。
- **Windows** トレイ常駐、通知、常に手前に出るミニタイマー、テーマ連動、自動起動（初期設定はオフ）。
- **音** 機内音、エンジン音、雨、ホワイトノイズ、ブラウンノイズを個別に調整。音声ファイルは使わず、その場で合成。
- **集中保護** 指定したアプリやサイトのウィンドウを飛行中だけ最小化。緊急解除あり。

## インストールと更新

必要なもの: Node.js 24 以降、Rust（MSVC）、Visual Studio Build Tools の C++、WebView2（Windows 11 には標準で入っています）。

```powershell
npm.cmd install
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

更新も同じコマンドです。起動中のアプリには終了を頼み、飛行中なら状態を保存してから入れ替えます。管理者権限は使いません。

| もの | 場所 |
| --- | --- |
| アプリ本体 | `%LOCALAPPDATA%\Programs\FocusFlight\FocusFlight.exe` |
| 飛行記録と設定 | `%LOCALAPPDATA%\app.kumoji.focusflight\focusflight.db` |
| ショートカット | デスクトップとスタートメニュー |

## アンインストール

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\FocusFlight\uninstall.ps1"
```

飛行記録と設定は残ります。それも消すときは `-RemoveData` を付けてください（確認が出ます）。

## 使い方の補足

- **ウィンドウを閉じても飛行は続きます。** 飛行中に閉じると画面だけを片づけ、トレイで計時を続けます。飛行していないときに閉じるとアプリは終了します。
- **メモリを抑えたいとき** は、設定で画質を「低」にするか、飛行中にウィンドウを閉じてください（トレイだけなら約5 MB）。
- **スリープと終了中の時間は集中時間に入りません。** 復帰や再起動のあとは一時停止の状態で戻り、理由を表示します。強制終了の場合に失うのは最大で60秒ほどです。
- **1分に満たない飛行は記録しません。** 途中着陸は記録されますが「完了」には数えません。
- **キー操作** スペースで一時停止と再開。地球儀にフォーカスがあるとき矢印キーで回転。

## 集中保護の限界

アプリの強制終了、hosts、ファイアウォール、システム設定の変更は一切しません。対象のウィンドウを最小化するだけなので、次の制約があります。

- 完全な遮断ではありません。タスクマネージャーでこのアプリを終了すれば解除できます。
- サイトの判定は、前面のブラウザのアドレスバーを読む方式です。アドレスバーが隠れている全画面表示などでは判定できません。
- 管理者として実行しているアプリは最小化できません。

## 通信

アプリは何も送信しません。ただし、表示に使う Microsoft の WebView2 が、画面を開いたときに独自に Microsoft へ1件接続します。アプリ側の設定では止められませんでした（[詳細](docs/verification.md)）。

## 開発

```powershell
npm.cmd run tauri dev
```

| 確認 | コマンド |
| --- | --- |
| 型 | `npm.cmd run typecheck` |
| 画面のテスト | `npm.cmd test` |
| Rust | `src-tauri` で `cargo test`、`cargo clippy --all-targets`、`cargo fmt --check` |
| Release（インストーラーなし） | `npm.cmd run tauri build -- --no-bundle` |

設計の理由は [docs/design.md](docs/design.md)、見た目の決まりは [DESIGN.md](DESIGN.md)、実測値は [docs/verification.md](docs/verification.md) にあります。

## 出典

- 地球の画像: NASA Earth Observatory（Blue Marble、Black Marble）。雲は独自に生成。
- 空港データ: [OurAirports](https://ourairports.com/data/)（パブリックドメイン）。
