// @vitest-environment jsdom
/** The filled mark as the page composes it: several instances share one document, so each owns its gradient id. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { ImMoreIcon } from '../src/client/ImMoreIcon.tsx'

afterEach(cleanup)

it('gives every instance its own gradient id and fills from it', () => {
  const { container } = render(
    <>
      <ImMoreIcon />
      <ImMoreIcon />
      <ImMoreIcon />
    </>,
  )
  const marks = [...container.querySelectorAll('svg')]
  expect(marks).toHaveLength(3)
  const ids = marks.map((mark) => mark.querySelector('linearGradient')?.id)
  expect(new Set(ids).size).toBe(3)
  for (const [index, mark] of marks.entries()) {
    expect(ids[index]).toBeTruthy()
    expect(mark.querySelector('path')?.getAttribute('fill')).toBe(
      `url(#${ids[index]})`,
    )
  }
})
