/**
 * The im-more mark as the page draws it: the brand gradient, not a glyph that rides `currentColor`. The sidebar entry
 * uses the outline variant in `ImMoreIconOutline.tsx` instead.
 */
import { useId } from 'react'

/**
 * A per-instance `<linearGradient>` id: the mark repeats across the page heading, the bot cards, the empty state and
 * the add dialog's platform cards, and duplicate document ids would make every `url(#…)` resolve to the first instance.
 * @returns a document-unique gradient id.
 */
const useMarkId = (): string => `imMoreMark_${useId().replace(/[^\w-]/g, '')}`

/**
 * Render the filled project mark; the consumer's class owns the edge it is drawn at.
 * @param props - the mark's share: the layout class sizing it.
 * @returns the decorative mark.
 */
export function ImMoreIcon({
  className,
}: {
  /** Layout class placing and sizing the mark. */
  readonly className?: string | undefined
}) {
  const uid = useMarkId()
  return (
    <svg
      className={className}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient
          id={uid}
          gradientUnits="userSpaceOnUse"
          x1="962.07"
          x2="30.96"
        >
          <stop offset="0" stopColor="#6db9fb" />
          <stop offset="1" stopColor="#3650de" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${uid})`}
        d="M278.3,472.5c4.1-27.1,11.3-52.8,23.3-77q64.2-129.3,206.6-154.7a159.6,159.6,0,0,1,25.8-2.3c10.9-.2,16.3,4.8,16.5,15.6.4,22.3.4,44.7,0,67-.1,10.1-4.6,15.1-14.6,16.6-19.3,2.8-38.4,6.4-56.2,14.8-60.9,29.1-96.6,77-103.2,144.4-8.8,91.7,55,173.3,145.9,188.3a170.1,170.1,0,0,0,95.8-11.5,59.8,59.8,0,0,1,7.1-2.5c8.5-2.4,14.2-.8,18.9,6.9,7.9,12.5,15.1,25.4,22.6,38.2,3.8,6.7,7.8,13.2,11.2,20,5.5,10.9,3.4,17.4-7.3,23.2-24.3,13-50.5,20.8-77.6,24.7-75,10.9-143.9-5.1-205.1-50-59.7-43.9-95.8-103-108.7-176.1-.3-1.6-.7-3.3-1.1-5.6H159.5c-11.2,0-17-5.8-17-16.9V489.1c0-10.7,5.9-16.6,16.8-16.6Zm364.1,0h220c12.6,0,18.1,5.4,18.1,17.8v45.5c0,10.8-5.9,16.7-16.7,16.7H642.4c-12.9,27.6-33.7,46.7-63,55.7-21.4,6.6-42.8,5.8-63.8-1.9-41.8-15.5-68.7-57.7-64.9-101.6s36.6-81.6,79.5-90.2C575.1,405.5,621.6,427.2,642.4,472.5Z"
      />
    </svg>
  )
}
