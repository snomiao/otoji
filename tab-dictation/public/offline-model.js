// Explicit download only. No microphone, session, or user data enters this worker.
const base = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/'
const files = [['tokens.txt',315894,'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'],
  ['model.int8.onnx',239233841,'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51']]
async function prepare(){
  const store=await caches.open('otoji-models-v1')
  for(const [name,size,hash] of files){
    const url=base+name
    if(await store.match(url))continue
    const mirror=new URL(self.location.href).searchParams.get('v')==='mirror'
    const response=mirror ? new Response(new ReadableStream({
      async pull(controller){
        try{
          const part=await fetch('./weights/'+name+'/'+Math.floor(pos/1048576),
            {credentials:'same-origin',cache:'no-store',redirect:'error'})
          if(!part.ok)throw Error()
          const chunk=new Uint8Array(await part.arrayBuffer())
          if(chunk.length!==Math.min(1048576,size-pos))throw Error()
          controller.enqueue(chunk)
          if(pos+chunk.length===size)controller.close()
        }catch(err){controller.error(err)}
      }
    },{highWaterMark:0})) : await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'})
    if(!response.ok || !response.body)throw Error()
    const reader=response.body.getReader()
    const bytes=new Uint8Array(size)
    let pos=0,last=0
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      bytes.set(value,pos)
      pos+=value.length
      if(pos-last>2000000){
        last=pos
        postMessage({percent:Math.floor(100*pos/size)})
      }
    }
    if(pos!==size)throw Error()
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
    if(Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')!==hash)throw Error()
    await store.put(url,new Response(bytes,{headers:{'Content-Length':String(size)}}))
  }
}
prepare().then(()=>postMessage({done:true}),()=>postMessage({failed:true}))
