export interface DictationChain {
  readonly schema: 'otoji.chain.v1'
  readonly part: 'dictation'
  readonly settings: Readonly<Record<string, string | number | boolean | readonly string[]>>
}

export interface DictationOptions {
  baseURL?: string | URL
  signal?: AbortSignal
  onText(text: string, info: {final: boolean, target: string, version: number}): void
  onProgress?(message: string): void
  onError?(error: Error): void
}

export default function OtojiDictation(
  config: DictationChain,
  options?: {baseURL?: string | URL}
): {
  readonly url: string
  open(): void
  create(options: DictationOptions): Promise<{start(): Promise<void>, stop(): Promise<void>}>
}
