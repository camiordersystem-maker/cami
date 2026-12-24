# 検証環境の操作・定期再送（2026-12-24）

対象：cami-order-system-staging / Neon staging。実機ではなく375pxのChromiumタッチ環境。
## 定期実行
新規の試験注文で送信前の通信障害を模擬し、初回waiting・再試行可能時刻13:14:30 JSTを確認。13:17:20には待機中、13:17:50にはsent、試行2回、本文消去。検証グループで1件のみ受信を確認。
この試験はローカルタイマーではなくCloudflareの17 * * * *で実行。通常通知を有効化せず、検証IDに限定した一時ハンドラと専用文面を使用した。検証Bot、グループ、送信可能数を照合。通常注文全体の通知・実際の外部障害は試験していない。中間版07cc0bbbには戻さない。

## 画面別ボタン数
初期表示のmain内の可視buttonとrole=buttonを列挙し、タップ。非GETはブラウザで遮断（ログイン・ログアウト等の専用操作を除く）。タップ成功は書き込みの成功を意味しない。リンク、全データ状態、全ダイアログの組み合わせの網羅ではない。動的URLは試験注文・会員・請求を使用。

|経路|表示|無効|初回タップ成功|
|---|---:|---:|---:|
|/account|1|0|1|
|/addresses|5|0|5|
|/admin/administrators|14|0|14|
|/admin/announcements|1|0|1|
|/admin/audit-logs|52|1|29|
|/admin/dashboard|0|0|0|
|/admin/feature-flags|0|0|0|
|/admin/help|1|0|1|
|/admin/help/admin-overview|0|0|0|
|/admin/inventory|5|0|5|
|/admin/invoices|1|0|1|
|/admin/invoices/:i|4|1|3|
|/admin/members|0|0|0|
|/admin/members/:m|3|1|2|
|/admin/members/new|1|0|1|
|/admin/operations|2|0|2|
|/admin/orders|1|0|1|
|/admin/orders/:o|3|1|2|
|/admin/orders/:o/delivery-note|1|0|1|
|/admin/products|9|0|9|
|/admin/ranks|3|0|3|
|/admin/settings|1|0|1|
|/admin/terms|2|0|2|
|/announcements|1|0|1|
|/dashboard|1|0|1|
|/help|1|0|1|
|/help/getting-started|0|0|0|
|/invoices/:i|2|0|2|
|/orders|0|0|0|
|/orders/:o|1|0|1|
|/orders/:o/invoice|1|0|1|
|/products|10|5|5|
|/terms|0|0|0|

監査ログの22件は絞り込み後の一覧更新で位置が変わった。scripts/check-staging-audit.mjs で50件全てを対象ID一致確認→条件クリア→元の行数を待つ手順で再試験。前後ページも確認。同一GETの応答のみ試験内で再使用し、異なる19条件をオンライン取得。
商品・管理者・ランク・配送先のフォームを開いてキャンセル。数量増減、配送先選択、注文確認、商品選択へ戻る、確定リクエスト遮断、ログアウト、空欄登録拒否を追加確認。専用アカウントで発注→配送→請求→入金のAPI試験も実施。

## 再検証結果
- 本部21・店舗12画面、127件中初期無効9件。有効118件は監査ログの再試験を含めタップ確認済み。登録ページの必須欄と両ロールのログアウトも確認。
- 最終版 dd5a6a85-098d-4046-a4c9-cb4d8ca87d05：一時Cron分岐なし、毎時17分、通常注文・配送通知OFF、gzip 2602.71 KiB。
- 監査ログ取得をブラウザ側で一度遮断。誤った空表示なし、再読込復帰、50件の抽出・解除とページ移動成功。登録フォーム4種の取消、商品選択へ戻る高さ44px（旧20px）、数量変更・注文確認・戻る・送信遮断、ログアウト、空欄登録拒否も再確認。
- 既存回帰テスト、変更対象Lint、型検査を含むビルド合格。試験データ削除後、退避した29表の全行一致。
