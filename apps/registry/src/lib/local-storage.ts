import { getHostLocalStorage } from '@parity/product-sdk/host'

export function isHosted(): boolean {
  const isIframe = window !== window.top
  const isWebview = (window as unknown as Record<string, unknown>)['__HOST_WEBVIEW_MARK__'] === true
  return isIframe || isWebview
}

export class LocalStorage {
  async readJSON<T>(key: string): Promise<T | null> {
    try {
      return await this.readJSONOrThrow<T>(key)
    } catch {
      return null
    }
  }

  /**
   * Like {@link readJSON}, but a store that cannot be read raises instead of
   * reading as an empty one. Callers that delete on "nothing there" need the
   * difference.
   */
  async readJSONOrThrow<T>(key: string): Promise<T | null> {
    if (isHosted()) {
      const store = await getHostLocalStorage()
      // Falling back to the store this page owns would answer for the host
      // with something that was never written there.
      if (!store) throw new Error('the host store is unavailable')
      return (await store.readJSON(key)) as T
    }
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw) as T
  }

  /**
   * Like {@link readJSONOrThrow}, retrying a store that does not answer, for
   * callers where a failed read must not look like an empty store.
   */
  async readJSONWithRetry<T>(key: string, attempts = 5): Promise<T | null> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.readJSONOrThrow<T>(key)
      } catch (err) {
        if (attempt >= attempts) throw err
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt))
      }
    }
  }

  async writeJSON<T>(key: string, value: T): Promise<void> {
    try {
      if (isHosted()) {
        const store = await getHostLocalStorage()
        if (store) {
          await store.writeJSON(key, value)
          return
        }
      }
      window.localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // silent fail
    }
  }
}

export const localStorage = new LocalStorage()
