/**
 * `GET /features/kiosk.svg` — the feature matrix as one self-contained SVG for
 * the README.
 *
 * It renders from the same `features.yaml` as the page, draws its marks as
 * vectors instead of relying on emoji fonts, and embeds the platform icons as
 * data URIs, so the file has no external references. Colours follow Starlight's
 * light theme.
 */
import type { APIRoute } from 'astro'
import { load } from 'js-yaml'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import raw from '../../data/features.yaml?raw'

export const prerender = true

type Lang = 'zh' | 'en'
type Status = 'tested' | 'yes' | 'warn' | 'planned' | 'no'
type Localized = Record<Lang, string>
type Cell =
  Status | { status: Status; note?: Localized } | string | number | null

interface Platform {
  id: string
  name: Localized
  icon: string
  origin: 'dsh' | 'more'
}

interface Item {
  id: string
  label: Localized
  /** Platform ids whose icons the row shows before its label; empty or absent shows none. */
  icons?: string[]
  default?: Cell
  values?: Record<string, Cell>
}

interface Group {
  id: string
  label: Localized
  items: Item[]
}

const data = load(raw) as { platforms: Platform[]; groups: Group[] }

const locale: Lang = 'zh'

/** Fixed layout: the table never needs to measure its content. */
const PAD = 20
const NAME_W = 170
const COL_W = 96
const LEGEND_H = 26
const HEADER_H = 54
const GROUP_H = 28
const ROW_H = 22

/** Starlight's light theme tokens. */
const bg = '#ffffff'
const band = 'hsl(224, 19%, 97%)'
const hairline = 'hsl(224, 20%, 94%)'
const text = 'hsl(224, 10%, 10%)'
const muted = 'hsl(224, 7%, 36%)'

const rows = data.groups.reduce((count, group) => count + group.items.length, 0)
const width = PAD * 2 + NAME_W + COL_W * data.platforms.length
const height =
  PAD * 2 + LEGEND_H + HEADER_H + GROUP_H * data.groups.length + ROW_H * rows

const legend: { status: Status; label: string }[] = [
  { status: 'tested', label: '已实测' },
  { status: 'yes', label: '支持' },
  { status: 'warn', label: '需要注意' },
  { status: 'planned', label: '规划中' },
  { status: 'no', label: '平台不支持' },
]

