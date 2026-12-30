'use strict'
const field=id=>document.getElementById(id)
field('host').textContent=location.host
document.querySelector('form').onsubmit=async event=>{
  event.preventDefault()
  const submit=document.querySelector('button')
  submit.disabled=true
  field('status').textContent='正在验证…'
  try{
    const url=new URL('./admin',location.href)
    url.protocol=location.protocol==='https:'?'wss:':'ws:'
    const ws=new WebSocket(url)
    const result=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>ws.close(),10000)
      ws.onopen=()=>ws.send(JSON.stringify({action:'login',username:field('name').value,password:field('password').value}))
      ws.onmessage=e=>{resolve(JSON.parse(e.data));ws.close()}
      ws.onclose=()=>{clearTimeout(timer);reject(Error())}
    })
    if(!result.ok || !result.token || !result.allowed?.page){
      field('status').textContent='登录失败或没有页面访问权。请确认账号和权限后重试。'
      return
    }
    const response=await fetch('./access-session',{headers:{'X-OTOJI-Session':result.token},redirect:'error',cache:'no-store'})
    if(!response.ok)throw Error()
    location.replace(new URL('./',location.href))
  }catch{
    field('status').textContent='暂时无法连接登录服务。'
  }finally{
    field('password').value=''
    submit.disabled=false
  }
}
