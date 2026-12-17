import { describe, expect, test } from 'bun:test'

import type { HonourAction, HostHonourStatusSubscribeItem } from '@parity/truapi'

import type { HonourSession, HonourShown } from './honour-status'

const {
  PRESS_GIVE_UP_MS,
  STALE_END_MS,
  applyHonourStatus,
  givenUp,
  pressInFlight,
  pressSubmitted,
  scoreBeforePress,
  shownDirection,
  shownHonour,
  withAction
} = await import('./honour-status')

const UP: HonourAction = { tag: 'Vote', value: 'Up' }
const DOWN: HonourAction = { tag: 'Vote', value: 'Down' }
const CLEAR: HonourAction = { tag: 'Clear' }
const HASH = `0x${'ab'.repeat(32)}` as const

const pending = (action: HonourAction): HostHonourStatusSubscribeItem => ({
  tag: 'Pending',
  value: { action }
})
const inBlock = (action: HonourAction, blockNumber = 100n): HostHonourStatusSubscribeItem => ({
  tag: 'InBlock',
  value: { action, blockHash: HASH, blockNumber }
})
const done = (action: HonourAction): HostHonourStatusSubscribeItem => ({
  tag: 'Done',
  value: { action }
})
const NONE: HostHonourStatusSubscribeItem = { tag: 'None' }

// honourtest before Vera's vote: Tally 1.
const BEFORE: HonourShown = { net: 1 }
const UNVOTED: HonourSession = { direction: 0 }

/** Apply statuses one after another at time `at`, collecting the effects. */
function run(session: HonourSession, statuses: HostHonourStatusSubscribeItem[], at = 1_000) {
  const effects = []
  let now = session
  for (const status of statuses) {
    const step = applyHonourStatus(now, status, BEFORE, at)
    now = step.session
    effects.push(step.effects)
  }
  return { session: now, effects }
}

