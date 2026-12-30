const scopes = new Map([
  ['asr', ['语音识别', '转写需要发送待识别的语音片段。']],
  ['speaker', ['声纹筛选', '比对需要发送登记录音和待验证的语音片段，用于生成和比对声纹。']],
  ['wake', ['唤醒检测', '判断唤醒词需要发送唤醒模式下每句定稿文字。']],
  ['polish', ['润稿', '润稿需要发送定稿文字和你选择的上下文，可能包含网页内容。']],
])
const requested = location.hash || sessionStorage.getItem('requested-service') || ''
sessionStorage.removeItem('requested-service')
const scope = scopes.get(requested.slice(1))
if (scope) {
  document.querySelector('#service').textContent = '官网服务 · ' + scope[0]
  document.querySelector('#details').textContent = scope[1]
}
const state = document.querySelector('#state')
const action = document.querySelector('#action')
async function api(path, data) {
  const res = await fetch('/auth/api/' + path, {
    method: data ? 'POST' : 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    ...(data && {headers: {'Content-Type':'application/json'}, body: JSON.stringify(data)}),
  })
  if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) throw Error()
  return res.json()
}
async function check() {
  try {
    const session = await api('get-session')
    if (session !== null && !session?.user?.email) throw Error()
    const signedIn = !!session
    state.textContent = signedIn ? '已登录 · ' + (session.user.email || session.user.name) : '尚未登录'
    action.textContent = signedIn ? '退出登录' : '使用 Google 登录'
    action.disabled = false
    action.onclick = async () => {
      action.disabled = true
      try {
        if (signedIn) {
          await api('sign-out', {})
          await check()
          return
        }
        if (scope) sessionStorage.setItem('requested-service', location.hash)
        const {url} = await api('sign-in/social', {
          provider: 'google', callbackURL: 'https://otoji.org/auth/', disableRedirect: true,
        })
        if (new URL(url).origin !== 'https://accounts.google.com') throw Error()
        location.assign(url)
      } catch {
        state.textContent = '操作未完成，请稍后重试。'
        action.disabled = false
      }
    }
  } catch {
    state.textContent = '登录服务暂不可用，当前听写不受影响。'
    action.hidden = true
  }
}
check()
