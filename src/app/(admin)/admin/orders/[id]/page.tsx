"use client";
import { ShippingPanel } from "@/components/ShippingPanel";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { formatCurrency, formatDateTime, ORDER_STATUS_LABEL, ORDER_STATUS_COLOR, PAYMENT_STATUS_LABEL, PAYMENT_STATUS_COLOR } from "@/lib/utils";
import { apiErrorMessage } from "@/lib/client-api";
import { useConfirm } from "@/lib/useConfirm";
import { useAdminRole } from "@/lib/useAdminRole";

type OrderDetail = {
  id: string;
  orderNo: string;
  status: string;
  total: number;
  subtotal: number;
  taxAmount: number;
  taxRate: string | number;
  paymentStatus: string;
  trackingNumber: string | null;
  cancelReason: string | null;
  memo: string | null;
  createdAt: string;
  updatedAt: string;
  member: { companyName: string; email: string; contactName: string } | null;
  address: { label: string; recipientName: string; postalCode: string; prefecture: string; address1: string; address2?: string | null; phone: string } | null;
  items: { id: string; productName: string; boxes: number; bottlesPerBox: number; unitPricePerBox: number; rateApplied: number; subtotal: number }[];
};

const TRANSITIONS: Record<string, { label: string; next: string; color: string }[]> = {
  pending: [
    { label: "注文を確認する", next: "confirmed", color: "bg-blue-600 hover:bg-blue-700 text-white" },
    { label: "キャンセル", next: "cancelled", color: "bg-red-50 hover:bg-red-100 text-red-700 border border-red-200" },
  ],
  confirmed: [
    { label: "発送済みにする", next: "shipped", color: "bg-purple-600 hover:bg-purple-700 text-white" },
    { label: "キャンセル", next: "cancelled", color: "bg-red-50 hover:bg-red-100 text-red-700 border border-red-200" },
  ],
  shipped: [
    { label: "配達完了にする", next: "delivered", color: "bg-green-600 hover:bg-green-700 text-white" },
  ],
  delivered: [],
  cancelled: [],
  cancel_requested: [],
};