describe('following a vote works', () => {
  test('shows a vote as counted from the host answer, and announces it once in a block', () => {
    // Given
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 0)

    // When
    const waiting = run(pressed, [pending(UP)]).session
    const { session, effects } = run(pressed, [pending(UP), inBlock(UP)])

    // Then
    expect(shownHonour(pressed, undefined)).toEqual({ net: 2 })
    expect(shownHonour(waiting, undefined)).toEqual({ net: 2 })
    expect(session.press?.stage).toBe('inblock')
    expect(shownHonour(session, undefined)).toEqual({ net: 2 })
    expect(shownDirection(session)).toBe(1)
    expect(pressInFlight(session)).toBe(true)
    expect(effects).toEqual([{}, { announce: true }])
  })

  // A read from before the press would otherwise take the vote back out.
  test('keeps counting a press with no block known whatever block Browse has read', () => {
    // Given
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 0)

    // When
    const waiting = run(pressed, [pending(UP)]).session

    // Then
    expect(shownHonour(pressed, 130)).toEqual({ net: 2 })
    expect(shownHonour(waiting, 130)).toEqual({ net: 2 })
  })

  // Browse can read far behind the host, so the read at the end need not hold the press.
  test('keeps counting a press that ends with no block known until a later read', () => {
    // Given
    const waiting = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [pending(UP)]).session

    // When
    const { session } = applyHonourStatus(waiting, done(UP), BEFORE, 1_000, 130)
    const unread = applyHonourStatus(waiting, done(UP), BEFORE, 1_000, undefined).session

    // Then
    expect(shownHonour(session, 130)).toEqual({ net: 2 })
    expect(shownHonour(session, 131)).toBeUndefined()
    expect(shownHonour(unread, undefined)).toEqual({ net: 2 })
    expect(shownHonour(unread, 0)).toBeUndefined()
    expect(shownDirection(session)).toBe(1)
  })

  // The host takes a new press only once the one before it ended, which Browse can hear later.
  test('counts a press still on its way in the score before the next one', () => {
    // Given
    const waiting = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [pending(UP)]).session

    // When
    const down = pressSubmitted(waiting, DOWN, scoreBeforePress(waiting, BEFORE, 130), 20_000)
    const clear = pressSubmitted(waiting, CLEAR, scoreBeforePress(waiting, BEFORE, 130), 20_000)

    // Then
    expect(shownHonour(down, 130)).toEqual({ net: 0 })
    expect(shownHonour(clear, 130)).toEqual({ net: 1 })
    expect(shownDirection(clear)).toBe(1)
  })

  test('counts a press on its way in the score before the next one before a read holds it', () => {
    // Given
    const found = run(UNVOTED, [inBlock(UP, 100n)]).session

    // When
    const unread = scoreBeforePress(found, BEFORE, 99)
    const read = scoreBeforePress(found, { net: 2 }, 100)

    // Then
    expect(unread).toEqual({ net: 2 })
    expect(read).toEqual({ net: 2 })
  })

  // Right after a reload, the cached score can already include the press.
  test('takes the cached score before the next press while the label has no read yet', () => {
    // Given
    const found = run(UNVOTED, [inBlock(UP, 100n)]).session

    // When
    const before = scoreBeforePress(found, { net: 2 }, undefined)

    // Then
    expect(before).toEqual({ net: 2 })
  })

  test('marks a vote final without announcing it again', () => {
    // Given
    const { session: counted } = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [inBlock(UP)])

    // When
    const { session, effects } = run(counted, [done(UP)])

    // Then
    expect(effects[0]).toEqual({ announce: false, final: true })
    expect(session.direction).toBe(1)
    expect(pressInFlight(session)).toBe(false)
  })

  test('announces at done when no status showed the block', () => {
    // When
    const { effects } = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [pending(UP), done(UP)])

    // Then
    expect(effects[1]).toEqual({ announce: true, final: true })
  })

  test('counts a vote once however often the host reports its block', () => {
    // Given
    const { session: counted } = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [inBlock(UP)])

    // When
    const { session, effects } = run(counted, [inBlock(UP), inBlock(UP)])

    // Then
    expect(shownHonour(session, undefined)).toEqual({ net: 2 })
    expect(effects.map((effect) => effect.announce)).toEqual([false, false])
  })

  test('keeps counting a vote a reorg moved out of its block, and does not announce it again', () => {
    // Given
    const { session: counted } = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [inBlock(UP)])

    // When
    const reorged = run(counted, [pending(UP)])
    const again = run(reorged.session, [inBlock(UP, 101n)])

    // Then
    expect(shownHonour(reorged.session, 100)).toEqual({ net: 2 })
    expect(again.effects[0]).toEqual({ announce: false })
  })

  // Browse's own connection can learn of the block later than the host does.
  test('shows the computed score until a read is from the block of the press or later', () => {
    // Given
    const { session } = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [inBlock(UP, 100n)])
    const final = run(session, [done(UP)]).session

    // When
    const lagging = shownHonour(session, 99)
    const atBlock = shownHonour(session, 100)
    const finalLagging = shownHonour(final, 99)
    const finalLater = shownHonour(final, 130)

    // Then
    expect(lagging).toEqual({ net: 2 })
    expect(atBlock).toBeUndefined()
    expect(finalLagging).toEqual({ net: 2 })
    expect(finalLater).toBeUndefined()
  })

  test('keeps the block that holds a press, and drops it when a reorg moves the press out', () => {
    // Given
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 0)

    // When
    const counted = run(pressed, [pending(UP), inBlock(UP, 120n)]).session
    const reorged = run(counted, [pending(UP)]).session

    // Then
    expect(counted.press?.block).toBe(120)
    expect(reorged.press?.block).toBeUndefined()
  })

  // A paired host votes up again after the up vote of this page ended.
  test('starts a new press for a later one with the same action', () => {
    // Given
    const ended = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [pending(UP), done(UP)]).session

    // When
    const { session } = run(ended, [pending(UP)], 9_000)

    // Then
    expect(session.press?.stage).toBe('pending')
    expect(session.press?.local).toBe(false)
  })

  test('treats every status of a press as the same press', () => {
    // Given
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 42)

    // When
    const { session } = run(pressed, [pending(UP), inBlock(UP), done(UP)])

    // Then
    expect(session.press?.local).toBe(true)
    expect(session.press?.stagedAt.submitted).toBe(42)
  })

  // Browse need not follow a label after a reload once its vote is gone.
  test('forgets the label once a clear is final, also one found on load', () => {
    // When
    const pressed = run(pressSubmitted({ direction: 1 }, CLEAR, BEFORE, 0), [
      pending(CLEAR),
      done(CLEAR)
    ])
    const found = run(UNVOTED, [done(CLEAR)])

    // Then
    expect(pressed.effects[1]).toEqual({ announce: true, final: true, forget: true })
    expect(found.effects).toEqual([{ forget: true }])
  })

  test('keeps when each stage first showed', () => {
    // Given
    let session = pressSubmitted(UNVOTED, UP, BEFORE, 10)

    // When
    session = applyHonourStatus(session, pending(UP), BEFORE, 20).session
    session = applyHonourStatus(session, inBlock(UP), BEFORE, 30).session
    session = applyHonourStatus(session, inBlock(UP), BEFORE, 40).session
    session = applyHonourStatus(session, done(UP), BEFORE, 50).session

    // Then
    expect(session.press?.stagedAt).toEqual({ submitted: 10, pending: 20, inblock: 30, done: 50 })
  })

  test('keeps showing the vote a clear removes until a block holds the clear', () => {
    // Given
    const pressed = pressSubmitted({ direction: 1 }, CLEAR, BEFORE, 0)

    // When
    const waiting = run(pressed, [pending(CLEAR)]).session
    const removed = run(waiting, [inBlock(CLEAR)]).session

    // Then
    expect(shownDirection(pressed)).toBe(1)
    expect(shownDirection(waiting)).toBe(1)
    expect(shownDirection(removed)).toBe(0)
  })

  // This page voted down, another host removed that vote since, and pressing
  // the filled arrow answers NotVoted.
  test('lets a refusal after a finished press correct the arrows', () => {
    // Given
    const { session: voted } = run(pressSubmitted(UNVOTED, DOWN, BEFORE, 0), [
      inBlock(DOWN),
      done(DOWN)
    ])

    // When
    const corrected: HonourSession = { ...voted, direction: 0 }

    // Then
    expect(shownDirection(voted)).toBe(-1)
    expect(shownDirection(corrected)).toBe(0)
  })

  test('changes a vote and removes one from the score before it', () => {
    // Changing an up vote to down leaves the default of -1.
    expect(withAction(BEFORE, 1, DOWN)).toEqual({})
    expect(withAction(BEFORE, 1, CLEAR)).toEqual({ net: 0 })
    expect(withAction(undefined, 0, UP)).toEqual({ net: 0 })
  })

  test('picks up a vote this product cast before a reload', () => {
    // When
    const { session, effects } = run(UNVOTED, [done(DOWN)])

    // Then
    expect(session).toEqual({ direction: -1 })
    expect(effects[0]).toEqual({})
  })

  test('follows a press from before a reload without announcing it', () => {
    // When
    const { session, effects } = run(UNVOTED, [pending(UP), inBlock(UP)])

    // Then
    expect(session.press?.local).toBe(false)
    expect(effects[1]?.announce).toBe(false)
    expect(shownHonour(session, undefined)).toEqual({ net: 2 })
  })

  // Browse can read the block that holds it before the host reports that block.
  test('shows the read score for a press from before a reload while no block is known', () => {
    // When
    const { session } = run(UNVOTED, [pending(UP)])

    // Then
    expect(shownHonour(session, 101)).toBeUndefined()
    expect(scoreBeforePress(session, { net: 2 }, 101)).toEqual({ net: 2 })
    expect(shownDirection(session)).toBe(1)
  })

  // The cached score can already include a vote that was in a block before the reload.
  test('shows the read score for a press from before a reload first seen in a block', () => {
    // When
    const { session } = run(UNVOTED, [inBlock(UP)])

    // Then
    expect(session.press?.block).toBe(100)
    expect(shownHonour(session, undefined)).toBeUndefined()
  })
})

