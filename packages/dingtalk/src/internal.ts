import { type Dict } from '@deepseek-ai/cordis-plugin-im-core'
import type { Http } from '@deepseek-ai/cordis-plugin-http'
import type { DingtalkBot } from './bot.ts'
import { invoke } from './request.ts'

/**
 * Route table of the migrated REST layer: one entry per generated `Internal.define({...})` block.
 *
 * `isOldApi` selects the version-family transport: the new `api.dingtalk.com/v1.0` endpoints take a version query
 * parameter and the access token in a header, the legacy `oapi.dingtalk.com` ones take `method` + `access_token` as
 * query parameters.
 */
export class Internal {
  constructor(private bot: DingtalkBot) { }

  static define(routes: Dict<Partial<Record<string, Record<string, boolean>>>>) {
    // One method per generated route; the prototype is the method table the declarations augment.
    const methods = Internal.prototype as Internal & Record<string, unknown>
    for (const path in routes) {
      const byMethod = routes[path]!
      for (const key in byMethod) {
        const method = key
        const table = byMethod[method]!
        for (const name of Object.keys(table)) {
          const isOldApi = table[name]
          methods[name] = async function (this: Internal, ...args: any[]) {
            const raw = args.join(', ')
            const url = path.replace(/\{([^}]+)\}/g, () => {
              if (!args.length) throw new Error(`too few arguments for ${path}, received ${raw}`)
              return args.shift()
            })
            const config: Http.RequestConfig = {}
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
            if (isOldApi) {
              config.params = { method, ...config.params }
            }
            return await invoke(
              this.bot,
              isOldApi ? 'oapi' : 'api',
              method,
              url,
              config,
            )
          }
        }
      }
    }
  }
}
