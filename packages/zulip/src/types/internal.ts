import type { Dict } from '@deepseek-ai/cordis-plugin-im-core'
import { invoke, type ZulipRequest, type ZulipRequestConfig } from '../request.ts'

export class Internal {
  constructor(public request: ZulipRequest) { }

  static define(routes: Dict<Partial<Record<string, string | string[]>>>) {
    const methods = Internal.prototype as Internal & Record<string, unknown>
    for (const path in routes) {
      const byMethod = routes[path]!
      for (const method in byMethod) {
        const names = byMethod[method]!
        for (const name of Array.isArray(names) ? names : [names]) {
          methods[name] = async function (this: Internal, ...args: any[]) {
            const raw = args.join(', ')
            const url = path.replace(/^\//, '').replace(/\{([^}]+)\}/g, () => {
              if (!args.length) throw new Error(`too few arguments for ${path}, received ${raw}`)
              return args.shift()
            })
            const config: ZulipRequestConfig = {}
            if (args.length === 1) {
              if (method === 'GET' || method === 'DELETE') {
                config.params = args[0]
              } else {
                config.data = args[0]
              }
            } else if (args.length === 2 && method !== 'GET' && method !== 'DELETE') {
              config.data = args[0]
              config.params = args[1]
            } else if (args.length > 1) {
              throw new Error(`too many arguments for ${path}, received ${raw}`)
            }
            return await invoke(this.request, method, url, config)
          }
        }
      }
    }
  }
}
