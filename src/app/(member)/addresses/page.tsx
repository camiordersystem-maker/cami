"use client";

import { useState, useEffect } from "react";
import { useConfirm } from "@/lib/useConfirm";

type Address = {
  id: string;
  label: string;
  recipientName: string;
  postalCode: string;
  prefecture: string;
  address1: string;
  address2?: string | null;
  phone: string;
  isDefault: boolean;
};

export default function AddressesPage() {
  const [editing, setEditing] = useState<Address | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const { confirmAsync, ConfirmDialog } = useConfirm();

  async function load() {
    try {
      const res = await fetch("/api/addresses", { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error();
      setAddresses(await res.json());
      setLoadFailed(false);
    } catch { setLoadFailed(true); } finally { setLoading(false); }
  }

  useEffect(() => { load(); }, []);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    const fd = new FormData(e.currentTarget);
    const body = {
      replaceId: editing?.id,
      label: fd.get("label"),
      recipientName: fd.get("recipientName"),
      postalCode: fd.get("postalCode"),
      prefecture: fd.get("prefecture"),
      address1: fd.get("address1"),
      address2: fd.get("address2") || null,
      phone: fd.get("phone"),
      isDefault: fd.get("isDefault") === "on",
    };
    try {
      const res = await fetch("/api/addresses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setSaving(false);
      if (res.ok) {
        setShowForm(false);
        setMessage(editing ? "配送先を更新しました。受付済みの注文には反映されません。" : "配送先を登録しました");
        setEditing(null);
        load();
      } else {
        const d = await res.json().catch(() => ({}));
        setError((d as { error?: string }).error ?? "処理を完了できませんでした。もう一度お試しください。");
      }
    } catch {
      setSaving(false);
      setError("通信に失敗しました。通信環境をご確認のうえ、もう一度お試しください。");
    }
  }

  async function handleDelete(id: string) {
    if (!(await confirmAsync("この配送先を削除しますか？"))) return;
    try {
      if (!(await fetch(`/api/addresses/${id}`, { method: "DELETE" })).ok) throw new Error();
      setMessage("配送先を削除しました");
      load();
    } catch {
      setError("削除に失敗しました");
    }
  }

  async function handleSetDefault(id: string) {
    try {
      const res = await fetch(`/api/addresses/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
      });
      if (!res.ok) throw new Error();
      if (res.ok) {
        setMessage("デフォルトの配送先を変更しました");
        load();
      }
    } catch {
      setError("更新に失敗しました");
    }
  }

  return (
    <div>
      {ConfirmDialog}
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">配送先管理</h1>
          <p className="text-slate-500 text-sm mt-1">注文時の配送先を管理します</p>
        </div>
        <button
          onClick={() => { setEditing(null); setShowForm(true); setError(""); setMessage(""); }}
          className="min-h-11 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors"
        >
          + 配送先を追加
        </button>
      </div>

      {!showForm && error && <p role="alert">{error}</p>}
      {message && (
        <div className="mb-4 px-4 py-3 rounded-xl text-sm border bg-green-50 border-green-200 text-green-700">
          {message}
        </div>
      )}

      {/* Add Form */}
      {showForm && (
        <div className="bg-white rounded-xl border border-slate-200 p-6 mb-6">
          <h2 className="font-semibold text-slate-900 mb-4">{editing ? "配送先を編集" : "新規配送先"}</h2>
          {editing && <p className="mb-4 text-sm">次回以降の注文に適用します。受付済みの注文の変更は本部へご連絡ください。</p>}
          <form key={editing?.id ?? "new"} onSubmit={handleSubmit} className="grid grid-cols-2 gap-4">
            {[
              { name: "label", label: "ラベル（例：本店）", required: true, colSpan: 1 },
              { name: "recipientName", label: "受取人名", required: true, colSpan: 1 },
              { name: "postalCode", label: "郵便番号", required: true, colSpan: 1, placeholder: "150-0001" },
              { name: "prefecture", label: "都道府県", required: true, colSpan: 1, placeholder: "東京都" },
              { name: "address1", label: "住所1", required: true, colSpan: 2 },
              { name: "address2", label: "住所2（建物名等）", required: false, colSpan: 2 },
              { name: "phone", label: "電話番号", required: true, colSpan: 1, placeholder: "03-1234-5678" },
            ].map((f) => (
              <div key={f.name} className={f.colSpan === 2 ? "col-span-2" : ""}>
                <label htmlFor={f.name} className="block text-xs font-medium text-slate-700 mb-1">
                  {f.label}{f.required && <span className="text-red-500 ml-0.5">*</span>}
                </label>
                <input
                  id={f.name}
                  defaultValue={String(editing?.[f.name as keyof Address] ?? "")}
                  name={f.name}
                  required={f.required}
                  placeholder={(f as { placeholder?: string }).placeholder}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            ))}
            <div className="col-span-2 flex items-center gap-2">
              <input type="checkbox" defaultChecked={editing?.isDefault} name="isDefault" id="isDefault" className="rounded" />
              <label htmlFor="isDefault" className="text-sm text-slate-700">デフォルトの配送先に設定する</label>
            </div>
            {error && (
              <div className="col-span-2 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{error}</div>
            )}
            <div className="col-span-2 flex gap-3">
              <button
                type="submit"
                disabled={saving}
                className="min-h-11 bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
              >
                {saving ? "保存中..." : "保存する"}
              </button>
              <button
                type="button"
                onClick={() => { setShowForm(false); setError(""); }}
                className="min-h-11 text-slate-600 hover:text-slate-800 px-4 py-2 text-sm"
              >
                キャンセル
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Address List */}
      {loadFailed ? <button onClick={load} role="alert">配送先の取得に失敗しました。再取得</button> : loading ? (
        <div className="text-slate-400 text-sm py-10 text-center">読み込み中...</div>
      ) : addresses.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 py-16 text-center">
          <div className="text-slate-500 text-sm">配送先がまだ登録されていません</div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {addresses.map((addr) => (
            <div
              key={addr.id}
              className={`bg-white rounded-xl border p-5 ${
                addr.isDefault ? "border-blue-300 ring-2 ring-blue-100" : "border-slate-200"
              }`}
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900">{addr.label}</span>
                  {addr.isDefault && (
                    <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-medium">
                      デフォルト
                    </span>
                  )}
                </div>
              </div>
              <div className="text-sm text-slate-700 space-y-0.5">
                <div className="font-medium">{addr.recipientName}</div>
                <div>〒{addr.postalCode}</div>
                <div>{addr.prefecture}{addr.address1}</div>
                {addr.address2 && <div>{addr.address2}</div>}
                <div className="text-slate-500">{addr.phone}</div>
              </div>
              <div className="mt-4 flex flex-wrap gap-3">
                <button className="min-h-11 px-3 text-sm text-blue-700" disabled={saving}
                  onClick={() => { setEditing(addr); setShowForm(true); setError(""); setMessage(""); window.scrollTo(0, 0); }}>編集</button>
                {!addr.isDefault && (
                  <button
                    onClick={() => handleSetDefault(addr.id)}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 text-xs text-blue-600 hover:underline"
                  >
                    デフォルトに設定
                  </button>
                )}
                <button
                  onClick={() => handleDelete(addr.id)}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 text-xs text-red-500 hover:underline"
                >
                  削除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
