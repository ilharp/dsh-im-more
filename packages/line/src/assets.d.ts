/** Artwork the client bundle inlines as a `data:` image source (`scripts/clientBundle.ts`), so an import is its URL. */
declare module '*.svg' {
  const source: string
  export default source
}

declare module '*.png' {
  const source: string
  export default source
}
