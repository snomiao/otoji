const form=document.querySelector('form'),text=form.querySelector('textarea')
const submit=form.querySelector('button'),notice=document.querySelector('[role=status]')
submit.disabled=false
form.addEventListener('submit',async e=>{
  e.preventDefault()
  if(submit.disabled||!text.value.trim())return
  submit.disabled=true
  const original=text.value
  notice.textContent='正在发送…'
  try{
    const res=await fetch('/feedback',{method:'POST',redirect:'error',credentials:'omit',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({text:original.trim()}),signal:AbortSignal.timeout(9000)})
    if(!res.ok||!(await res.json()).ok)throw Error()
    if(text.value===original)text.value=''
    notice.textContent='已送达，谢谢你的反馈。'
  }catch{notice.textContent='未确认送达。内容已保留，不会自动重试。'}
  finally{submit.disabled=false}
})
