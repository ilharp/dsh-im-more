/**
 * Test-side readers of a built im-more browser bundle: the platform its
 * registration carries and the artwork the bundle inlined. They run the bundle
 * against a stub module loader, so a spec asserts what the browser would get
 * rather than the shape of the generated text.
 *
 * The bundle is a script the browser evaluates as-is, so the harness evaluates
 * the package's own build artifact the same way — never input from outside the
 * repository.
 */
/* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call */
import { readFileSync } from 'node:fs'

/** What the harness needs from a registered platform. */
interface RegisteredPlatform {
  readonly icon?: string
}

/** The context a bundle's `apply` receives here: the one service it registers on. */
interface StubContext {
  readonly imMore: {
    register(platform: RegisteredPlatform): () => void
  }
}

/** The plugin face one built bundle's factory returns. */
interface ClientFace {
  readonly apply?: (ctx: StubContext) => void
}

/** One `window.__ModuleLoader__.load` call, as the bundle makes it. */
interface Registration {
  readonly id: string
  readonly factory: (require: (specifier: string) => unknown) => ClientFace
}

/**
 * Run one built bundle against a stub module loader and return the platforms its
 * plugin face registers.
 * @param bundleUrl - the built `lib/client.js` of a platform package.
 * @returns the platforms `apply` hands to `ctx.imMore.register`.
 * @throws when the bundle registers no single plugin face or no single platform.
 */
function registeredPlatformsOf(bundleUrl: URL): readonly RegisteredPlatform[] {
  const registrations: Registration[] = []
  const window = {
    __ModuleLoader__: {
      load(registration: Registration) {
        registrations.push(registration)
      },
    },
  }
  new Function('window', readFileSync(bundleUrl, 'utf8'))(window)
  if (registrations.length !== 1)
    throw new Error(
      `${bundleUrl.pathname}: ${registrations.length} registrations`,
    )
  const face = registrations[0]!.factory(() => {
    throw new Error('the client half requests no module-table word')
  })
  if (face.apply === undefined)
    throw new Error(`${bundleUrl.pathname}: the bundle exports no apply`)
  const platforms: RegisteredPlatform[] = []
  face.apply({
    imMore: {
      register(platform: RegisteredPlatform) {
        platforms.push(platform)
        return () => undefined
      },
    },
  })
  return platforms
}

/**
 * The platform one built bundle registers.
 * @param bundleUrl - the built `lib/client.js` of a platform package.
 * @returns the platform, with its icon source when it registers one.
 * @throws when the bundle registers no single platform.
 */
export function registeredPlatformOf(bundleUrl: URL): RegisteredPlatform {
  const platforms = registeredPlatformsOf(bundleUrl)
  if (platforms.length !== 1)
    throw new Error(`${bundleUrl.pathname}: ${platforms.length} platforms`)
  return platforms[0]!
}

/**
 * Percent-decode one inlined text source the way a browser reads a data URL:
 * the loader escapes only what would end the URL, so a literal `%` — an SVG
 * attribute such as `x1="50%"` — reaches the payload unescaped and
 * `decodeURIComponent` rejects it.
 * @param payload - the text after `data:<mime>,`.
 * @returns the original file bytes.
 */
function decodePercentEncoded(payload: string): Buffer {
  return Buffer.from(
    decodeURIComponent(payload.replace(/%(?![0-9a-fA-F]{2})/g, '%25')),
    'utf8',
  )
}

/**
 * The artwork one platform registered, decoded from its inlined `data:` source.
 * @param bundleUrl - the built `lib/client.js` of a platform package.
 * @returns the media type the loader gave the source, and its bytes.
 * @throws when the platform registers no icon, or the icon is no data URL.
 */
export function platformArtworkOf(bundleUrl: URL): {
  readonly mime: string
  readonly bytes: Buffer
} {
  const { icon } = registeredPlatformOf(bundleUrl)
  if (icon === undefined)
    throw new Error(`${bundleUrl.pathname}: the platform registers no icon`)
  const match = /^data:([^,;]+)(;base64)?,(.*)$/s.exec(icon)
  if (match === null)
    throw new Error(`${bundleUrl.pathname}: the icon is no data URL`)
  const [, mime, base64, payload] = match
  return {
    mime: mime!,
    bytes:
      base64 === undefined
        ? decodePercentEncoded(payload!)
        : Buffer.from(payload!, 'base64'),
  }
}
