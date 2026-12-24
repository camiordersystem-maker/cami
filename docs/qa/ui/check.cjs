const fs=require('fs'), pw=require('playwright'), es=require('esbuild')
const read=p=>fs.readFileSync(p,'utf8')
const ops='src/app/(admin)/admin/operations/page.tsx'
const paths=[ops,'src/components/help/Guide.tsx','src/components/OrderPause.tsx']
async function run(){
 const tw=await require('@tailwindcss/node').compile(read('src/app/globals.css'),{base:process.cwd(),onDependency(){}})
 const css=tw.build(paths.flatMap(p=>read(p).split(/[\s"<>]+/)))
 const code=es.buildSync({stdin:{contents:`
 import {createRoot} from 'react-dom/client'
 import {Guide} from './src/components/help/Guide'
 import {OrderPause} from './src/components/OrderPause'
 import {formatCurrency} from './src/lib/utils'
 import {INVENTORY_WARNING_THRESHOLD} from './src/lib/constants'
 const Link='a'
 ${read(ops).slice(read(ops).indexOf('type Item'),read(ops).indexOf('export default'))}
 function Ops(){
 const month='2026-08',paused=false,session={user:{adminRole:'superadmin'}}
 const pending=[{id:'a',label:'テスト販売株式会社東日本営業所'}], shipping=Array.from({length:12},(_,i)=>({id:String(i),label:'TEST-'+(100+i)})), incidents=[{id:'0',label:'TEST-100 住所変更・保留'}], bills=[{id:'b',label:'INV-001'}],stock=[{id:'p',label:'テスト商品'}], sales=[{id:'a',name:'テスト販売株式会社東日本営業所第一営業部',total:'12345678'}]
 ${read(ops).slice(read(ops).indexOf('return <main'))}
 createRoot(document.querySelector('#root')).render(window.mode==='ops'?<Ops/>:<Guide role={window.mode}/>)
 `,loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,write:false,define:{'process.env.APP_ENV':'"staging"','process.env.NODE_ENV':'"production"'}}).outputFiles[0].text
 const b=await pw.chromium.launch({args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']})
 try{
 const results=[]
 for(const [width,height] of [[375,812],[768,1024],[1440,900]]){
 const c=await b.newContext({viewport:{width,height},hasTouch:width<1000,offline:true,serviceWorkers:'block',locale:'ja-JP'})
 const p=await c.newPage()
 p.setDefaultTimeout(2000)
 let row
 p.on('pageerror',e=>{console.log(e.message);row.errors.push(e.message)})
 await c.route('**/*',r=>{
 const url=r.request().url()
 if(url==='https://mock.invalid/')return r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ja"><div style="padding:16px" id="root"></div></html>'})
 if(!['https://mock.invalid/api/manual-guide','https://mock.invalid/api/admin/order-maintenance'].includes(url))return r.abort()
 row.requests.push([url,r.request().postDataJSON()])
 return r.fulfill({status:503,json:{ok:false}})
 })
 for(const mode of ['member','admin','ops']){
 row={width,height,mode,requests:[],errors:[]};results.push(row)
 await p.goto('https://mock.invalid/')
 await p.addStyleTag({content:css})
 await p.evaluate(m=>{window.mode=m;window.process={env:{}}},mode)
 await p.addScriptTag({content:code})
 const shot=async name=>{
 row[name]=await p.evaluate(()=>({overflow:document.documentElement.scrollWidth-innerWidth,text:document.body.innerText,links:[...document.links].map(a=>a.getAttribute('href')),heights:[...document.querySelectorAll('input,button')].map(a=>a.offsetHeight)}))
 await p.screenshot({path:__dirname+'/'+width+'-'+mode+'-'+name+'.png',fullPage:true})
 }
 if(mode==='ops'){
 await p.locator('h1').waitFor()
 await shot('queue')
 await p.locator('input').fill('2026-07')
 await p.evaluate(()=>document.querySelector('form').onsubmit=e=>{e.preventDefault();window.month=new FormData(e.target).get('month')})
 await p.getByText('集計',{exact:true}).click()
 row.month=await p.evaluate(()=>window.month)
 const btn=p.getByText('新規受注を1時間停止',{exact:true})
 p.once('dialog',d=>d.dismiss());await btn.click();row.cancelRequests=row.requests.length
 p.once('dialog',d=>d.accept());await btn.click();await p.locator('[role=alert]').waitFor()
 await shot('failure')
 }else{
 const input=p.locator('input')
 await input.fill(mode==='admin'?'在庫を確認':'配送先を変更したい')
 await input.press('Enter');await p.locator('a').waitFor()
 await shot('answer')
 await input.fill('zzz');await p.locator('button').click()
 await p.getByText('該当する手順',{exact:false}).waitFor()
 await shot('empty')
 }
 fs.writeFileSync(__dirname+'/results.json',JSON.stringify(results,null,2))
 }
 await c.close()
 }
 }finally{await b.close()}
}
run().catch(e=>{console.error(e.message.slice(0,800));process.exitCode=1})
