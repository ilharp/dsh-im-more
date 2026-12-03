export { MatrixBot, MatrixBot as default, type MatrixModes } from './bot.ts'
export {
  Config,
  configError,
  routePath,
  type Config as MatrixConfig,
} from './config.ts'
export {
  classifyMatrixError,
  isTokenFailure,
  MatrixApiError,
  type MatrixApiErrorInit,
} from './errors.ts'
export { MatrixClient, type MatrixRequestOptions } from './request.ts'
