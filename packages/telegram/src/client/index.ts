import type { Context } from '@deepseek-ai/cordis'
import type {} from 'dsh-im-more/shared'
import icon from '../../../docs/public/telegram.svg'
import { descriptor } from '../descriptor.ts'

export const inject = ['imMore']

export function apply(ctx: Context): void {
  ctx.imMore.register({ ...descriptor, icon })
}
