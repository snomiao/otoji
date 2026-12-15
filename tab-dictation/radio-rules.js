// 32 independent six-bit symbols. Separators are not counted as entropy.
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@$%*-_'
export function roomCode(){
  let value
  do {
    value=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>alphabet[n&63]).join('')
  } while(!strong(value))
  return value
}
export function strong(s){
  if(typeof s!=='string'||!/^[!-~]{24,96}$/.test(s)||new Set(s.toLowerCase()).size<14)return false
  if([/[A-Z]/,/[a-z]/,/[0-9]/,/[^a-zA-Z0-9]/].filter(re=>re.test(s)).length<3)return false
  const lower=s.toLowerCase()
  if(/(.)\1{3}|(.{3,})\2/.test(lower))return false
  return !['abcdefghijklmnopqrstuvwxyz','0123456789','qwertyuiop','asdfghjkl','zxcvbnm'].some(row=>
    Array.from(row.slice(4),(_,i)=>row.slice(i,i+5)).some(seq=>lower.includes(seq)||lower.includes([...seq].reverse().join(''))))
}
export function peerName(){
  const words=['星河','山谷','青松','海岛','明月','白露','灯塔','极光','云雀','北斗','秋叶','远山','蓝天','翠竹','夏雨','晨风','银杏','红枫','小鹿','雪峰','锦鲤','白塔','晴空','清泉','金星','海浪','飞船','春雷','月光','彩虹','松林','江南']
  const [a,b]=crypto.getRandomValues(new Uint8Array(2))
  return words[a&31]+words[(a+1+b%31)&31]
}
export const validName=s=>typeof s==='string' && /^[\p{L}\p{N}]{2,16}$/u.test(s)
export const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')
export function matchPeer(text,peers,final){
  const spoken=normalize(text)
  if(!spoken)return null
  const matches=peers.filter(p=>spoken.startsWith(normalize(p.name)))
  if(!final && peers.some(p=>normalize(p.name).startsWith(spoken)))return {pending:true}
  if(!matches.length)return null
  if(matches.length>1)return {ambiguous:true}
  const peer=matches[0],prefix=normalize(peer.name)
  let offset=0
  for(const ch of text){
    offset+=ch.length
    if(normalize(text.slice(0,offset))===prefix)break
    if(offset>128)return {ambiguous:true}
  }
  const body=text.slice(offset).replace(/^[\s，。,:：、.!！?？]+/u,'')
    .replace(/[\s，。,.]*(?:立即发[送]|立即發送|完[毕畢][，、\s]*完[毕畢]|over[\s,，]*over)[\s.!。！]*$/iu,'').trim()
  return {peer,body}
}
