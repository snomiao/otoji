// Explicit download only. No microphone, session, or user data enters this worker.
const params=new URL(self.location.href).searchParams
const qwen=params.get('model')==='qwen'
const variants = {
  'whisper-tiny-gpu': {
    revision:'5332fcc35e32a33b86612b9a57a89be7906102b1',
    encoder:'975ccfeb5cb2096ef3ca858cf4e62473aac515a2af115413910a87be4d3e3886',
    decoder:'b5b6e3f37071723df3f47cf1b448a9672780b015846886336a5e712f02813541'
  },
  'whisper-tiny': {
    revision:'5332fcc35e32a33b86612b9a57a89be7906102b1',
    encoder:'fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e',
    decoder:'6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0'
  },
  'whisper-base': {
    revision:'64da57285918e20ea79ea5c88eed7197933abaa8',
    encoder:'3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9',
    decoder:'a6beb6baabb66f00b6a686d828c95ffca6146d51900cbad0266cad38f64cf861'
  }
}
const tokenizer='27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'

const mode=params.get('model')
const whisper=Object.hasOwn(variants,mode)?variants[mode]:null
const base=whisper?'https://huggingface.co/Xenova/'+mode.replace(/-gpu$/,'')+'/resolve/'+whisper.revision+'/':qwen ? 'https://huggingface.co/kaptionai/qwen3-asr-web/resolve/bdd2056418e91a341c4a4915472e1aafc8e09ede/'
  : 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/'
const tiny=mode==='whisper-tiny'
const gpu=mode==='whisper-tiny-gpu'
const precision=gpu?'fp16':'quantized'
const files=whisper ? [
  ['tokenizer.json',2480466,tokenizer],
  ['onnx/encoder_model_'+precision+'.onnx',gpu?16519776:tiny?10124910:23200850,whisper.encoder],
  ['onnx/decoder_model_merged_'+precision+'.onnx',gpu?59603028:tiny?30727765:53707539,whisper.decoder]
] : qwen ? [
  ['decoder_weights.q4f16.data',344670208,'898d0c82aad4cae494a4241639c73f9c8e79486fea3b4bac918883397b8f0bcc'],
  ['embed_scales.f32.bin',607744,'acce138a5f06f1233faa4a8a359903b3c303efc0ce37818ad8cf0f9be11fc9b3'],
  ['embed_tokens.int8.bin',155582464,'9ec07c97a15cb9defb675656edeed0370bc3e7b2c478d1eefe6f948fc6516513'],
  ['mel_filters.json',132427,'dcdaf139353616855b4f85e304c075f5f3442573d40637ae0f031db705626181'],
  ['prompt_config.json',2578,'282e0cba43d48f0799c665e2687bea950cbb090bc1def85578d6cdf369c08970'],
  ['tokenizer.json',11429377,'bd2a97b55c8f7f9c328c73ee9b9178771037e9f566dfca8e238a063d41cbac92'],
  ['decoder.gqa-q4f16.onnx',802318,'f6c367fcc529fc0442c9ac5e28bc127c260c5da8ad001ec180552dd1c744e9b9'],
  ['encoder.int4f16.onnx',111369250,'e232d09d20982c6d450d08dfd1182b968104927937e55b008d04447a9968d579']
] : [['tokens.txt',315894,'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'],
  ['model.int8.onnx',239233841,'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51']]
async function prepare(){
  const store=await caches.open(whisper?'otoji-'+mode+'-v1':qwen?'otoji-qwen3-asr-v1':'otoji-models-v1')
  const total=files.reduce((n,file)=>n+file[1],0)
  let complete=0
  for(const [name,size,hash] of files){
    const url=base+name
    if(await store.match(url)){complete+=size;continue}
    const mirror=!whisper && params.get('v')==='mirror'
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
        postMessage({percent:Math.floor(100*(complete+pos)/total)})
      }
    }
    if(pos!==size)throw Error()
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
    if(Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('')!==hash)throw Error()
    complete+=size
    await store.put(url,new Response(bytes,{headers:{'Content-Length':String(size)}}))
  }
}
prepare().then(()=>postMessage({done:true}),()=>postMessage({failed:true}))