export default function AdminOrderDetailPage() {
  const { id } = useParams() as { id: string };
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [trackingReason, setTrackingReason] = useState("");
  const [trackingInput, setTrackingInput] = useState("");
  const [cancelReasonInput, setCancelReasonInput] = useState("");
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const { confirmAsync, ConfirmDialog } = useConfirm();
  const { isViewer } = useAdminRole();

  const [shippingVersion,setShippingVersion] = useState(0);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const res = await fetch(`/api/admin/orders/${id}`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!active) return;
        setOrder(data);
        setTrackingInput(data.trackingNumber ?? "");
        setTrackingReason("");
      } catch {
        if (active) setOrder(null);
      } finally {
        if (active) setLoading(false);
      }
    }
    void read();
    return () => { active = false; };
  }, [id, refresh]);

  async function mutate(path: string, options: RequestInit, success: string) {
    setUpdating(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/orders/${id}${path}`, { ...options, signal: AbortSignal.timeout(15000) });
      if (res.status >= 500 || res.redirected) throw new Error();
      const data = await res.json();
      if (!res.ok) {
        setMessage({ text: apiErrorMessage(data, "処理できませんでした。最新の状態を確認してください。"), ok: false });
        return;
      }
      setMessage({ text: success, ok: true });
      setLoading(true);
      setRefresh(n => n + 1);
    } catch {
      setOrder(null);
    } finally {
      setUpdating(false);
    }
  }

  async function handleCancelApprove() {
    if (await confirmAsync("キャンセルを承認しますか？在庫が戻されます。"))
      await mutate("/cancel-approve", { method: "POST" }, "キャンセルを承認しました");
  }

  async function handleCancelReject() {
    if (await confirmAsync("キャンセル申込を拒否しますか？注文は元のステータスに戻ります。"))
      await mutate("/cancel-reject", { method: "POST" }, "キャンセル申込を拒否しました");
  }

  async function patch(body: Record<string, unknown>) {
    if (typeof body.trackingNumber === "string" && order?.trackingNumber && body.trackingNumber.trim() !== order.trackingNumber) {
      if (!trackingReason.trim()) { setMessage({ text: "訂正理由を入力してください", ok: false }); return; }
      body.trackingReason = trackingReason.trim();
    }
    await mutate("", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, shippingVersion }),
    }, "更新しました");
  }

  async function updateStatus(nextStatus: string) {
    if (!(await confirmAsync(`ステータスを「${ORDER_STATUS_LABEL[nextStatus]}」に変更しますか？`))) return;
    if (nextStatus === "cancelled") {
      setShowCancelForm(true);
      return;
    }
    const body: Record<string, string> = { status: nextStatus };
    if (nextStatus === "shipped") {
      if (!trackingInput.trim()) {
        setMessage({ text: "発送済みにするには追跡番号を入力してください", ok: false });
        return;
      }
      body.trackingNumber = trackingInput;
    }
    await patch(body);
  }

  async function confirmCancel() {
    if (!cancelReasonInput.trim()) {
      setMessage({ text: "キャンセル理由を入力してください", ok: false });
      return;
    }
    await patch({ status: "cancelled", cancelReason: cancelReasonInput });
    setShowCancelForm(false);
  }

  if (loading) return <div className="flex items-center justify-center h-64 text-slate-400 text-sm">読み込み中...</div>;
  if (!order) return <div role="alert" className="py-10 text-center">
    注文の状態を確認できません。再処理せず、最新の状態を確認してください。
    <button className="block mx-auto min-h-11 text-blue-700 underline" onClick={() => { setLoading(true); setRefresh(n => n + 1); }}>注文を再取得</button>
  </div>;

  const transitions = TRANSITIONS[order.status] ?? [];
  const taxRate = typeof order.taxRate === "string" ? parseFloat(order.taxRate) : (order.taxRate ?? 0);
  const taxRatePercent = Math.round(taxRate * 100);

  return (
    <div>
      {ConfirmDialog}
      <div className="mb-6 flex items-center gap-3">
        <Link href="/admin/orders" className="inline-flex min-h-11 items-center text-slate-500 hover:text-slate-700 text-sm">← 注文一覧</Link>
        <span className="text-slate-300">/</span>
        <span className="text-sm text-slate-700 font-medium">{order.orderNo}</span>
        <div className="ml-auto flex items-center gap-3">
          <Link href={`/admin/audit-logs?targetType=order&targetId=${order.id}`} className="inline-flex min-h-11 items-center text-xs text-slate-400 hover:text-slate-600 hover:underline">
            変更履歴を見る
          </Link>
          <Link
            href={`/admin/orders/${order.id}/delivery-note`}
            className="inline-flex min-h-11 items-center text-sm text-slate-600 border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 rounded-lg transition-colors"
          >
            納品書を印刷
          </Link>
        </div>
      </div>

      {message && (
        <div className={`mb-4 px-4 py-3 rounded-xl text-sm border ${message.ok ? "bg-green-50 border-green-200 text-green-700" : "bg-red-50 border-red-200 text-red-700"}`}>
          {message.text}
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{order.orderNo}</h1>
          <p className="text-slate-500 text-sm mt-1">{formatDateTime(order.createdAt)}</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-sm font-medium px-3 py-1.5 rounded-full ${ORDER_STATUS_COLOR[order.status]}`}>
            {ORDER_STATUS_LABEL[order.status]}
          </span>
          <span className={`text-xs font-medium px-2.5 py-1 rounded-full ${PAYMENT_STATUS_COLOR[order.paymentStatus] ?? "bg-gray-100 text-gray-600"}`}>
            {PAYMENT_STATUS_LABEL[order.paymentStatus] ?? order.paymentStatus}
          </span>
        </div>
      </div>

      {/* Cancel form */}
      {showCancelForm && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-5 mb-6">
          <p className="text-sm font-semibold text-red-800 mb-3">キャンセル確認</p>
          <textarea
            value={cancelReasonInput}
            onChange={(e) => setCancelReasonInput(e.target.value)}
            placeholder="キャンセル理由（必須）"
            rows={2}
            className="w-full text-sm border border-red-300 rounded-lg px-3 py-2 mb-3 focus:outline-none focus:ring-2 focus:ring-red-400 bg-white resize-none"
          />
          <div className="flex gap-3">
            <button onClick={confirmCancel} disabled={updating} className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium disabled:opacity-50">
              {updating ? "処理中..." : "キャンセルする"}
            </button>
            <button onClick={() => setShowCancelForm(false)} className="px-4 py-2 text-slate-600 hover:text-slate-800 text-sm">戻る</button>
          </div>
        </div>
      )}

      {/* Cancel requested action panel */}
      {["pending","confirmed","shipped","delivered"].includes(order.status) &&
        <ShippingPanel key={id} id={id} status={order.status} number={order.trackingNumber} admin viewer={isViewer} onVersion={setShippingVersion} />}

      {order.status === "cancel_requested" && !isViewer && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-5 mb-6">
          <p className="text-sm font-semibold text-red-800 mb-1">キャンセル申込があります</p>
          {order.cancelReason && (
            <p className="text-sm text-red-700 mb-3">申込理由：{order.cancelReason}</p>
          )}
          <p className="text-xs text-red-600 mb-4">承認すると在庫が注文数量分返却されます。</p>
          <div className="flex gap-3">
            <button
              onClick={handleCancelApprove}
              disabled={updating}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-medium disabled:opacity-50"
            >
              {updating ? "処理中..." : "承認する（キャンセル確定）"}
            </button>
            <button
              onClick={handleCancelReject}
              disabled={updating}
              className="px-4 py-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-sm font-medium disabled:opacity-50"
            >
              拒否する
            </button>
          </div>
        </div>
      )}

      {order.cancelReason && order.status !== "cancel_requested" && (
        <div className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm text-gray-600 mb-6">
          <span className="font-medium">キャンセル理由：</span>{order.cancelReason}
        </div>
      )}

      {/* Actions */}
      {transitions.length > 0 && !isViewer && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 mb-6">
          <h2 className="font-semibold text-slate-900 mb-4 text-sm">ステータス操作</h2>
          {(order.status === "confirmed" || order.status === "shipped") && (
            <div className="mb-4">
              <label className="block text-xs font-medium text-slate-700 mb-1.5">追跡番号（発送時必須）</label>
              <div className="flex gap-2">
                <input
                  aria-label="追跡番号" maxLength={100}
                  value={trackingInput}
                  onChange={(e) => setTrackingInput(e.target.value)}
                  placeholder="例：123456789012"
                  className="min-w-0 flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button onClick={() => patch({ trackingNumber: trackingInput })} disabled={updating || !trackingInput.trim()} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-sm font-medium text-slate-700">
                  保存
                </button>
              </div>
              {order.trackingNumber && trackingInput.trim() !== order.trackingNumber && (
                <input aria-label="訂正理由" placeholder="訂正理由（必須）" maxLength={200} value={trackingReason}
                  onChange={e => setTrackingReason(e.target.value)} className="mt-2 min-h-11 w-full rounded-lg border px-3" />
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            {transitions.map((t) => (
              <button key={t.next} onClick={() => updateStatus(t.next)} disabled={updating}
                className={`px-5 py-2.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${t.color}`}>
                {updating ? "処理中..." : t.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Payment Status */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 mb-6">
        <h2 className="font-semibold text-slate-900 mb-4 text-sm">支払い状況</h2>
        {isViewer ? (
          <span className={`text-sm font-medium px-3 py-1.5 rounded-full ${PAYMENT_STATUS_COLOR[order.paymentStatus] ?? "bg-gray-100 text-gray-600"}`}>
            {PAYMENT_STATUS_LABEL[order.paymentStatus] ?? order.paymentStatus}
          </span>
        ) : (
          <div className="flex flex-wrap gap-3">
            {(["unpaid", "paid", "overdue"] as const).map((s) => (
              <button
                key={s}
                onClick={() => patch({ paymentStatus: s })}
                disabled={updating || order.paymentStatus === s}
                className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors disabled:opacity-50 ${
                  order.paymentStatus === s
                    ? "bg-slate-800 text-white border-slate-800"
                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                }`}
              >
                {PAYMENT_STATUS_LABEL[s]}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Order Items */}
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-white rounded-xl border border-slate-200">
            <div className="px-6 py-4 border-b border-slate-100 font-semibold text-slate-900">注文商品</div>
            <div className="divide-y divide-slate-100">
              {order.items.map((item) => (
                <div key={item.id} className="px-6 py-4 flex justify-between items-start">
                  <div>
                    <div className="font-medium text-sm text-slate-900">{item.productName}</div>
                    <div className="text-xs text-slate-500 mt-1">{item.boxes} 箱 × {item.bottlesPerBox} 本/箱</div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      掛け率 {Math.round(Number(item.rateApplied) * 100)}%　単価 {formatCurrency(item.unitPricePerBox)}/箱
                    </div>
                  </div>
                  <div className="font-semibold text-sm text-slate-900">{formatCurrency(item.subtotal)}</div>
                </div>
              ))}
            </div>
            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 rounded-b-xl space-y-1">
              <div className="flex justify-between text-sm text-slate-600">
                <span>税抜小計</span><span>{formatCurrency(order.subtotal)}</span>
              </div>
              {order.taxAmount > 0 && (
                <div className="flex justify-between text-sm text-slate-600">
                  <span>消費税（{taxRatePercent}%）</span><span>{formatCurrency(order.taxAmount)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-slate-900 pt-1 border-t border-slate-200">
                <span>税込合計金額</span>
                <span className="text-lg">{formatCurrency(order.total)}</span>
              </div>
            </div>
          </div>

          {order.memo && (
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <h3 className="font-semibold text-slate-900 text-sm mb-2">備考・メモ</h3>
              <p className="text-sm text-slate-700 whitespace-pre-wrap">{order.memo}</p>
            </div>
          )}
        </div>

        {/* Info Panel */}
        <div className="space-y-4">
          {order.member && (
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <h3 className="font-semibold text-slate-900 text-sm mb-3">会員情報</h3>
              <div className="text-sm text-slate-700 space-y-1">
                <div className="font-medium">{order.member.companyName}</div>
                <div className="text-slate-500">{order.member.contactName}</div>
                <div className="text-slate-500">{order.member.email}</div>
              </div>
            </div>
          )}

          {order.address && (
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <h3 className="font-semibold text-slate-900 text-sm mb-3">配送先</h3>
              <div className="text-sm text-slate-700 space-y-1">
                <div className="font-medium">{order.address.label}</div>
                <div>{order.address.recipientName}</div>
                <div>〒{order.address.postalCode}</div>
                <div>{order.address.prefecture}{order.address.address1}</div>
                {order.address.address2 && <div>{order.address.address2}</div>}
                <div className="text-slate-500">{order.address.phone}</div>
              </div>
            </div>
          )}

          {order.trackingNumber && (
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <h3 className="font-semibold text-slate-900 text-sm mb-2">追跡番号</h3>
              <div className="text-sm font-medium text-slate-900">{order.trackingNumber}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
