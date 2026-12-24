"use client";
import { useState } from "react";
import Link from "next/link";
import {suggestions} from "@/lib/manual-guide";
import type {ManualRole} from "@/lib/manual";

export function Guide({role}:{role:ManualRole}){
  const [answer,setAnswer]=useState<ReturnType<typeof suggestions>["results"][number]>();
  const [busy,setBusy]=useState(false);
  const [done,setDone]=useState(false);
  const [ai,setAi]=useState(false);
  async function ask(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();
    const text=String(new FormData(e.currentTarget).get("question")??"");
    const {words,results}=suggestions(role,text);
    setBusy(true);setDone(false);setAi(false);
    let choice=results[0];
    if(results.length>1){
      try{
        const response=await fetch("/api/manual-guide",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({words}),signal:AbortSignal.timeout(4500)});
        const data=await response.json();
        const found=results.find(r=>r.slug===data.slug && r.step.title===data.title);
        if(found && data.aiUsed){choice=found;setAi(true);}
      }catch { /* Offline manual search */ }
    }
    setAnswer(choice);setBusy(false);setDone(true);
  }
  return <section className="mb-6 space-y-3 border-b pb-5">
    <h2 className="font-semibold">操作について質問する</h2>
    <form onSubmit={ask} className="flex flex-wrap gap-2">
      <input name="question" required maxLength={160} aria-label="操作についての質問" placeholder="例：配送先を変更したい" className="min-h-11 min-w-0 flex-auto rounded-md border px-3"/>
      <button disabled={busy} className="min-h-11 rounded-md bg-blue-700 px-4 text-white">{busy?"検索中…":"手順を探す"}</button>
    </form>
    <div aria-live="polite">{done && <>
      {answer?<><h3 className="font-medium">{answer.step.title}</h3><p>{answer.step.body}</p>
        {answer.step.warning && <p className="text-red-700">{answer.step.warning}</p>}
        <Link className="text-blue-700 underline" href={(role==="admin"?"/admin":"")+"/help/"+answer.slug}>関連マニュアルを開く{ai?"（AI選択）":""}</Link></>:<p>該当する手順が見つかりませんでした。</p>}
      <p className="mt-2 text-sm">解決しない場合は、画面名とお困りの操作を{role==="admin"?"システム管理者":"本部担当者"}にお伝えください。パスワードは送らないでください。</p>
    </>}</div>
  </section>;
}
