export const carriers = ["ヤマト運輸", "佐川急便", "日本郵便", "その他"] as const;
export const issues = ["誤配送", "破損", "紛失", "配送遅延", "返品", "交換", "再配送"] as const;
export const labels = {
  carrier: "配送会社設定", hold: "出荷保留", release: "保留解除", request: "住所変更申請",
  approve: "住所変更承認", reject: "住所変更却下", incident: "配送トラブル", resolve: "対応完了",
};
export type Shipping = {
  version: number;
  carrier?: typeof carriers[number];
  hold: boolean;
  requested?: string;
  issue?: typeof issues[number];
};
export function trackingLink(carrier: Shipping["carrier"], number: string) {
  const digits = number.replaceAll("-", "");
  if (!/^\d{8,14}$/.test(digits)) return;
  if (carrier === "ヤマト運輸") return "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?type=1&no01=" + digits;
  if (carrier === "佐川急便") return "https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=" + digits;
  if (carrier === "日本郵便") return "https://trackings.post.japanpost.jp/services/srv/search/direct?locale=ja&reqCodeNo1=" + digits;
}
export function stopped(state: Shipping) {
  return Boolean(state.hold || state.requested || state.issue);
}
