# 地理データと OSS の調査

確認日はすべて **2026-12-27**。提供元の規約ページを直接読んだ内容だけを書き、読めなかった条件は「未確認」とした。「実測」はその日に数枚のタイルを取得した結果で、性能の保証ではない。法的助言ではない。

前提: 無料の Windows アプリ。有料 API と API キーは使わない。Online HD(オプトイン)は、タイルのストリーミング、上限付き LRU ディスクキャッシュ、1 路線の事前取得を行う。

記号: ○ 規約が認めている / △ 条件付き、または明文がない / × 禁止、または不適。
列: (a) 表示 (b) ディスクキャッシュ (c) 事前取得 (d) 同梱・再配布 (e) 加工

## 1. 結論

| 用途 | 採用 | 補足 |
|---|---|---|
| 日本の写真 | 国土地理院 `seamlessphoto` z14–18 | z2–8 と z9–13 は別データで、追加の出典が要る |
| 世界の写真 z0–8 | GIBS `BlueMarble_ShadedRelief_Bathymetry` | 同梱テクスチャと同系統。`BlueMarble_NextGeneration` は `no-store` を返すので避ける |
| 世界の写真 z8–14 | EOX Sentinel-2 cloudless **2016** `s2cloudless_3857` | CC BY 4.0。2018 年以降の層は使わない |
| 上の予備 | Terrascope WorldCover S2 2021 (z8–14)、GIBS Landsat WELD (z12 まで) | WorldCover は遅い。WELD は古いが条件が最も緩い |
| 標高 | AWS Terrain Tiles `terrarium` z0–15、日本は地理院 `dem*_png` | キー不要 |
| 建物・道路 | OpenFreeMap `planet` z13–14 | 事前取得に数値の上限がある |
| 夜間光 | NASA Black Marble 2016 を**同梱** | GIBS の配信は `no-store` を返すため、ディスクに保存しない |
| 空港 | OurAirports | 採用済み |

不採用: Esri World Imagery、EOX 2018–2025、Copernicus Data Space API、tile.openstreetmap.org、公開 Overpass、NICT ひまわり。

## 2. 優先ソース

### 2.1 比較

| ソース | 解像度 / 最大ズーム | 範囲 | ライセンス | キー・費用 | a | b | c | d | e | 判定 |
|---|---|---|---|---|---|---|---|---|---|---|
| GIBS BlueMarble | 500 m / z8 | 全球、無雲 | NASA(米国内で原則著作権なし) | なし・無料 | ○ | △ | ○ | △ | △ | **採用** |
| GIBS Landsat WELD | 30 m / z12 | 全球の陸 | 同上 | なし・無料 | ○ | △ | ○ | △ | △ | 可能(予備) |
| 地理院 seamlessphoto | z18 で約 0.5 m(緯度 35°) | 日本 | PDL1.0 | なし・無料 | ○ | △ | △ | ○ | ○ | **採用** |
| 地理院 標高タイル | 1 / 5 / 10 m、z17 / 15 / 14 | 日本 | PDL1.0 | なし・無料 | ○ | △ | △ | ○ | ○ | **採用** |
| EOX cloudless 2016 | 10 m / z14 | 全球 | CC BY 4.0 | なし・無料 | ○ | ○ | △ | △ | ○ | **採用** |
| EOX cloudless 2018–2025 | 10 m / z14 | 全球 | CC BY-NC-SA 4.0 | 商用は有料 | △ | △ | △ | × | △ | 不採用 |
| WorldCover S2 (Terrascope) | 10 m / z8–14 | 南緯 60°–北緯 83° | CC BY 4.0 | なし・無料 | ○ | △ | △ | ○ | ○ | 可能(予備) |
| AWS Terrain Tiles | 陸は多くが約 30 m、一部 2–10 m / z15 | 全球、海底を含む | 元データごと | なし・無料 | ○ | △ | △ | ○ | ○ | **採用** |
| OpenFreeMap | ベクター z0–14 | 全球 | ODbL(データ) | なし・無料 | ○ | △ | ○ 上限あり | △ | ○ | **採用** |

(b)(c) の △ は、どれも「禁止の記載はないが、明示の許可もない」という意味。キャッシュは提供元の負荷を減らす方向に働くが、許可と同じではない。

### 2.2 NASA GIBS

