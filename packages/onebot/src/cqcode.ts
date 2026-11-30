import type { Dict } from '@deepseek-ai/cosmokit'

/**
 * One message segment of a string-format message.
 *
 * `data` is the segment's parameters, unescaped; a `text` segment carries `data.text`. `capture` is the match of the
 * upstream parser and stays on the shape the migrated `types.ts` imports.
 */
export interface CQCode {
  type: string
  data: Dict<string>
  capture?: RegExpExecArray
}

/** Segment types are `\w+` in CQ code; anything else is literal text. */
const TYPE = /^[A-Za-z0-9_.-]+$/

/**
 * Undo the CQ code escapes of text outside segments and of one parameter value.
 * @param source - escaped text.
 * @returns the text with `&#91;`, `&#93;`, `&#44;` and `&amp;` restored.
 */
export function unescapeCQ(source: string): string {
  return source
    .replaceAll('&#91;', '[')
    .replaceAll('&#93;', ']')
    .replaceAll('&#44;', ',')
    .replaceAll('&amp;', '&')
}

/** Parse the parameter list after `[CQ:type`; a value may itself contain `=`. */
function parseParams(body: string): Dict<string> {
  const data: Dict<string> = {}
  if (body === '') return data
  for (const pair of body.split(',')) {
    const equals = pair.indexOf('=')
    if (equals <= 0) continue
    data[pair.slice(0, equals)] = unescapeCQ(pair.slice(equals + 1))
  }
  return data
}

/**
 * Parse a string-format (CQ code) message into segments.
 *
 * Text outside segments becomes a `text` segment with its escapes undone. A `[CQ:` that does not open a well-formed
 * segment stays literal text. Only the first `]` closes a segment: `]` inside a value is escaped as `&#93;`.
 *
 * @param source - the raw `message` string (or `raw_message`).
 * @returns the segments in order; empty for an empty input.
 */
export function parseCqCode(source: string): CQCode[] {
  const segments: CQCode[] = []
  let cursor = 0
  let search = 0

  const flushText = (end: number): void => {
    if (end <= cursor) return
    const text = unescapeCQ(source.slice(cursor, end))
    if (text !== '') segments.push({ type: 'text', data: { text } })
  }

  while (search < source.length) {
    const start = source.indexOf('[CQ:', search)
    if (start < 0) break
    const end = source.indexOf(']', start + 4)
    if (end < 0) break
    const body = source.slice(start + 4, end)
    const comma = body.indexOf(',')
    const type = comma < 0 ? body : body.slice(0, comma)
    if (!TYPE.test(type)) {
      search = start + 4
      continue
    }
    flushText(start)
    segments.push({
      type,
      data: parseParams(comma < 0 ? '' : body.slice(comma + 1)),
    })
    cursor = end + 1
    search = cursor
  }
  flushText(source.length)
  return segments
}
