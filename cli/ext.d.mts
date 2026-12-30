export interface ExtensionChain {
  readonly schema: 'otoji.chain.v1'
  readonly part: 'ext'
  readonly settings: Readonly<Record<string, string | number | boolean>>
}

export interface ExtensionHost {
  local: boolean
  configure(settings: ExtensionChain['settings'], signal: AbortSignal): void
  on(node: EventTarget, type: string, handler: EventListener, opts: boolean | AddEventListenerOptions | undefined, signal: AbortSignal): void
  GM_getValue(key: string, fallback: unknown): unknown
  GM_setValue(key: string, value: unknown): void
  GM_deleteValue(key: string): void
  GM_addValueChangeListener(key: string, listener: (name: string, previous: unknown, value: unknown) => void): number
  GM_removeValueChangeListener(token: number): void
  GM_registerMenuCommand?(label: string, fn: () => void): number
  GM_unregisterMenuCommand?(token: number): void
  id(): string
  now(): number
  session(): string
  owner(): string
  keyFor(session: string): Promise<CryptoKey>
  seal(key: CryptoKey, channel: string, payload: unknown): Promise<unknown>
  openBox(key: CryptoKey, channel: string, box: unknown): Promise<unknown>
  tabId?: string
  pageId?(): string
  active?(): unknown
  deepFocus?(): Element | null
  eligible?(el: Element, idle?: boolean, automatic?: boolean): boolean
  privateEditor?(el: Element): boolean
  value?(el: Element): string
  insert?(el: Element, text: string, sending: boolean): boolean
  sendButton?(el: Element): HTMLElement | null
  enableTransform?(nonce: string): void
}

export interface ExtensionInstallation {
  wake?: (() => void) & {typed?(text: string): unknown}
  reading?: (() => void) & {bindSelection?(): boolean}
  dispose(): void
}

export default function OtojiExtension(
  config: ExtensionChain,
  options?: {baseURL?: string | URL}
): {readonly url: string, open(): void, attach(host: ExtensionHost): Promise<ExtensionInstallation>}