| 項目 | 内容 |
|---|---|
| 規約 | [GIBS API Docs](https://nasa-gibs.github.io/gibs-api-docs/): データの全面的で開かれた共有を促進するとし、クライアントでの利用に謝辞を求める。WMTS の Capabilities は Fees、AccessConstraints とも `none` |
| 画像全般 | [NASA 画像ガイドライン](https://www.nasa.gov/nasa-brand-center/images-and-media/): 原則として米国内で著作権の対象外。出典を示し、NASA の推奨と誤解させない。第三者の著作物は個別に表示される。ロゴは対象外 |
| 事前取得 | [Bulk Downloading](https://nasa-gibs.github.io/gibs-api-docs/map-library-usage/): 「大量取得」は 24 時間で 100 万枚を超える計画的な取得で、48 時間前の連絡を求める。その場合も 50 Mbps、500 並列まで。1 路線の事前取得ははるかに小さい |
| 接続 | HTTP/2 非対応。`gibs-a` / `-b` / `-c` は同じサーバーの別名 |
| 未確認 | [Earthdata Data Use Policy](https://www.earthdata.nasa.gov/engage/open-data-services-software-policies/data-use-guidance) は 403 で本文を読めなかった。GIBS 固有の再配布条項も見つからない |

表示する文:

> We acknowledge the use of imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).

使える層(EPSG:3857 の TileMatrixSet。EPSG:4326 では 500 m 層が `500m`、WELD が `31.25m`):

| 層 | TileMatrixSet | 内容 | 実測の Cache-Control |
|---|---|---|---|
| `BlueMarble_NextGeneration` | `GoogleMapsCompatible_Level8` jpg | 2004 年 8 月、無雲 | **`no-store`** |
| `BlueMarble_ShadedRelief` | 同上 | 陰影付き | 3 日 |
| `BlueMarble_ShadedRelief_Bathymetry` | 同上 | 陰影と海底地形付き、無雲 | 3 日 |
| `Landsat_WELD_CorrectedReflectance_TrueColor_Global_Annual` | `GoogleMapsCompatible_Level12` jpg | 最良の観測を画素ごとに選んだ年次合成。既定は 2000-12-01、ほかに 1980 年代と 1990 年前後 | 30 日 |
| `VIIRS_Black_Marble` | `GoogleMapsCompatible_Level8` png | 2012 年と 2016 年 | **`no-store`** |
| `ASTER_GDEM_*_Shaded_Relief` | `GoogleMapsCompatible_Level12` | 陰影図。標高値ではない | 未計測 |
| `HLS_L30` / `HLS_S30`、MODIS・VIIRS の TrueColor | Level12 / Level9 | 日次。**雲が写る**ため地表には不適 | 未計測 |

- WELD は無雲を保証していない。東京付近の z7 に帯状の継ぎ目が見えた。1999–2000 年ごろの景色なので、新しい埋立地や滑走路は写らない。
- URL: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{層}/default/{日付}/{TileMatrixSet}/{z}/{y}/{x}.jpg`(BlueMarble は日付なし)

### 2.3 国土地理院 地理院タイル

| 項目 | 内容 |
|---|---|
| 規約 | [国土地理院コンテンツ利用規約](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html): 別記がない限り[公共データ利用規約 1.0](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0) (PDL1.0)。複製、公衆送信、翻案を認める。出典が必要で、加工したらその旨も書く。加工物を国土地理院の作成と見せてはならない |
| 申請 | [地理院タイル一覧](https://maps.gsi.go.jp/development/ichiran.html): seamlessphoto と標高タイルは「基本測量成果以外で出典の記載のみで利用可能なもの」。リアルタイムの読み込みも出典だけでよい。標準地図と淡色地図は基本測量成果で、保存や同梱には測量法の申請が要る場合がある |
| 保存 | 公式回答([#22](https://github.com/gsi-cyberjapan/gsimaps/issues/22)、[#75](https://github.com/gsi-cyberjapan/gsimaps/issues/75)、2015 年): 基本測量成果以外のタイルは、出所を明示すれば申請は不要。オフライン環境での利用の質問にも同じ扱いを案内 |
| 大量アクセス | [地理院地図 利用規約](https://maps.gsi.go.jp/help/termsofuse.html): 正常な運用を妨げる、またはその恐れがある負荷には、予告なくアクセスを遮断することがある。タイルの数値上限は**未確認**。参考として、標高 API では毎秒 10 回程度なら心配不要と回答([#31](https://github.com/gsi-cyberjapan/gsimaps/issues/31)、2015 年)。[公式ダウンロードツール](https://github.com/gsi-cyberjapan/tdlmn)は、過度な負担を避けるため差分取得を求める |

`https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg` のズーム帯:

| z | 中身 | 範囲 | 権利と、基本の出典に加えて書く文 |
|---|---|---|---|
| 14–18 | 全国最新写真(シームレス) | 日本 | 電子国土基本図、東日本大震災後正射画像、林野庁、地方公共団体等、簡易空中写真、国土画像情報、衛星画像の合成。一部に Landsat 8 と Axelspace GRUS。GRUS を含むタイル(北緯 20°24′28″–20°27′21″、東経 136°3′58″–136°8′25″)だけ「GRUS画像(© Axelspace)」を追記 |
| 9–13 | 全国ランドサットモザイク | 日本 | 「データソース:Landsat8画像(GSI,TSIC,GEO Grid/AIST), Landsat8画像(courtesy of the U.S. Geological Survey), 海底地形(GEBCO)」 |
| 2–8 | 世界衛星モザイク | 全世界(一部除く) | 「Images on 世界衛星モザイク画像 obtained from site https://lpdaac.usgs.gov/data_access maintained by the NASA Land Processes Distributed Active Archive Center (LP DAAC), USGS/Earth Resources Observation and Science (EROS) Center, Sioux Falls, South Dakota, (Year). Source of image data product.」 |

z14 以上だけを使えば、GRUS の小範囲を除いて追加の文は要らない。

標高タイル(PNG、上の一覧ページから):

| ID | 元の間隔 | z |
|---|---|---|
| `dem1a_png` | 1 m | 1–17 |
| `dem5a_png` / `dem5b_png` / `dem5c_png` | 5 m | 1–15 |
| `dem_png` (DEM10B) | 10 m | 1–14 |
| `demgm_png` | 全球の粗いデータ | 0–8 |

- 値: `x = 65536R + 256G + B`。`x < 2^23` なら `h = 0.01x`、`x > 2^23` なら `h = 0.01(x − 2^24)`、`(128,0,0)` は無効([仕様](https://maps.gsi.go.jp/development/demtile.html))。海は無効値なので 0 m として扱う。
- 1 m と 5 m は全国を覆わない。公式の例は 1A → 5A → 5B → 5C → 10B の順に探す。
- テキスト形式(`.txt`)は 2024 年 10 月で更新停止。

表示する文(一覧ページへリンクする):

> 地理院タイル (https://maps.gsi.go.jp/development/ichiran.html)

地形や色を加工したことは別に書く。例: 「地理院タイル(全国最新写真・標高タイル)を加工して作成」。

### 2.4 EOX Sentinel-2 cloudless

| 項目 | 内容 |
|---|---|
| データの条件 | [License Non-Commercial](https://cloudless.eox.at/license-non-commercial): **2016 は CC BY 4.0**、2018–2025 は CC BY-NC-SA 4.0。Capabilities では 2017 の層も CC BY 4.0 だが、東京付近は空白で全球ではなかった(実測) |
| タイルサービスの条件 | [FAQ](https://cloudless.eox.at/documentation/faq): 商用アプリも 2016 の無料エンドポイントを使える。通信量は常識的な範囲に限る。SLA なし。生タイルを独立した GIS データとして再販・再配布しない。2018 年以降の公開エンドポイントは商用の本番アプリでは禁止 |
| 頻度制限 | 数値は非公開。急増すると減速や一時遮断がある。端末へのキャッシュと、まとめて送らず分散することを求めている。[maps.eox.at](https://maps.eox.at/) も、制限時に HTTP エラーや転送を返すと説明 |
| 事前取得 | 利用者が始めるオフラインパックを明確に認めているのは**商用ライセンス**の項。無料エンドポイントでの可否は**未確認**。行うなら小さく、低い並列数で |
| 2018 年以降を避ける理由 | 無料アプリでも、寄付を受けるなら「審査により非商用とみなす場合がある」という扱い。派生物には継承条件(SA)が付く |

- `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg`。製品仕様は z14 まで。z15 以上も返るが拡大画像。
- 実測: 256 px、約 20 KB、1–2 秒、`max-age=604800`(7 日)、CORS あり。

表示する文(2016。2 か所ともリンクにする):

> EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)

### 2.5 ESA WorldCover Sentinel-2 合成

| 項目 | 内容 |
|---|---|
| データの条件 | [WorldCover Data](https://esa-worldcover.org/en/data-access) と [AWS Registry](https://registry.opendata.aws/esa-worldcover-vito-composites/): 無料、CC BY 4.0。2020 年と 2021 年の中央値合成 |
| サービスの条件 | WorldCover のページは、ほかのサイトや GIS から Web Map Service を使えると案内。[Terrascope 利用規約](https://terrascope.be/en/terms-use): 合法で、他の利用者に悪影響がなく、高負荷でサービスを劣化させない限り目的を問わない。予告なしの変更・終了がありうる。キャッシュ、事前取得、数値上限の記載はなく**未確認** |
| WMTS | `https://wmts.terrascope.be/`、層 `esa-worldcover-s2rgbnir-10m-2021-v2_tcc`、`TileMatrixSet=EPSG:3857`、`TileMatrix` は整数の 8–14、`TIME=2021-01-01`。ログイン不要 |
| 実測 | 1 枚 **2–4 秒**(最長 7 秒)。PNG 100–195 KB。JPEG は一覧にないが返り、約 31 KB。`max-age=3600`、CORS あり |
| AWS `esa-worldcover-s2` | 1°×1° の COG、uint16、1 個 500–670 MB。アカウント不要。CORS ヘッダーがないため WebView から直接は読めない。Rust で範囲取得と TIFF 復号が要り、割に合わない |

判定: 可能。EOX が止まったときの予備にする。速度の面から主系には向かない。

> © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium

### 2.6 AWS Terrain Tiles (terrarium)

| 項目 | 内容 |
|---|---|
| 規約 | [AWS Registry](https://registry.opendata.aws/terrain-tiles/) は、ライセンスとして [joerd の attribution.md](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) を指す。元データごとの条件で、多くはパブリックドメイン、CC BY、各国の政府オープンライセンス。利用者自身が各条件を確かめるよう求めている |
| URL | `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`。z15 まで(z16 は 404)。CORS あり |
| 値 | `h = R×256 + G + B/256 − 32768` (m) |
| 解像度 | [data-sources.md](https://github.com/tilezen/joerd/blob/master/docs/data-sources.md): 陸の z7 以上は主に SRTM。30 m 相当は z12 で、それ以上は多くの地域で拡大。海は ETOPO1 の海底地形なので**負の値になる**。海面は 0 で切る |
| 更新 | 2017 年で止まっている。定期更新の予定なし |
| 頻度・保存 | S3 の公開バケット。頻度制限、キャッシュ、一括取得の規則は**未確認**(文書にあるキーは旧 Mapzen サービスのもの) |

必要な出典(原文の一覧。設定画面にまとめて載せる):

> ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736; Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017; Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich; Canada terrain data contains information licensed under the Open Government Licence – Canada; Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers; Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration; Mexico terrain data source: INEGI, Continental relief, 2016; New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved); Norway terrain data © Kartverket; United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved; United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey.

### 2.7 OpenFreeMap

| 項目 | 内容 |
|---|---|
| 規約 | [利用規約](https://openfreemap.org/tos/)(2026-12-19 更新)と [FAQ](https://openfreemap.org/): 無料、キー不要、表示回数とリクエスト数は無制限、商用可、SLA なし。組み込む側は 18 歳以上(利用者の年齢は問わない) |
| 事前取得の上限 | 1 回のダウンロードにつき **3,000 タイル以下、50 MB 以下、並列 4 以下**。アプリを識別できる**固有の User-Agent** が必須。長い経路は複数に分けてよいが、**各回を利用者が開始する** |
| 禁止 | 上のオフライン用ダウンロード以外の、自動的なデータ収集。範囲外は info@openfreemap.org へ相談 |
| キャッシュ | 見たタイルの保存について明文はなく**未確認**。応答は `public, max-age=315360000` で、長期キャッシュを前提にしている |
| データ | OpenMapTiles 形式。`building` は z13–14 で、`render_height`、`render_min_height`、`hide_3d` を持つ。高さは推定を含みうるので実測値として見せない |
| URL | `https://tiles.openfreemap.org/planet` の TileJSON から取得する。日付入りの URL は変わるため固定しない |
| 実測 | 渋谷付近の z14 が 1 枚 569 KB、圧縮時 348 KB。都市部では枚数より先に 50 MB に達しうる |

表示する文(リンク付き。OpenFreeMap の部分は任意、残りは必須):

> OpenFreeMap © OpenMapTiles Data from OpenStreetMap

ODbL: 描画結果は出典の表示でよい。加工した**データベース**を配布すると ODbL の継承が及ぶため、OSM 由来のデータは同梱しない。

## 3. その他の画像

| ソース | 解像度・範囲 | 条件と根拠 | キー | a | b | c | d | e | 判定 |
|---|---|---|---|---|---|---|---|---|---|
| NASA Blue Marble | 500 m、全球無雲 | [NASA 画像ガイドライン](https://www.nasa.gov/nasa-brand-center/images-and-media/)。出典を示し、推奨と誤解させない | 不要 | ○ | ○ | ○ | ○ | ○ | **採用**(同梱済み) |
| NASA Visible Earth | 作品による | 現在は [NASA Science](https://science.nasa.gov/earth/earth-observatory/) へ転送。旧 Image Use Policy の移転先は 404 で、固有条件は**未確認** | 不要 | ○ | ○ | △ | △ | △ | 可能(入手元としてだけ) |
| Landsat 8/9 | 30 m(パンクロ 15 m)、全球の陸 | [USGS](https://www.usgs.gov/faqs/are-there-any-restrictions-use-or-redistribution-landsat-data): 利用と再配布に制限なし。出典の記載を求める。[AWS 版](https://registry.opendata.aws/usgs-landsat/)は**要求者支払い** | AWS は有料 | ○ | ○ | ○ | ○ | ○ | 直接配信は不採用。シーン単位で雲があり、タイルではない |
| Sentinel-2 | 10 m、陸と沿岸 | [Sentinel 法的通知](https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice): 複製、配布、公衆への伝達、改変が自由。[COG の公開バケット](https://registry.opendata.aws/sentinel-2-l2a-cogs/)あり | 不要 | ○ | ○ | ○ | ○ | ○ | 直接配信は不採用。同じ理由で EOX の合成を使う |
| Copernicus Data Space | 10 m など | [規約](https://dataspace.copernicus.eu/terms-and-conditions): Sentinel データは自由だが、利用者登録が必要。[上限](https://documentation.dataspace.copernicus.eu/Quotas.html): Sentinel Hub API は月 10,000 リクエスト | **OAuth 必須** | △ | △ | × | △ | △ | **不採用** |
| Esri World Imagery | 最高 0.15–0.3 m、全球 | [項目ページ](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9): Esri Master Agreement に従う。オフライン用の書き出しは対象外。[契約 E204CW](https://www.esri.com/content/dam/esrisites/en-us/media/legal/ma-translations/english.pdf)(2026-08-14)3.2: データの収集、ダウンロード、保存を原則禁止し、例外は Esri 製品内 | 契約が前提。キーなしで第三者アプリに使えるかは**未確認** | △ | × | × | × | × | **不採用** |

出典: Landsat は「Landsat data courtesy of the U.S. Geological Survey」の形(文言は指定されず、出典を求めるのみ)。Sentinel を加工した場合は「Contains modified Copernicus Sentinel data [Year]」。

## 4. その他の標高

| ソース | 解像度・範囲 | 条件と根拠 | キー | a | b | c | d | e | 判定 |
|---|---|---|---|---|---|---|---|---|---|
| SRTM (SRTMGL1 v3) | 30 m、北緯 60°–南緯 56° | [CMR](https://cmr.earthdata.nasa.gov/search/collections.umm_json?short_name=SRTMGL1): アクセス制約「None」、条件は Earthdata のポリシーを参照(本文は 403 で**未確認**)。joerd の文書は公有とし、USGS への謝辞を載せる | 直接取得の要件は**未確認** | ○ | ○ | △ | △ | △ | Terrain Tiles 経由で使う |
| NASADEM | 30 m | [CMR](https://cmr.earthdata.nasa.gov/search/collections.umm_json?short_name=NASADEM_HGT): 同上 | 同上 | ○ | ○ | △ | △ | △ | 可能だが不要。タイル配信がない |
| Copernicus DEM GLO-30 | 30 m、全球の陸。建物と樹木を含む表面モデル | [ライセンス](https://docs.sentinel-hub.com/api/latest/static/files/data/dem/resources/license/License-COPDEM-30.pdf) 第 4 条: 複製、配布、公衆への伝達、改変が無料。[AWS](https://registry.opendata.aws/copernicus-dem/) はアカウント不要、COG。一部の国のタイルは AWS 版にない | 不要 | ○ | ○ | ○ | ○ | ○ | 可能。同梱標高を作り直すときの候補 |

- Copernicus DEM を加工した場合: 「produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved」
- 配布時はさらに: 「The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30」

## 5. 地理・空港

| ソース | 条件と根拠 | 制限 | a | b | c | d | e | 判定 |
|---|---|---|---|---|---|---|---|---|
| OpenStreetMap データ | [ODbL](https://www.openstreetmap.org/copyright): 複製、配布、改変は自由。出典と ODbL の明示が必要。改変データの配布は同じライセンス | — | ○ | ○ | ○ | △ 継承 | ○ | **採用**(OpenFreeMap 経由) |
| tile.openstreetmap.org | [タイル利用方針](https://operations.osmfoundation.org/policies/tiles/) | 一括取得、事前取得、オフライン利用を**明確に禁止**。キャッシュは必須(ヘッダーに従う、または 7 日以上)。固有の User-Agent | ○ | ○ | × | × | — | **不採用**。写真でもない |
| Overpass API | [公式文書](https://dev.overpass-api.de/overpass-doc/en/preface/commons.html): 目安は 1 日 10,000 リクエスト、1 GB。[Wiki](https://wiki.openstreetmap.org/wiki/Overpass_API): 商用アプリでの利用はほぼすべて方針違反とする公開サーバーがある | 共有資源で、配布アプリの基盤には向かない | △ | △ | × | △ 継承 | ○ | **不採用** |
| Natural Earth | [規約](https://www.naturalearthdata.com/about/terms-of-use/): 公有。改変も電子配布も許可不要で、出典も任意 | 1:10m まで | ○ | ○ | ○ | ○ | ○ | 可能。海岸線や湖の同梱に |
| OurAirports | [データページ](https://ourairports.com/data/): 公有、無保証、毎晩更新。GitHub は Unlicense | — | ○ | ○ | ○ | ○ | ○ | **採用**(同梱済み) |

- OSM の表示: 「© OpenStreetMap contributors」または「© OpenStreetMap」。[帰属ガイドライン](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines)は、ゲームとシミュレーションでは起動画面、ゲーム画面、クレジット、メニューのどれでもよいとする。詳しい情報も見つけられる場所に置く。
- 任意表示: 「Made with Natural Earth.」

## 6. 夜間光・雲・気象

| ソース | 解像度・範囲 | 条件と根拠 | a | b | c | d | e | 判定 |
|---|---|---|---|---|---|---|---|---|
| Black Marble 2016 画像 | 500 m(センサー 750 m)、全球無雲 | NASA 画像ガイドライン | ○ | ○ | ○ | ○ | ○ | **採用**(同梱。現在は 3600×1800) |
| GIBS `VIIRS_Black_Marble` | 500 m、z8、1 枚約 110 KB | 規約は 2.2。ただし試した全タイルが `Cache-Control: no-store` | ○ | × 指示に従う | × | — | ○ | 可能(メモリ内だけ) |
| Black Marble VNP46A4 | 0.0042°(約 500 m)、年次 | [CMR](https://cmr.earthdata.nasa.gov/search/collections.umm_json?short_name=VNP46A4): `FreeAndOpenData: true`。HDF 形式 | ○ | ○ | △ | △ | △ | 可能。同梱画像を作り直すとき |
| GIBS VIIRS DayNightBand | z8、日次 | 月光と雲が写る | ○ | △ | ○ | △ | △ | 不採用(用途に合わない) |
| GIBS 雲画像 | ひまわり赤外 z6・可視 z7、GOES GeoColor z7、10 分ごと | 規約は 2.2 | ○ | △ | ○ | △ | △ | 可能。現実の雲を出すならここ |
| NOAA GFS / GOES (AWS) | GFS は全球の格子 | [Registry](https://registry.opendata.aws/noaa-gfs-bdp-pds/): 自由に利用可。出典を求め、推奨の示唆と、改変データを原本と称することは不可 | ○ | ○ | ○ | ○ | ○ | 可能。GRIB2 の復号が要る |
| NWS API | 米国のみ | [文書](https://www.weather.gov/documentation/services-web-api): 無料、User-Agent 必須、上限は非公開 | ○ | ○ | △ | ○ | ○ | 不採用(範囲が狭い) |
| ひまわり (NOAA AWS) | 東アジア、西・中央太平洋 | [Registry](https://registry.opendata.aws/noaa-himawari/): 自由に利用可。NOAA と JMA の出典を求める | ○ | ○ | ○ | ○ | ○ | 可能。生データの処理が重い |
| ひまわり(気象庁サイト) | 同上 | [利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html): PDL1.0。[トゥルーカラー再現画像](https://www.data.jma.go.jp/sat_info/himawari/TCR.html)は説明文、または関係 3 機関の名称を表示 | ○ | △ | △ | ○ | ○ | 可能。安定したタイル API かは**未確認** |
| ひまわり (NICT) | 同上 | 規約の本文を見つけられず、すべて**未確認** | ? | ? | ? | ? | ? | **不採用** |

初版の天候は計算で作る雲にとどめる。実データを使う場合は、画面で「実況」と「シミュレーション」を区別する。

## 7. OSS

サイズは jsDelivr と esm.sh の配布物を測った概算(最小化 / gzip)。three.js 0.188 は `three.core.min.js` と `three.module.min.js` の合計。

| OSS | ライセンス | 最新版 | サイズ | このアプリで置き換えるもの | 判定 |
|---|---|---|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | MIT | 0.188.0 (2026-12-21) | 827 KB / 198 KB | 使用中 | **採用** |
| [CesiumJS](https://github.com/CesiumGS/cesium) | Apache-2.0 | 1.148.1 (2026-12-02) | 6.1 MB / 1.8 MB | レンダラー、カメラ、大気、地形のすべて | 不採用。描画が二重になる |
| [WebWorldWind](https://github.com/NASAWorldWind/WebWorldWind) | Apache-2.0 | npm 0.11.1 (2025-09-29) | 1.5 MB / 352 KB | 同上 | 不採用。二重で、開発も低調 |
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | BSD-3 | 6.23.1 (2026-12-21) | 本体とワーカーで 1.5 MB / 414 KB | 地図描画、ベクタータイル処理 | 不採用。機窓の視点と独自の空に合わない |
| [3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS) | Apache-2.0 | 0.5.5 (2026-12-15) | 112 KB / 33 KB(three 別) | LOD の選択と読み込み | 保留。キー不要で使える 3D Tiles がなければ利点が小さい。自前の四分木が難航したら再検討 |
| [geo-three](https://github.com/tentone/geo-three) | MIT | npm 0.1.15 (2024-10-13) | 82 KB(未最小化)/ 15 KB | 平面地図の四分木 | 不採用。球面でなく、更新も少ない。LOD の考え方だけ参考 |
| [geotiff.js](https://github.com/geotiffjs/geotiff.js) | MIT | 3.0.5 (2026-03-11) | 579 KB / 210 KB | なし。採用タイルは PNG と JPEG | 不採用。同梱データの作成時だけ候補 |
| [PMTiles](https://github.com/protomaps/PMTiles) | BSD-3、仕様は公有 / CC0 | npm 4.5.0 (2026-08-10) | 20 KB / 8 KB | なし。キャッシュは Rust 側のファイル | 不採用。世界規模の同梱はしない |
| [FlightGear](https://gitlab.com/flightgear/flightgear) | **GPL-2.0 以降** | 最新リリースは**未確認** | ネイティブアプリ | — | 不採用。コードを取り込んで配布すると、アプリ全体に GPL が及ぶ。考え方を読むだけにとどめ、コードや素材は写さない |
| [ourairports-data](https://github.com/davidmegginson/ourairports-data) | Unlicense(公有) | 毎日更新 | データのみ | 使用中 | **採用** |

追加の候補: `@mapbox/vector-tile` 3.0.0 と `pbf` 5.2.1(どちらも BSD-3、合計 15 KB / 5 KB)。OpenFreeMap の建物を読むのに要る。Rust 側で復号するなら不要。

**CesiumJS と Cesium ion は別の契約。** CesiumJS は Apache-2.0 で、ion がなくても使える。[ion の規約](https://cesium.com/legal/terms-of-service/)はアカウントを必要とし、2.2.2 で出力データの保存とオフライン利用を禁じる(他の通信も扱う汎用キャッシュは可)。2.2.3 で「Cesium ion」ロゴの表示を求める。[無料枠](https://cesium.com/platform/cesium-ion/pricing/)の配信は月 15 GB。オフラインを持つこのアプリには使えない。

## 8. 推奨

1. **新しい描画エンジンは入れない。** three.js 上の自前の四分木で足りる。必要なら `pbf` と `vector-tile` だけを足す。
2. **取得は Rust に集める。** 固有の User-Agent、ホストごとの並列数、キャッシュの上限を 1 か所で守れる。User-Agent に個人情報は入れない。
3. **並列数**: OpenFreeMap は 4 以下(規約)。地理院、EOX、Terrascope も 4 以下を勧める(自主的な値)。429、5xx、転送には間隔を延ばして再試行し、同梱テクスチャで続ける。
4. **キャッシュ**（2027-01-01 から）: `no-store`、`private`、`no-cache`、`must-revalidate` のどれかがあれば保存しない。毎回の確認を求められても、通信のない飛行中には応えられないため。それ以外は期限まで使い、期限後は取り直す。取り直せないときだけ期限切れを使う（RFC 9111 4.2.4 が、切断時に認める使い方）。
   当初の案: `Cache-Control` の期限後は ETag か Last-Modified で再検証する。`no-store` は保存しない。
5. **事前取得**: 利用者の操作ごとに 1 回。建物は両空港の周辺だけにし、3,000 枚・50 MB の手前で止める。巡航区間は z8–10 程度の写真と標高にする。EOX は事前取得の許可が未確認なので、公開前に cloudless@eox.at に確認するか、巡航区間を GIBS に替える。
6. **同梱**は NASA、NOAA、OurAirports、Natural Earth に限る。EOX、地理院、OSM のデータは入れない。
7. **出典**: 表示中のソースの短い名前を窓の隅に、全文とリンクを設定の「データ提供元」に置く。
8. **止まる前提で作る。** 無料のサービスに SLA はない。ソースごとに無効化と予備への切り替えができるようにする。

公開前に残る確認: Earthdata Data Use Policy の本文(403)、EOX 無料エンドポイントの事前取得、Terrascope と AWS Terrain Tiles のキャッシュと頻度、地理院タイルの数値上限、NICT の規約。

## 9. 実際に採用したもの(2.0.0)

調査の結論(1 章)から変えた点を含む。実装は `src-tauri/src/tiles.rs`、画面側は `src/flight/tiles.ts` と `src/globe/`。

| 種類 | 提供元 | ズーム | 保存 | 事前取得 |
|---|---|---|---|---|
| 写真(世界の低倍率) | GIBS `BlueMarble_ShadedRelief_Bathymetry` | 3–8 | する | する |
| 写真(世界) | EOX Sentinel-2 cloudless 2016 | 9–14 | する | **しない**(許可を確認できないため) |
| 写真(日本) | 地理院 `seamlessphoto` | 14–16 | する | する |
| 標高 | AWS Terrain Tiles `terrarium` | 3–12 | する | する |
| 夜間光 | GIBS `VIIRS_Black_Marble` 2016 | 7–8 | **しない**(`no-store`) | しない |
| 建物 | OpenFreeMap z14 | 14 | する | しない |
| 通信しないとき | 同梱の Blue Marble、Black Marble、標高(粗い) | — | 同梱 | — |

- 地理院の標高タイルと、予備に挙げた WELD と WorldCover は使っていない。画像が届かない場所は同梱の画像で描く。
- 保存期間は応答の `Cache-Control` に従う。期限を過ぎたら取り直し、取り直せないときだけ古いものを使う。2026-12-27 の実測では、GIBS の Blue Marble は 3 日(259,200 秒)。
- 通信は利用者が同意したときだけ。1 つの提供元に同時に 4 本まで。失敗した提供元は 20 秒休ませる。
- 標高データには、平地に 1,000 m を超える値が 1 画素だけ混じる場所がある。読み込むときに周囲の中央値へ直す(`smooth`)。
- 高さの記録がない建物は、床面積から推定した高さで描く。壁と窓は手続き生成。10 m より細かい地表の粒(日本以外の低空)も手続き生成で、実測ではない。
