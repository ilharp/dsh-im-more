/** The im-more project mark as a hairline glyph for the sidebar entry; the page surfaces use the filled `ImMoreIcon`. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the project mark as a hairline glyph at the size the sidebar asks for; the sidebar owns the row's accessible
 * label. The path is the mark's standard geometry flattened to fill the 1024 box and stroked instead of filled;
 * `non-scaling-stroke` pins the line to one device pixel at every size, as the product glyphs do, and `currentColor`
 * keeps it legible on the surface.
 * @param props - the sidebar's icon share: the requested edge and whether the panel is selected.
 * @returns the decorative icon.
 */
export function ImMoreIconOutline({ size }: PropsRuntime<'sidebar.panellist'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M191.0401 456.4045c5.6457 -37.3167 15.5601 -72.7056 32.0841 -106.029q88.4034 -178.0461 284.4882 -213.0219a219.7692 219.7692 0 0 1 35.5266 -3.1671c15.0093 -0.2754 22.4451 6.6096 22.7205 21.4812c0.5508 30.7071 0.5508 61.5519 0 92.259c-0.1377 13.9077 -6.3342 20.7927 -20.1042 22.8582c-26.5761 3.8556 -52.8768 8.8128 -77.3874 20.3796c-83.8593 40.0707 -133.0182 106.029 -142.1064 198.8388c-12.1176 126.2709 75.735 238.6341 200.9043 259.2891a234.2277 234.2277 0 0 0 131.9166 -15.8355a82.3446 82.3446 0 0 1 9.7767 -3.4425c11.7045 -3.3048 19.5534 -1.1016 26.0253 9.5013c10.8783 17.2125 20.7927 34.9758 31.1202 52.6014c5.2326 9.2259 10.7406 18.1764 15.4224 27.54c7.5735 15.0093 4.6818 23.9598 -10.0521 31.9464c-33.4611 17.901 -69.5385 28.6416 -106.8552 34.0119c-103.275 15.0093 -198.1503 -7.0227 -282.4227 -68.85c-82.2069 -60.4503 -131.9166 -141.831 -149.6799 -242.4897c-0.4131 -2.2032 -0.9639 -4.5441 -1.5147 -7.7112H27.4525c-15.4224 0 -23.409 -7.9866 -23.409 -23.2713V479.2627c0 -14.7339 8.1243 -22.8582 23.1336 -22.8582Zm501.3657 0h302.94c17.3502 0 24.9237 7.4358 24.9237 24.5106v62.6535c0 14.8716 -8.1243 22.9959 -22.9959 22.9959H692.4058c-17.7633 38.0052 -46.4049 64.3059 -86.751 76.6989c-29.4678 9.0882 -58.9356 7.9866 -87.8526 -2.6163c-57.5586 -21.3435 -94.5999 -79.4529 -89.3673 -139.9032s50.3982 -112.3632 109.4715 -124.2054C599.7337 364.1455 663.7642 394.0264 692.4058 456.4045Z"
      />
    </svg>
  )
}
