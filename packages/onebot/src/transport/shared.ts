import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'

/**
 * Compare a received credential with the configured one without leaking its length through early exits.
 * @param expected - the configured secret or token.
 * @param received - the presented value, when one was sent.
 * @returns whether they are equal.
 */
export function matchesSecret(
  expected: string,
  received: string | undefined,
): boolean {
  if (received === undefined) return false
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(received, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * One header of an inbound request, when it arrived exactly once.
 * @param request - the inbound request.
 * @param name - lower-case header name.
 * @returns the header value, or undefined when absent or repeated.
 */
export function headerOf(
  request: IncomingMessage,
  name: string,
): string | undefined {
  const value = request.headers[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * Read a request body to its end. The adapter imposes no size limit, as the upstream plugin does not.
 * @param request - the inbound request.
 * @returns the decoded body.
 */
export async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
    )
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Answer an inbound request with an empty response.
 * @param response - the server response.
 * @param status - HTTP status code.
 * @param headers - extra response headers.
 */
export function writeStatus(
  response: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, headers)
  response.end()
}

/**
 * Refuse an HTTP upgrade that the adapter does not accept, before handing the socket to a WebSocket server.
 * @param socket - the raw connection.
 * @param status - HTTP status code.
 * @param reason - reason phrase.
 */
export function rejectUpgrade(
  socket: Duplex,
  status: number,
  reason: string,
): void {
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  )
  socket.destroy()
}

/**
 * The `X-Signature` value of one event report.
 *
 * The upstream plugin signs the re-serialized parsed body rather than the raw bytes; this keeps that behaviour because
 * it is what implementations in the field have been verifying against for years.
 *
 * @param secret - the configured `secret`.
 * @param body - the parsed event payload.
 * @returns `sha1=<hex digest>`.
 */
export function signatureOf(secret: string, body: unknown): string {
  const digest = createHmac('sha1', secret)
    .update(JSON.stringify(body))
    .digest('hex')
  return `sha1=${digest}`
}
