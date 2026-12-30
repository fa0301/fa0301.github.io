# fa0301.github.io

デジタルマーケティング業務に役立つ、ブラウザだけで使えるウェブツールの公開サイト。
GitHub Pagesで https://fa0301.github.io/ に公開している。`master`へのpushがそのまま本番公開になる。

このファイルも公開リポジトリに含まれる。APIキー、個人情報、非公開の予定は書かない。

## 構成

- `index.html`: トップページ。ツールの一覧
- `utm/`: UTMパラメータ・QRコード作成ツール。新しいツールを作るときの手本にする
  - `utm/qrcode.js`: 外部ライブラリ(MIT)。編集せず、ライセンス表記も消さない
- `diff/`: テキスト比較ツール
- `inspector/`: Marketing Technology Inspector。入力されたサイトで使われているツールを調べる。判定ルールはページ内の`RULES`にある
- `workers/inspector/`: `inspector/`が使う中継サーバー(Cloudflare Workers、`api.kim-nj.cc`)。サイトには出さない。`master`へのpushでは反映されず、`wrangler deploy`で別に公開する
- `sitemap.xml`、`robots.txt`: 検索エンジン向けのファイル。サイトマップにはトップページとツールだけを載せ、テスト用ページは載せない
- `_config.yml`: GitHub Pagesの設定。サイトに出さないファイルを`exclude`に書く(このファイルも対象)
- 上記以外: 2020〜2023年の学習・計測テスト用ページ。入口は`tests.html`
  - `html`、`css`、`javascript`、`ajax`、`welcome`、`testcontents`、`list`は拡張子がないが、`tests.html`が読み込むファイルなので、消したり改名したりしない
  - 依頼がない限り変更しない。古い書き方(jQuery、タブインデントなど)を新しいページに持ち込まない

`index.html`にある`#!`の転送処理は、旧トップページへのリンクを引き継ぐためのもの。消さない。

## ツールを追加するとき

1. `<ツール名>/index.html`を作る。フォルダ名は短い英小文字にする
2. `index.html`の`<ul class="tools">`に`<li>`を追加し、`<ツール名>/`へリンクする
3. ツールのページと一覧で、ツール名と説明が食い違わないようにする
4. 下の共通ヘッダーと共通フッターを入れる
5. `sitemap.xml`にツールのURLを追加する

### 共通ヘッダー・フッター

トップページとすべてのツールページに、ブログ(https://blog.kim-nj.cc/)とそろえたヘッダーとフッターを付ける。文言とリンク先は変えない。

```html
    <header class="site-header">
        <a class="site-top" href="https://kim-nj.cc/">kim-njのサイト</a>
        <nav aria-label="サイト全体">
            <a href="https://blog.kim-nj.cc/">ブログ</a>
            <a href="/">ウェブツール</a>
        </nav>
    </header>
    <main>…</main>
    <footer class="site-footer">
        <nav aria-label="フッター">
            <a href="https://kim-nj.cc/">kim-njのサイト</a>
            <a href="https://blog.kim-nj.cc/">ブログの記事一覧</a>
            <a href="/">ウェブツール一覧</a>
        </nav>
        <p>アクセス状況の計測にGoogle アナリティクス・Microsoft Clarityを使用しています。</p>
    </footer>
```

- ヘッダーは`<main>`の直前、フッターは`</main>`の直後に置く
- トップページだけ、ヘッダーの「ウェブツール」に`aria-current="page"`を付ける
- CSSは`utm/index.html`の`.site-header`と`.site-footer`の部分、`body`と`main`の指定をコピーする。`.site-header`の`max-width`だけは、そのページの`main`に合わせる
- 変更するときは、トップページ、すべてのツールページ、この項目を同時に直す

## HTML・CSS・JavaScript

- ビルドもパッケージ管理も使わない、静的なHTML/CSS/JavaScriptで作る
- CSSとJavaScriptは、そのページのHTML内に書く
- 外部ライブラリはなるべく使わない。必要ならCDNではなくツールのフォルダに置き、ライセンスを確認する。追加前に確認を取る
- インデントは半角スペース4つ
- `<html lang="ja">`、charset、viewport、`<title>`、`<meta name="description">`を入れる。`<h1>`は1ページに1つ
- 色は`:root`のCSS変数(`--bg`、`--panel`、`--text`、`--accent`など)で指定し、既存ページと値をそろえる
- ライトとダークの両方の配色と、スマートフォンの幅に対応する
- 入力欄には`<label>`を付け、キーボードだけでも操作できるようにし、フォーカス表示を消さない
- 入力値を画面に出すときは`innerHTML`ではなく`textContent`を使う
- コメントは日本語で、コードから読み取れない理由だけを書く

## 計測とプライバシー

- 公開ページには、既存ページと同じGoogle タグマネージャーのコード(`GTM-P4VT7G54`)を`<head>`の先頭と`<body>`の直後に入れる
- Google アナリティクスとMicrosoft Clarityで計測していることをページ内に書く(共通フッターに含まれる)
- ツールの入力内容は外部に送信しない。`dataLayer`にも入れない
  - Microsoft Clarityは画面の文字も記録する。入力内容や、そこから作った結果・履歴を表示する要素には`data-clarity-mask="true"`を付ける
  - マスクしてもSVG要素の図形データは送られるので、入力内容から作った図(QRコードなど)は`<img>`で表示する
  - 例外は`inspector/`だけ。入力されたドメインやURLを`api.kim-nj.cc`へ送ることを認め、そのことをページ内に書く。次の条件を守る
    - 中継サーバーは入力内容や調べたサイトを保存せず、ログにも残さない(トレースも有効にしない)
    - HTML本文、Cookieの値、URLのクエリは返さず、判定に必要な手がかりだけを返す
    - 回数制限、内部アドレスの拒否、取得サイズの上限を外さない
    - 調べたサイトへのリンクを結果に置かない(クリック計測でURLがGoogle アナリティクスに送られるため)
- データを保存する場合は`localStorage`を使い、このブラウザにだけ保存されることをページ内に書く。キーはツールごとに固有の名前にする(例: `utm-tool-history`)

## 文章

- 画面の文章は日本語の「です・ます」調で、短く具体的に書く
- エラー文には、何が問題で、どう直せばよいかを書く

## 確認とGit

- 自動テストはない。変更したページをブラウザで開き、主な操作、コンソールエラー、スマートフォン幅、ライト/ダークの表示を確認する
- コミットとpushは、依頼されたときだけ行う
- コミットメッセージは英語で短く書く(例: `add UTM parameter builder with QR code`)
