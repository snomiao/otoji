import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'
import {serveSite} from './site.mjs'
const site=await serveSite()
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||chromium.executablePath(),headless:true,args:['--disable-gpu','--disable-background-networking']})
const errors=[],wire=[],rooms=new Map()
try{
  const ctx=await browser.newContext({serviceWorkers:'block'})
  const live=process.env.RADIO_LIVE
  if(!live)await ctx.routeWebSocket('wss://otoji.org/signal/**',socket=>{
    const url=new URL(socket.url())
    const id=url.searchParams.get('peerId')||crypto.randomUUID()
    const room=rooms.get(url.pathname)||new Map()
    rooms.set(url.pathname,room)
    wire.push(url.href)
    const peer={peerId:id,name:url.searchParams.get('name'),role:url.searchParams.get('role'),deviceId:url.searchParams.get('deviceId'),runtime:'browser'}
    const emit=msg=>socket.send(JSON.stringify(msg))
    emit({type:'hello',peerId:id,peers:[...room.values()].map(member=>member.peer)})
    for(const other of room.values())other.emit({type:'peer-joined',peer})
    room.set(id,{peer,emit})
    socket.onMessage(text=>{
      wire.push(text)
      const msg=JSON.parse(text)
      if(msg.type==='signal')room.get(msg.to)?.emit({type:'signal',from:id,data:msg.data})
    })
    socket.onClose(()=>{
      room.delete(id)
      for(const other of room.values())other.emit({type:'peer-left',peerId:id})
    })
  })
  async function open(name){
    const p=await ctx.newPage()
    p.setDefaultTimeout(12000)
    p.on('pageerror',e=>errors.push(e.message))
    p.on('websocket',ws=>{wire.push(ws.url());ws.on('framesent',f=>wire.push(f.payload))})
    await p.goto(live==='prod'?'https://otoji.org/':site.root,{waitUntil:'domcontentloaded'})
    await p.click('#radio-open')
    const old=await p.inputValue('#radio-name')
    for(let i=0;i<4 && old===await p.inputValue('#radio-name');i++)await p.click('#radio-rename')
    assert.notEqual(old,await p.inputValue('#radio-name'))
    await p.fill('#radio-name',name)
    return p
  }
  const a=await open('青山远帆'),b=await open('白云小船'),c=await open('星河灯塔')
  await a.fill('#radio-code','bad')
  await a.click('#radio-join')
  assert.match(await a.innerText('#radio-notice'),/强度/)
  await a.click('#radio-roll')
  const secret=await a.inputValue('#radio-code')
  await b.fill('#radio-code',secret)
  const join=p=>p.click('#radio-join')
  const wait=(p,n)=>p.waitForFunction(n=>document.querySelectorAll('#radio-peers button').length===n,n)
  await join(a);await join(b);await join(c)
  try{await wait(a,1);await wait(b,1)}catch(e){
    console.log(errors,wire.length,await a.innerText('#radio-status'),await b.innerText('#radio-status'));throw e
  }
  assert.equal(await c.locator('#radio-peers button').count(),0)
  await join(c)
  await c.fill('#radio-code',secret)
  await join(c)
  await wait(a,2);await wait(b,2);await wait(c,2)
  await a.locator('#radio-peers').getByText('白云小船').click()
  await a.fill('#radio-draft','synthetic private packet')
  await a.click('#radio-send')
  await b.locator('#radio-messages').getByText('synthetic private packet').waitFor()
  assert.equal(await a.evaluate(()=>window.OtojiRadio.route({key:'cmd',text:'小音小音发送草稿立即执行',final:true})),false)
  await a.evaluate(()=>{
    for(const final of [false,true,true])window.OtojiRadio.route({key:'test-1',text:'星河灯塔，收到请回答。',final})
  })
  await c.locator('#radio-messages').getByText('收到请回答。').waitFor()
  for(const width of [320,1280]){
    await a.setViewportSize({width,height:720})
    if(process.env.RADIO_SHOTS)await a.screenshot({path:process.env.RADIO_SHOTS+'/radio'+width+'.png'})
    assert.ok(await a.locator('#radio-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  }
  for(const p of [b,c])assert.equal(await p.locator('#radio-messages div').count(),1)
  const frames=wire.join(' ')
  for(const text of [secret,'青山远帆','白云小船','星河灯塔','收到请回答','synthetic private packet','a=fingerprint','candidate:']){
    assert.ok(!frames.includes(text)&&!frames.includes(encodeURIComponent(text)))
  }
  await join(a)
  await wait(b,1)
  assert.deepEqual(errors,[])
  console.log('WebRTC mesh: isolated room, three peers, manual and finalized voice prefix, no broadcast, no raw names/code/SDP/text in relay, clean leave')
}finally{await browser.close();site.close()}
