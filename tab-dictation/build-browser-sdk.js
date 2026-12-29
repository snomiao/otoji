// Small, deterministic npm archive containing browser modules only. No
// install hooks, native CLI binaries, credentials or local configuration.
import {readFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {buildExtension} from '../cli/build-ext-runtime.mjs'

export async function packBrowserSDK(){
  const read=name=>readFileSync(new URL('../cli/'+name,import.meta.url),'utf8').replaceAll('\r\n','\n')
  const {name,version,license,exports}=JSON.parse(read('package.json'))
  const files={'package.json':JSON.stringify({name,version:version+'-browser',license,type:'module',exports})}
  for(const part of ['dictation','ext']){
    for(const suffix of ['.mjs','.d.mts','-runtime.mjs']){
      const file=part+suffix
      files[file]=file==='ext-runtime.mjs'?await buildExtension():read(file)
    }
  }
  const blocks=[]
  for(const [file,source] of Object.entries(files)){
    const body=Buffer.from(source)
    const header=Buffer.alloc(512)
    header.write('package/'+file)
    const octal=(value,n)=>value.toString(8).padStart(n,'0')
    header.write('0000644',100)
    header.write('0000000',108)
    header.write('0000000',116)
    header.write(octal(body.length,11),124)
    header.write(octal(0,11),136)
    header.fill(32,148,156)
    header.write('0',156)
    header.write('ustar',257)
    header.write('00',263)
    header.write(octal(header.reduce((a,b)=>a+b,0),6)+'\0 ',148)
    blocks.push(header,body,Buffer.alloc((512-body.length%512)%512))
  }
  return gzipSync(Buffer.concat([...blocks,Buffer.alloc(1024)]),{level:9})
}
