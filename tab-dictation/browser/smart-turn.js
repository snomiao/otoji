// Pipecat Smart Turn 3.2 CPU, BSD-2-Clause. See docs/smart-turn.md.
import {env, InferenceSession, Tensor} from 'onnxruntime-web/wasm'
import {extractor} from './turn-features.mjs'
import {melFilters} from './whisper.js'

const weights='https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx'
const sha='2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f'

async function model(){
  let cache
  try{cache=await self.caches?.open('otoji-smart-turn-v3')}catch{}
  for(const stored of [true,false]){
    const response=stored ? await cache?.match(weights).catch(()=>null) :
      await fetch(weights,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(60000)})
    if(!response?.ok)continue
    const bytes=await response.arrayBuffer()
    if(bytes.byteLength===8679182){
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('')
      if(hash===sha){
        if(!stored)await cache?.put(weights,new Response(bytes)).catch(()=>{})
        return new Uint8Array(bytes)
      }
    }
    if(stored)await cache?.delete(weights).catch(()=>{})
  }
  throw Error('Smart Turn weights unavailable')
}

export async function startTurn(){
  env.wasm.numThreads=1
  env.wasm.wasmPaths=new URL('./',self.location.href).href
  const session=await InferenceSession.create(await model(),{executionProviders:['wasm']})
  const features=extractor(melFilters())
  self.onmessage=async({data:{id,pcm}})=>{
    try{
      if(!(pcm instanceof Float32Array) || pcm.length!==128000)throw Error()
      let sum=0,ss=0
      for(const v of pcm){sum+=v;ss+=v*v}
      const mean=sum/pcm.length,scale=1/Math.sqrt(Math.max(0,ss/pcm.length-mean*mean)+1e-7)
      for(let i=0;i<pcm.length;i++)pcm[i]=(pcm[i]-mean)*scale
      const mel=features(pcm)
      pcm.fill(0)
      const outputs=await session.run({input_features:new Tensor('float32',mel,[1,80,800])})
      mel.fill(0)
      const prob=Number(outputs[session.outputNames[0]].data[0])
      if(!(prob>=0 && prob<=1))throw Error()
      self.postMessage({id,prob})
    }catch{ self.postMessage({type:'error'}) }
  }
  self.postMessage({type:'ready'})
}
