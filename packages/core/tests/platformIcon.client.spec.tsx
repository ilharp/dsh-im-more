// @vitest-environment jsdom
/** The generic platform mark: the registered icon, the project fallback, and a source that never loads. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { PlatformIcon } from '../src/client/PlatformIcon.tsx'

afterEach(cleanup)

const icon = 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E'

it('draws the icon the platform registered', () => {
  const { container } = render(<PlatformIcon icon={icon} />)
  const image = container.querySelector('img')
  expect(image?.getAttribute('src')).toBe(icon)
  expect(image?.getAttribute('draggable')).toBe('false')
  expect(container.querySelector('svg')).toBeNull()
})

it('draws the project mark when the platform registered none', () => {
  const { container } = render(<PlatformIcon />)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('svg[fill="none"]')).toBeTruthy()
})

it('replaces an icon that fails to load with the project mark', () => {
  const { container } = render(<PlatformIcon icon={icon} />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('svg[fill="none"]')).toBeTruthy()
})
