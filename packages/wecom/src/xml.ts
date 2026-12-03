/**
 * XML parsing of the callback envelopes.
 *
 * Both the outer envelope (`<xml><ToUserName/><AgentID/><Encrypt/></xml>`) and the decrypted message are a flat map of
 * element name to text; `template_card_event`'s `SelectedItems` is the only nested value and no decision of this adapter
 * reads it. The platform's real input includes entities, CDATA, self-closing tags and a byte-order mark, so the parsing
 * is delegated to `xml2js` instead of a hand-written pattern.
 */

import xml2js from 'xml2js'

/** The flat fields of one callback document. */
export type XmlFields = Record<string, string>

/** One callback document that is not a well-formed `<xml>` field map. */
export class WecomXmlError extends Error {
  constructor(message: string, options: ErrorOptions = {}) {
    super(message, options)
    this.name = 'WecomXmlError'
  }
}

/** Message of any caught value, for a log line. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One parsed field value, when the value is a scalar rather than a nested element. */
function scalarOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  return undefined
}

/**
 * Flatten the `xml` element of a parsed document.
 *
 * @param value - the parsed document.
 * @returns its scalar fields, or undefined when the document is not an `<xml>` field map.
 */
export function fieldsOf(value: unknown): XmlFields | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const root = (value as Record<string, unknown>).xml
  if (typeof root !== 'object' || root === null) return undefined
  const fields: XmlFields = {}
  for (const [name, raw] of Object.entries(root as Record<string, unknown>)) {
    const field = scalarOf(raw)
    if (field !== undefined) fields[name] = field
  }
  return fields
}

/**
 * Parse one callback document into its fields.
 *
 * @param text - the request body or the decrypted message.
 * @returns the scalar fields of the `<xml>` root.
 * @throws WecomXmlError when the document is not well-formed XML or carries no `<xml>` root.
 */
export async function parseXml(text: string): Promise<XmlFields> {
  let parsed: unknown
  try {
    parsed = await xml2js.parseStringPromise(text, { explicitArray: false })
  } catch (cause) {
    throw new WecomXmlError(
      `wecom: the callback body is not XML: ${messageOf(cause)}`,
      { cause },
    )
  }
  const fields = fieldsOf(parsed)
  if (fields === undefined) {
    throw new WecomXmlError('wecom: the callback body has no <xml> root')
  }
  return fields
}

/**
 * Parse the plaintext of a decrypted message.
 *
 * The decrypted body is an `<xml>` document of its own, so it goes through the same parser as the outer envelope.
 *
 * @param message - the decrypted message.
 * @returns its scalar fields.
 * @throws WecomXmlError when the decrypted body is not XML.
 */
export async function parseMessageXml(message: string): Promise<XmlFields> {
  return await parseXml(message)
}
