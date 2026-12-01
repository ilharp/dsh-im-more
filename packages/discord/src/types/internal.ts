import type { Dict } from '@deepseek-ai/cordis-plugin-im-core'
import { makeArray } from '@deepseek-ai/cordis-plugin-im-core'
import { invoke, type DiscordRequest } from '../request.ts'

export class Internal {
  constructor(private readonly request: DiscordRequest) {}

  /**
   * Register the REST routes of one declaration file as methods of this class.
   *
   * Path placeholders are filled from the leading arguments; whatever is left becomes the query of a `GET`/`DELETE`
   * and the JSON body of every other method.
   *
   * @param routes - API path → method → name(s) of the generated methods.
   */
  static define(routes: Dict<Partial<Record<string, string | string[]>>>) {
    for (const path in routes) {
      for (const key in routes[path]) {
        const method = key as string
        for (const name of makeArray(routes[path][method])) {
          ;(Internal.prototype as Dict<any>)[name] = async function (this: Internal, ...args: any[]) {
            const raw = args.join(', ')
            const url = path.replace(/\{([^}]+)\}/g, () => {
              if (!args.length) throw new Error(`too few arguments for ${path}, received ${raw}`)
              return args.shift()
            })
            let params: Dict | undefined
            let data: object | undefined
            if (args.length === 1) {
              if (method === 'GET' || method === 'DELETE') {
                params = args[0]
              } else {
                data = args[0]
              }
            } else if (args.length === 2 && method !== 'GET' && method !== 'DELETE') {
              data = args[0]
              params = args[1]
            } else if (args.length > 1) {
              throw new Error(`too many arguments for ${path}, received ${raw}`)
            }
            this.request.ctx.logger.debug(`${method} ${url}`, params ?? data)
            return await invoke(this.request, method, url, {
              ...(params === undefined ? {} : { params }),
              ...(data === undefined ? {} : { data }),
            })
          }
        }
      }
    }
  }
}
