import { fileURLToPath } from 'node:url'
import { clientBundle } from '../../scripts/clientBundle.ts'

export default clientBundle({
  dir: fileURLToPath(new URL('.', import.meta.url)),
  packageName: '@im-more/dsh-mail',
  entry: 'src/client/index.ts',
})
