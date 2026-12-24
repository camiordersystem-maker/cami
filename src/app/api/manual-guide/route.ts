import { getCloudflareContext } from "@opennextjs/cloudflare";
import { auth } from "@/auth";
import { suggestions,topics } from "@/lib/manual-guide";

export async function POST(request:Request) {
  const user=(await auth())?.user;
  if(!user) return new Response(null,{status:401});
  const body=await request.json().catch(()=>null);
  if(!Array.isArray(body?.words) || body.words.length>topics.length || !body.words.every((w:string)=>topics.includes(w))) return new Response(null,{status:400});
  const {words,results}=suggestions(user.role,body.words.join(" "));
  let index=0;
  let aiUsed=false;
  if(results.length>1 && process.env.APP_ENV==="staging" && process.env.CAMI_FREE_AI_VERIFIED==="true"){
    try {
      const {env}=getCloudflareContext();
      const binding=(env as unknown as {AI?:{run:(model:string,input:object)=>Promise<{response:string}>}}).AI;
      if(binding){
        const result=await binding.run("@cf/meta/llama-3.2-3b-instruct",{messages:[
          {role:"system",content:"操作用語に最も近い手順番号のみを半角数字で返す。"},
          {role:"user",content:words.join(" ")+"\n"+results.map((r,i)=>i+":"+r.step.title).join("\n")}
        ],max_tokens:4,temperature:0});
        if(/^[0-3]$/.test(result.response.trim()) && results[Number(result.response)]){
          index=Number(result.response);aiUsed=true;
        }
      }
    } catch { /* The local ranking remains available when the free quota runs out. */ }
  }
  return Response.json({slug:results[index]?.slug,title:results[index]?.step.title,aiUsed});
}
