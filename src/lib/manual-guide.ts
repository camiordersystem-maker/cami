import {getManualArticles,type ManualRole} from "@/lib/manual";
export const topics=["返品","交換","配送先","住所","発送","追跡","配送","キャンセル","取消","注文","発注","請求書","請求","入金","在庫","商品","ランク","パスワード","約款","承認","停止","ログイン","登録","変更","追加","削除","確認"];
export function suggestions(role:ManualRole,question:string){
  const words=topics.filter(w=>question.includes(w));
  const results=getManualArticles(role).flatMap(article=>article.steps.map(step=>{
    const score=words.reduce((n,w)=>n+(["確認","変更","追加","登録"].includes(w)?1:5)*w.length*((step.title.includes(w)?4:0)+(step.body.includes(w)?2:0)+(article.title.includes(w)?1:0)),0) + (words.includes("在庫") && article.slug==="admin-inventory" ? 80 : 0);
    return {slug:article.slug,step,score};
  })).filter(r=>r.score>0).sort((a,b)=>b.score-a.score);
  return {words,results:results.slice(0,4)};
}