describe('following a vote fails', () => {
  test('rolls a failed press back and tells the user', () => {
    // Given
    const voted: HonourSession = { direction: -1 }
    const pressed = pressSubmitted(voted, UP, BEFORE, 0)
    const failed: HostHonourStatusSubscribeItem = {
      tag: 'Failed',
      value: { action: UP, reason: 'Expired' }
    }

    // When
    const { session, effects } = run(pressed, [pending(UP), failed])

    // Then
    expect(session.direction).toBe(-1)
    expect(shownDirection(session)).toBe(-1)
    expect(shownHonour(session, undefined)).toBeUndefined()
    expect(pressInFlight(session)).toBe(false)
    expect(effects[1]).toEqual({ failed: { action: UP, reason: 'Expired' } })
  })

  test('tells the user once when a card that comes back hears the end again', () => {
    // Given
    const failed: HostHonourStatusSubscribeItem = {
      tag: 'Failed',
      value: { action: UP, reason: 'Rejected' }
    }
    const { session: ended } = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [pending(UP), failed])
    const { session: final } = run(pressSubmitted(UNVOTED, DOWN, BEFORE, 0), [
      pending(DOWN),
      done(DOWN)
    ])

    // When
    const failedAgain = run(ended, [failed])
    const doneAgain = run(final, [done(DOWN)])

    // Then
    expect(failedAgain.effects).toEqual([{}])
    expect(doneAgain.effects).toEqual([{}])
  })

  test('follows again when the first status is from before the press', () => {
    // Given
    const pressed = pressSubmitted({ direction: 1 }, CLEAR, BEFORE, 0)

    // When
    const { session, effects } = run(pressed, [NONE, done(UP)])

    // Then
    expect(effects).toEqual([{ stale: true }, { stale: true }])
    expect(session.press?.stage).toBe('submitted')
  })

  // An up vote expired, and the user presses up again.
  test('takes the end of an earlier press with the same action for stale at first', () => {
    // Given
    const expired: HostHonourStatusSubscribeItem = {
      tag: 'Failed',
      value: { action: UP, reason: 'Expired' }
    }
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 0)

    // When
    const { session, effects } = run(pressed, [expired, done(UP)], STALE_END_MS - 1)

    // Then
    expect(effects).toEqual([{ stale: true }, { stale: true }])
    expect(session.press?.stage).toBe('submitted')
  })

  test('reports a press that fails before any other status once it is no longer early', () => {
    // Given
    const rejected: HostHonourStatusSubscribeItem = {
      tag: 'Failed',
      value: { action: UP, reason: 'Rejected' }
    }
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 0)

    // When
    const { session, effects } = run(pressed, [rejected], STALE_END_MS)

    // Then
    expect(effects).toEqual([{ failed: { action: UP, reason: 'Rejected' }, forget: true }])
    expect(pressInFlight(session)).toBe(false)
  })

  test('lets go of a press no status showed in time, back to the direction before it', () => {
    // Given
    const pressed = pressSubmitted(UNVOTED, UP, BEFORE, 0)

    // When
    const early = givenUp(pressed, PRESS_GIVE_UP_MS - 1)
    const late = givenUp(pressed, PRESS_GIVE_UP_MS)

    // Then
    expect(early).toBe(pressed)
    expect(late).toEqual({ direction: 0 })
    expect(shownHonour(late, undefined)).toBeUndefined()
  })

  // The card still follows the label, so a status can arrive after it let go.
  test('follows a press the card let go of when its status arrives late', () => {
    // Given
    const letGo = givenUp(pressSubmitted(UNVOTED, UP, BEFORE, 0), PRESS_GIVE_UP_MS)
    const failed: HostHonourStatusSubscribeItem = {
      tag: 'Failed',
      value: { action: UP, reason: 'Expired' }
    }

    // When
    const counted = run(letGo, [pending(UP), inBlock(UP, 100n)]).session
    const rolledBack = run(letGo, [pending(UP), failed]).session

    // Then
    expect(shownHonour(counted, 99)).toEqual({ net: 2 })
    expect(shownDirection(rolledBack)).toBe(0)
  })

  test('keeps a press a status showed, however long it takes', () => {
    // Given
    const waiting = run(pressSubmitted(UNVOTED, UP, BEFORE, 0), [pending(UP)]).session

    // When
    const later = givenUp(waiting, 10 * PRESS_GIVE_UP_MS)

    // Then
    expect(later).toBe(waiting)
  })

  test('forgets a label the host has no status for', () => {
    expect(run(UNVOTED, [NONE])).toEqual({ session: UNVOTED, effects: [{ forget: true }] })
  })
})
