/**
 * The mark of one platform in a bot's icon seat: the platform's own icon when
 * it registers one, the project's outline mark otherwise. Both draw at the size
 * the caller's class gives, so the list tile and the add dialog share one path.
 */
import { useState } from 'react'
import { ImMoreIconOutline } from './ImMoreIconOutline.tsx'

/**
 * Draw the icon one platform registered, falling back to the project mark.
 * @param props - the icon source and the class sizing the seat.
 * @returns the decorative mark.
 */
export function PlatformIcon({
  icon,
  className,
}: {
  /** Image source the platform registered; absent, the project mark is drawn. */
  readonly icon?: string | undefined
  /** Layout class placing and sizing the mark. */
  readonly className?: string | undefined
}) {
  // A source that fails to load stays failed for that source only, so a changed icon draws again.
  const [failed, setFailed] = useState<string | undefined>()
  if (icon === undefined || failed === icon)
    return <ImMoreIconOutline className={className} />
  return (
    <img
      className={className}
      src={icon}
      alt=""
      aria-hidden="true"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => {
        setFailed(icon)
      }}
    />
  )
}
