"use client";
import { useState } from "react";

export function OrderPause({paused}:{paused:boolean}) {
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  async function change(){
    if (!window.confirm(paused?"新規受注を再開しますか？":"検証環境の新規受注を1時間停止しますか？処理中の注文は完了する場合があります。")) return;
    setBusy(true);
    try {
      const res=await fetch("/api/admin/order-maintenance",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({enabled:!paused}),signal:AbortSignal.timeout(10000)});
      if(!res.ok || !(await res.json()).ok) throw new Error();
      location.reload();
    } catch {setFailed(true);}
  }
  return <div><button disabled={busy} onClick={change} className="min-h-11 rounded-md border px-4">{paused?"新規受注を再開":"新規受注を1時間停止"}</button>
    {failed && <p role="alert">結果が不明です。再読み込みしてください。</p>}</div>;
}
