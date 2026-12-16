import LZString from 'lz-string'

const html = '<div id="app"></div>'
const title = 'Otoji Playground'

function submission(platform, code) {
  switch (platform) {
    // https://developer.stackblitz.com/platform/api/post-api
    case 'stackblitz':
      return ['https://stackblitz.com/run', {
        'project[title]': title,
        'project[description]': 'Otoji in vanilla JavaScript',
        'project[template]': 'javascript',
        'project[dependencies]': '{}',
        'project[files][index.html]': html,
        'project[files][index.js]': code
      }]
    // Same URL-safe encoding as codesandbox-import-utils/lib/api/define.
    case 'codesandbox': {
      const sandbox = {template: 'static', files: {
        'index.html': {content: '<!doctype html><meta charset="utf-8">' + html + '<script src="./index.js"></script>'},
        'index.js': {content: code},
        'sandbox.config.json': {content: JSON.stringify({template: 'static'})}
      }}
      const parameters = LZString.compressToBase64(JSON.stringify(sandbox))
        .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
      return ['https://codesandbox.io/api/v1/sandboxes/define', {parameters}]
    }
    // https://blog.codepen.io/documentation/prefill/
    case 'codepen':
      return ['https://codepen.io/pen/define/', {data: JSON.stringify({title, html, js: code})}]
    // https://docs.jsfiddle.net/api/display-a-fiddle-from-post
    case 'jsfiddle':
      return ['https://jsfiddle.net/api/post/library/pure/', {title, html, js: code}]
    default:
      throw new TypeError('不支持此在线编辑器。')
  }
}

// Call synchronously from the trusted editor button handler. A normal form
// navigation keeps editor cookies and response data outside the host page.
export function launchEditor(platform, code) {
  if (!globalThis.navigator?.userActivation?.isActive) throw new Error('请点击编辑器按钮打开新标签页。')
  if (typeof code !== 'string' || !code.trim()) throw new TypeError('请先输入 JavaScript 代码。')
  const [action, fields] = submission(platform, code)
  const form = document.createElement('form')
  form.hidden = true
  form.method = 'post'
  form.action = action
  form.target = '_blank'
  form.rel = 'noopener noreferrer'
  form.acceptCharset = 'UTF-8'
  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = name
    input.value = value
    form.append(input)
  }
  try {
    document.body.append(form)
    form.submit()
  } catch (cause) {
    throw new Error('打开在线编辑器失败，请检查浏览器是否允许弹出窗口。', {cause})
  } finally {
    form.remove()
  }
}
