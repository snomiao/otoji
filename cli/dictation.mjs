// Keep the launch URL immutable. No microphone, network or window access
// occurs until the host calls open() from a user gesture.
export default function OtojiDictation(config, options) {
  return launcher('dictation', config, options)
}

export function launcher(part, config, {baseURL} = {}) {
  const dashboard = new URL(baseURL ?? 'https://otoji.org/')
  const runtimeBase = baseURL === undefined ? undefined : dashboard.href
  const local = ['localhost', '[::1]'].includes(dashboard.hostname) ||
    /^127(?:\.\d{1,3}){3}$/.test(dashboard.hostname)
  if (dashboard.username || dashboard.password ||
      !(dashboard.protocol === 'https:' || (local && dashboard.protocol === 'http:'))) {
    throw new TypeError('Use a trusted HTTPS dashboard or HTTP loopback URL without credentials.')
  }
  const valid = value => value?.schema === 'otoji.chain.v1' && value.part === part && !Array.isArray(value)
  if (!valid(config)) throw new TypeError('Expected an otoji.chain.v1 configuration for ' + part + '.')
  const json = JSON.stringify(config)
  if (new TextEncoder().encode(json).length > 16 * 1024) {
    throw new RangeError('Dictation configuration exceeds 16 KiB.')
  }
  // Validate the wire representation too, in case a custom toJSON changed it.
  if (!json || !valid(JSON.parse(json))) throw new TypeError('Invalid serialized otoji.chain.v1 configuration.')
  dashboard.hash = 'chain=' + encodeURIComponent(json)
  const url = dashboard.href
  const runtime = part === 'ext' ? {
    async attach(host) {
      const {attachExtension} = await import('./ext-runtime.mjs')
      return attachExtension(JSON.parse(json), host)
    }
  } : {
    async create(options) {
      const {createDictation} = await import('./dictation-runtime.mjs')
      return createDictation(JSON.parse(json), {baseURL: runtimeBase, ...options})
    }
  }
  return Object.freeze({
    ...runtime,
    url,
    open() {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  })
}