/** Escapes text for SVG content. */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Cuts a label to `max` characters with an ellipsis. */
function cut(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

/** Reads a public asset as a data URI for `<image href>`. */
function iconData(path: string): string {
  const bytes = readFileSync(
    join(process.cwd(), 'public', path.replace(/^\//, '')),
  )
  return `data:image/${path.endsWith('.png') ? 'png' : 'svg+xml'};base64,${bytes.toString('base64')}`
}

/** The unicode mark of one status, centred on (x, y). */
const marks: Record<Status, string> = {
  tested: '✅',
  yes: '✔️',
  warn: '⚠️',
  planned: '🚧',
  no: '➖',
}

function mark(status: Status, x: number, y: number): string {
  return `<text x="${x}" y="${y + 4}" font-size="11" text-anchor="middle">${marks[status]}</text>`
}

/** Whether a plain string names a status rather than literal cell text. */
function isStatus(value: string): value is Status {
  return (
    value === 'tested' ||
    value === 'yes' ||
    value === 'warn' ||
    value === 'planned' ||
    value === 'no'
  )
}

/** The platform's effective cell value for one item. */
function cellValue(item: Item, platformId: string): Cell {
  return item.values && platformId in item.values
    ? item.values[platformId]
    : item.default
}

/**
 * The platforms whose icons a row shows, in the order the data names them. A
 * row names its own icons, so an unknown id is a data error, not a silent gap.
 *
 * @param item - matrix row.
 * @returns the platforms of `item.icons`, in order.
 */
function rowIcons(item: Item): Platform[] {
  return (item.icons ?? []).map((id) => {
    const platform = data.platforms.find((entry) => entry.id === id)
    if (platform === undefined)
      throw new Error(
        `features.yaml: item "${item.id}" names unknown platform "${id}" in icons`,
      )
    return platform
  })
}

/**
 * One cell: the mark, then a short note, or literal text for a limit row.
 *
 * A note is a caveat, so ⚠️ follows the status mark whenever one is written; a
 * `warn` cell already carries it and does not repeat it.
 */
function cell(value: Cell, left: number, y: number): string {
  if (value === null || value === undefined || value === '') return ''
  // Anything that is not a status object or a status name is literal text: a
  // transport name or a documented limit, which YAML may parse as a number.
  if (
    typeof value !== 'object' &&
    !(typeof value === 'string' && isStatus(value))
  ) {
    return `<text x="${left + COL_W / 2}" y="${y + 3.5}" font-size="8.5" fill="${muted}" text-anchor="middle">${esc(cut(String(value), 11))}</text>`
  }
  const status = (typeof value === 'string' ? value : value.status) as Status
  const note = typeof value === 'string' ? '' : (value.note?.[locale] ?? '')
  const caveat = note !== '' && status !== 'warn'
  const drawn = caveat
    ? `${mark(status, left + 9, y)}${mark('warn', left + 22, y)}`
    : mark(status, left + 12, y)
  if (!note) return drawn
  const noteLeft = caveat ? left + 33 : left + 22
  return `${drawn}<text x="${noteLeft}" y="${y + 3.5}" font-size="9" fill="${muted}">${esc(cut(note, caveat ? 6 : 7))}</text>`
}

const parts: string[] = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="ui-sans-serif, system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif">`,
  `<rect width="${width}" height="${height}" fill="${bg}"/>`,
]

// Legend.
legend.forEach((entry, index) => {
  const x = PAD + index * 108
  parts.push(mark(entry.status, x + 6, PAD + 8))
  parts.push(
    `<text x="${x + 18}" y="${PAD + 12}" font-size="12" fill="${muted}">${entry.label}</text>`,
  )
})
const combinedX = PAD + legend.length * 108
parts.push(mark('tested', combinedX + 6, PAD + 8))
parts.push(mark('warn', combinedX + 18, PAD + 8))
parts.push(
  `<text x="${combinedX + 30}" y="${PAD + 12}" font-size="12" fill="${muted}">已实测，有注意事项</text>`,
)

// Column headers.
const headerY = PAD + LEGEND_H
parts.push(
  `<rect x="${PAD}" y="${headerY}" width="${width - PAD * 2}" height="${HEADER_H}" rx="8" fill="${band}"/>`,
)
data.platforms.forEach((platform, index) => {
  const center = PAD + NAME_W + COL_W * index + COL_W / 2
  parts.push(
    `<image href="${iconData(platform.origin === 'dsh' ? '/dsh.svg' : '/icon.svg')}" x="${center - 20}" y="${headerY + 13}" width="18" height="14"/>`,
    `<image href="${iconData(platform.icon)}" x="${center + 2}" y="${headerY + 10}" width="18" height="18"/>`,
    `<text x="${center}" y="${headerY + 44}" font-size="11.5" fill="${text}" text-anchor="middle">${platform.name[locale]}</text>`,
  )
})

// Group and item rows.
let y = headerY + HEADER_H
for (const group of data.groups) {
  parts.push(
    `<rect x="${PAD}" y="${y}" width="${width - PAD * 2}" height="${GROUP_H}" fill="${band}"/>`,
  )
  parts.push(
    `<text x="${PAD + 10}" y="${y + 18.5}" font-size="12.5" font-weight="700" fill="${text}">${group.label[locale]}</text>`,
  )
  y += GROUP_H
  for (const item of group.items) {
    const icons = rowIcons(item)
    icons.forEach((platform, index) => {
      parts.push(
        `<image href="${iconData(platform.icon)}" x="${PAD + 9 + index * 14}" y="${y + 5}" width="11" height="11"/>`,
      )
    })
    parts.push(
      `<text x="${PAD + 10 + icons.length * 14}" y="${y + 15}" font-size="11.5" fill="${text}">${item.label[locale]}</text>`,
    )
    data.platforms.forEach((platform, index) => {
      const value = cellValue(item, platform.id)
      const drawn = cell(value, PAD + NAME_W + COL_W * index, y + ROW_H / 2)
      if (drawn) parts.push(drawn)
    })
    parts.push(
      `<path d="M${PAD} ${y + ROW_H} H${width - PAD}" stroke="${hairline}" stroke-width="1"/>`,
    )
    y += ROW_H
  }
}

parts.push('</svg>')

export const GET: APIRoute = () =>
  new Response(parts.join('\n'), {
    headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' },
  })
