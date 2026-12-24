"use client";

import { useEffect, useState } from "react";
import { carriers, issues, labels, stopped, trackingLink, type Shipping } from "@/lib/orders/shipping";
import type { ShippingEvent } from "@/lib/orders/shipping-state";

type Address = { id:string; label:string; prefecture:string; address1:string; address2?:string; recipientName:string; postalCode:string };
type Data = {current:Shipping; requested?:Address; events?:ShippingEvent[]};
type Props = {id:string; status:string; number:string|null; admin?:boolean; viewer?:boolean; onVersion?:(n:number)=>void};

export function ShippingPanel({id,status,number,admin,viewer,onVersion}:Props) {
  const [data,setData]=useState<Data>();
  const [addresses,setAddresses]=useState<Address[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [action,setAction]=useState<keyof typeof labels>(admin?"carrier":"request");
  const url="/api/orders/"+encodeURIComponent(id)+"/shipping";
  const before=status==="confirmed" || status==="pending";
  useEffect(()=>{
    let active=true;
    async function load() {
      try {
        const res=await fetch(url,{signal:AbortSignal.timeout(12000)});
        if (!res.ok) throw new Error();
        const json:Data=await res.json();
        if (!active) return;
        onVersion?.(json.current.version);
        setData(json);
        if (!admin && before && !json.current.requested) {
          const list=await fetch("/api/addresses",{signal:AbortSignal.timeout(12000)});
          if (!list.ok) throw new Error();
          const rows=await list.json();
          if (active) setAddresses(rows);
        }
      } catch { if(active) setError("配送情報を取得できません。再読み込みしてください。"); }
    }
    void load();
    return ()=>{active=false;};
  },[admin,before,url,onVersion]);
  async function submit(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || busy) return;
    const fields=Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    try {
      const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...fields,action,version:data.current.version}),signal:AbortSignal.timeout(15000)});
      const json=await res.json();
      if(!res.ok || !json.ok) {
        setError(json.error || "更新できません。再読み込みしてください。");
        setBusy(false);
        return;
      }
      if (admin && json.notice && json.notice!=="sent") window.alert("記録済みです。LINEは未送信です。本部内で共有してください。");
      window.location.reload();
    } catch { setError("更新結果が不明です。再読み込みして確認してください。"); }
  }
  if (!data) return <p role="status">{error||"配送情報を確認中…"}</p>;
  const s=data.current;
  const link=number && trackingLink(s.carrier,number);
  const choices:(keyof typeof labels)[]=admin?["carrier"]:[];
  if(admin) {
    if(before) choices.push(s.hold?"release":"hold");
    if(before && s.requested) choices.push("approve","reject");
    choices.push(s.issue?"resolve":"incident");
  }
  const addr=data.requested;
  const inputClass="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3";
  return <section className="mb-5 space-y-3 rounded-lg border border-slate-200 bg-white p-4 text-sm break-words">
    <h2 className="font-semibold">配送管理{ s.carrier && " ｜ "+s.carrier }</h2>
    {link && <a className="inline-block text-blue-700 underline" href={link} target="_blank" rel="noreferrer">配送状況を確認（{number}）</a>}
    {stopped(s) && <p className="font-medium text-red-700">{before?"出荷停止中":"要確認"}：{[s.hold&&"本部保留",s.requested&&"住所変更申請中",s.issue].filter(Boolean).join("・")}</p>}
    {addr && <p>変更先：〒{addr.postalCode} {addr.prefecture}{addr.address1} {addr.address2} {addr.recipientName}</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {!viewer && (admin || (before && !s.requested)) && <form onSubmit={submit} className="space-y-3">
      {admin && <select aria-label="配送操作" className={inputClass} value={action} onChange={e=>setAction(e.target.value as keyof typeof labels)}>
        {choices.map(k=><option key={k} value={k}>{labels[k]}</option>)}</select>}
      {action==="carrier" && <select className={inputClass} aria-label="配送会社" name="carrier" required defaultValue={s.carrier??""}><option value="">配送会社を選択</option>{carriers.map(c=><option key={c}>{c}</option>)}</select>}
      {action==="request" && <>
        <p>住所変更を申請すると、本部の確認まで出荷を停止します。</p>
        <select className={inputClass} aria-label="変更先" name="address" defaultValue="" required><option value="">別の登録済み配送先を選択</option>
          {addresses.map(a=><option key={a.id} value={a.id}>{a.label}：{a.prefecture}{a.address1}</option>)}</select>
        <a href="/addresses" className="block text-blue-700 underline">配送先を追加</a>
      </>}
      {action==="incident" && <select aria-label="種別" name="issue" className={inputClass}>{issues.map(i=><option key={i}>{i}</option>)}</select>}
      {action==="approve" && <p>旧伝票を破棄してください。承認すると追跡番号を消去します。</p>}
      {(action==="incident" || action==="resolve") && <p>記録のみです。検品、在庫調整、再送、請求訂正は別途行ってください。</p>}
      {admin && action!=="carrier" && <textarea key={action} required aria-label="対応内容" name="note" maxLength={300} className={inputClass} placeholder="理由・対応内容（個人情報を除く）"/>}
      <button disabled={busy} className="min-h-11 rounded-lg bg-blue-700 px-4 text-white disabled:opacity-50">{labels[action]}を{action==="request"?"送信":"保存"}</button>
    </form>}
    {admin && !!data.events?.length && <details><summary className="cursor-pointer">配送履歴（{data.events.length}件）</summary>
      {data.events.map(e=><p className="py-2" key={e.state.version}>{new Date(e.date).toLocaleString("ja-JP")} {labels[e.action]} {e.state.issue} {e.note}</p>)}</details>}
  </section>;
}
