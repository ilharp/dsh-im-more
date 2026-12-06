import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActionRequests } from '../src/request.ts'
import type { ActionFrame } from '../src/request.ts'
import { TimeoutError } from '../src/types.ts'

/** A request table whose frames are recorded instead of sent. */
function table(timeoutMs = 1_000) {
  const frames: ActionFrame[] = []
  const requests = new ActionRequests((frame) => frames.push(frame), timeoutMs)
  return { frames, requests }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('action requests', () => {
  it('sends the action, its parameters and a growing echo', () => {
    const { frames, requests } = table()
    void requests.request('get_login_info', {})
    void requests.request('delete_msg', { message_id: 1 })
    expect(frames).toEqual([
      { action: 'get_login_info', params: {}, echo: 1 },
      { action: 'delete_msg', params: { message_id: 1 }, echo: 2 },
    ])
  })

  it('resolves the call waiting for an echo', async () => {
    const { requests } = table()
    const pending = requests.request('get_status', {})
    expect(
      requests.resolve({
        status: 'ok',
        retcode: 0,
        data: { online: true },
        echo: 1,
      }),
    ).toBe(true)
    await expect(pending).resolves.toMatchObject({ retcode: 0 })
  })

  it('delivers answers that arrive out of order', async () => {
    const { requests } = table()
    const first = requests.request('a', {})
    const second = requests.request('b', {})
    requests.resolve({ status: 'ok', retcode: 0, data: 'second', echo: 2 })
    requests.resolve({ status: 'ok', retcode: 0, data: 'first', echo: 1 })
    await expect(first).resolves.toMatchObject({ data: 'first' })
    await expect(second).resolves.toMatchObject({ data: 'second' })
  })

  it('ignores an answer nobody waits for', () => {
    const { requests } = table()
    expect(
      requests.resolve({ status: 'ok', retcode: 0, data: null, echo: 99 }),
    ).toBe(false)
  })

  it('ignores a frame without an echo', () => {
    const { requests } = table()
    expect(requests.resolve({ status: 'ok', retcode: 0, data: null })).toBe(
      false,
    )
  })

  it('rejects a call that is not answered in time and forgets it', async () => {
    vi.useFakeTimers()
    const { requests } = table(50)
    const pending = requests.request('get_status', {})
    const settled = expect(pending).rejects.toBeInstanceOf(TimeoutError)
    await vi.advanceTimersByTimeAsync(50)
    await settled
    // The forgotten call cannot be answered any more.
    expect(
      requests.resolve({ status: 'ok', retcode: 0, data: null, echo: 1 }),
    ).toBe(false)
  })

  it('refuses every waiting call when the connection closes', async () => {
    const { requests } = table()
    const first = requests.request('a', {})
    const second = requests.request('b', {})
    const failure = new Error('closed')
    requests.rejectAll(failure)
    await expect(first).rejects.toBe(failure)
    await expect(second).rejects.toBe(failure)
    await expect(requests.request('c', {})).rejects.toBe(failure)
  })

  it('rejects a call whose frame cannot be sent', async () => {
    const requests = new ActionRequests(() => {
      throw new Error('socket is gone')
    }, 1_000)
    await expect(requests.request('a', {})).rejects.toThrow('socket is gone')
  })
})
