// A 400-point Hann window has a non-power-of-two length. Factor the DFT
// into four small transforms and precompute permutations and rotations.
export function extractor(filters){
  const size=400
  const order=[],stages=[]
  function permute(offset,stride,factors){
    if(!factors.length){order.push(offset);return}
    const [n,...rest]=factors
    for(let j=0;j<n;j++)permute(offset+j*stride,stride*n,rest)
  }
  permute(0,1,[5,5,4,4])
  const window=order.map(j=>.5-.5*Math.cos(2*Math.PI*j/size))
  let width=1
  for(const radix of [4,4,5,5]){
    const block=width*radix
    const cos=[],sin=[]
    for(let k=0;k<block;k++)for(let j=0;j<radix;j++){
      const theta=2*Math.PI*k*j/block
      cos.push(Math.cos(theta))
      sin.push(-Math.sin(theta))
    }
    stages.push({width,block,radix,cos,sin})
    width=block
  }
  const banks=filters.map(weights=>({weights,start:Math.max(0,weights.findIndex(v=>v>0)),end:weights.findLastIndex(v=>v>0)+1}))
  let a=new Float64Array(800),b=new Float64Array(800)
  const power=new Float64Array(201)
  return samples=>{
    const frames=Math.floor(samples.length/160)
    const out=new Float32Array(filters.length*frames)
    let peak=-10
    for(let t=0;t<frames;t++){
      for(let i=0;i<size;i++){
        const j=Math.abs(160*t+order[i]-200)
        a[2*i]=samples[j<samples.length?j:2*samples.length-2-j]*window[i]
        a[2*i+1]=0
      }
      for(const {width,block,radix,cos,sin} of stages){
        for(let start=0;start<size;start+=block)for(let k=0;k<block;k++){
          let re=0,im=0
          for(let j=0;j<radix;j++){
            const i=2*(start+k%width+j*width),r=k*radix+j
            re+=a[i]*cos[r]-a[i+1]*sin[r]
            im+=a[i]*sin[r]+a[i+1]*cos[r]
          }
          b[2*(start+k)]=re;b[2*(start+k)+1]=im
        }
        const tmp=a;a=b;b=tmp
      }
      for(let k=0;k<=200;k++)power[k]=a[k*2]**2+a[k*2+1]**2
      for(let m=0;m<banks.length;m++){
        const {weights,start,end}=banks[m]
        let sum=0
        for(let k=start;k<end;k++)sum+=weights[k]*power[k]
        const v=Math.log10(Math.max(1e-10,sum))
        peak=Math.max(peak,v)
        out[m*frames+t]=v
      }
    }
    a.fill(0);b.fill(0);power.fill(0)
    return out.map(v=>(Math.max(peak-8,v)+4)/4)
  }
}
