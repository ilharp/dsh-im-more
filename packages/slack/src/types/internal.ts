import type { Dict } from '@deepseek-ai/cordis-plugin-im-core'
import type { Http as HTTP } from '@deepseek-ai/cordis-plugin-http'
import type { SlackBot } from '../bot.ts'
import { encodeForm } from '../request.ts'

// https://api.slack.com/web#methods_supporting_json

type SupportPostJSON = boolean

export enum Token {
  BOT = 0,
  APP = 1,
}

export type TokenInput = string | Token

// https://api.slack.com/web#basics
export class Internal {
  constructor(private bot: SlackBot, private http: HTTP) { }

  // route: content-type
  static define(routes: Dict<Partial<Record<string, Record<string, SupportPostJSON>>>>) {
    for (const path in routes) {
      for (const key in routes[path]!) {
        const method = key as string
        for (const name of Object.keys(routes[path]![method]!)) {
          Reflect.set(Internal.prototype, name, async function (this: Internal, ...args: any[]) {
            const headers: Dict = {}
            const config: HTTP.RequestConfig = { headers }
            let token = ''
            if (typeof args[0] === 'string') {
              token = args[0]
            } else {
              token = args[0] === Token.BOT ? this.bot.config.botToken : this.bot.config.token
            }
            headers.Authorization = `Bearer ${token}`
            const supportJson = routes[path]![method]![name]
            if (method === 'GET') {
              config.params = args[1]
            } else if (supportJson && !(args[1] instanceof FormData)) {
              headers['content-type'] = 'application/json; charset=utf-8'
              config.data = JSON.stringify(args[1])
            } else {
              headers['content-type'] = 'application/x-www-form-urlencoded'
              config.data = args[1] instanceof FormData ? args[1] : encodeForm(args[1] ?? {})
            }
            try {
              // The routes are absolute paths of the Slack API root, which the http service resolves as a base URL.
              const response = await this.http(path.replace(/^\/+/, ''), { ...config, method })
              return await response.json()
            } catch (error) {
              if (!this.http.isError(error) || !error.response) throw error
              throw new Error(`[${error.response.status}] ${await error.response.text()}`)
            }
          })
        }
      }
    }
  }
}
