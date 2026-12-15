// Public write-only endpoint. No request logging, database, public history
// or user-controlled URL. The webhook is a production Pages Secret.
const origin='https://otoji.org'
const buckets=new Map()
function limited(ip,now){
  // Best-effort burst control per isolate. No persistent visitor IDs.
  for(const [key,row] of buckets)if(now>=row.until)buckets.delete(key)
  if(!buckets.has(ip)&&buckets.size>=2000)return true
  for(const [key,limit] of [[ip,5],['*',60]]){
    const row=buckets.get(key)||{until:now+60000,n:0}
    buckets.set(key,row)
    if(++row.n>limit)return true
  }
  return false
}
const page='<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>发送反馈 · OTOJI.org</title><style>body{background:#f4f7f1;color:#163e35;font:16px/1.65 system-ui;margin:10vh auto;padding:16px;max-width:32rem}a{color:#176449}textarea{width:100%;box-sizing:border-box;resize:vertical;border-radius:12px;border:1px solid #9cb9ad;padding:14px;font:inherit}button{background:#145e46;border:0;color:white;padding:9px 18px;border-radius:9px;font:inherit}button:disabled{opacity:.6}p{font-size:14px}</style><main><a href="/">← OTOJI.org</a><h1>发送反馈</h1><p>仅将下方文字发送至 Otoji 管理团队的私密 Slack 频道。请勿填写密码、密钥或他人的私人信息。</p><form><textarea required maxlength="1000" rows="6" aria-label="反馈内容" placeholder="你遇到了什么问题？希望怎样改进？"></textarea><button type="submit" disabled>发送反馈</button></form><p role="status"></p></main><script src="/otoji-feedback.js"></script></html>'

export async function onRequest({request,env}){
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}
  const reply=status=>Response.json({ok:status===200,...(headers['X-Feedback-Error']?{code:headers['X-Feedback-Error']}:{})},{status,headers})
  const url=new URL(request.url)
  if(url.origin!==origin||url.search||!/^\/feedback\/?$/.test(url.pathname))return reply(404)
  if(request.method==='HEAD'&&!env.OTOJI_FEEDBACK_WEBHOOK)return reply(503)
  if(['GET','HEAD'].includes(request.method))return new Response(request.method==='HEAD'?null:page,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}})
  if(request.method!=='POST')return reply(405)
  const from=request.headers.get('origin')
  if(from && from!==origin && request.headers.get('X-Otoji-Client')!=='userscript')return reply(403)
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return reply(415)
  if(!request.body||Number(request.headers.get('content-length'))>8192)return reply(413)
  let text
  try{
    const stream=request.body.getReader()
    const decoder=new TextDecoder('utf-8',{fatal:true})
    let n=0,body=''
    for(;;){
      const {done,value}=await stream.read()
      if(done)break
      if((n+=value.byteLength)>8192){void stream.cancel();return reply(413)}
      body+=decoder.decode(value,{stream:true})
    }
    const input=JSON.parse(body+decoder.decode())
    if(typeof input?.text!=='string'||Object.keys(input).length!==1)return reply(400)
    text=input.text.trim()
    if(!text||text.length>1000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(text))return reply(400)
  }catch{return reply(400)}
  const hook=env.OTOJI_FEEDBACK_WEBHOOK
  if(!/^https:\/\/hooks\.slack\.com\/services\/[A-Z0-9]+\/[A-Z0-9]+\/[A-Za-z0-9_-]+$/.test(hook))return reply(503)
  if(limited(request.headers.get('cf-connecting-ip')||'unknown',Date.now()))return reply(429)
  // Pages projects pinned to old compatibility dates may reject the
  // RequestInit.signal member. Bound the wait without relying on that flag.
  let timer,phase='request'
  const deadline=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('deadline')),6500)
  })
  try{
    const post=new Request(hook,{method:'POST',redirect:'manual',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text:'Otoji 用户反馈',unfurl_links:false,unfurl_media:false,
        blocks:[{type:'section',text:{type:'plain_text',emoji:false,text}}]})})
    phase='send'
    const response=await Promise.race([fetch(post),deadline])
    phase='receipt'
    const result=(await Promise.race([response.text(),deadline])).trim()
    if(response.ok && result==='ok')return reply(200)
    // Never include the webhook URL, raw upstream response, or feedback.
    const known=['invalid_payload','invalid_blocks','no_service','no_active_hooks','channel_not_found','action_prohibited','no_team','channel_is_archived','no_text','too_many_attachments','team_disabled','invalid_token','posting_to_general_channel_denied']
    headers['X-Feedback-Error']=known.includes(result)?result:'upstream-'+response.status
    return reply(424)
  }catch(error){
    const category=['deadline','signal','redirect','network','disconnected','tls','certificate','dns','header','body','string','fetch','subrequest','quota','internal','url','invalid','connection','unsupported'].find(s=>String(error?.message).toLowerCase().includes(s))
    headers['X-Feedback-Error']=phase+'-'+(category|| (error instanceof TypeError?'type':'transport'))
    return reply(424)
  }finally{clearTimeout(timer)}
}
