import { describe, expect, test } from 'bun:test'

import type {
  CallErrorValue,
  HostHonourClearError,
  HostHonourVoteError,
  VersionedHostHonourClearError,
  VersionedHostHonourVoteError
} from '@parity/truapi'
import { err, ok } from 'neverthrow'

import type { HonourClearRefusal, HonourVoteRefusal } from './honour-vote'

const {
  directionAfterClearRefusal,
  directionAfterVoteRefusal,
  directionOfAction,
  honourAvailableIn,
  honourCallResult,
  honourClearRefusalMessage,
  honourFailedMessage,
  honourRecordedMessage,
  honourVoteRefusalMessage
} = await import('./honour-vote')

const NOW = Date.UTC(2026, 11, 2, 12)
const HOUR = 3_600_000

const voteError = (error: HostHonourVoteError): CallErrorValue<VersionedHostHonourVoteError> => ({
  tag: 'Domain',
  value: { tag: 'V1', value: error }
})
const clearError = (
  error: HostHonourClearError
): CallErrorValue<VersionedHostHonourClearError> => ({
  tag: 'Domain',
  value: { tag: 'V1', value: error }
})

describe('honour vote works', () => {
  test('reports a vote the host submitted', () => {
    expect(honourCallResult(ok(undefined), 'vote')).toEqual({ submitted: true })
  })

  test("unwraps the vote's refusals from their version envelope", () => {
    // Given
    const errors: HostHonourVoteError[] = [
      { tag: 'InvalidSubject' },
      { tag: 'InProgress' },
      { tag: 'Declined' },
      { tag: 'AlreadyVoted' },
      { tag: 'NotEligible' },
      { tag: 'Unreachable' }
    ]

    // When
    const results = errors.map((error) => honourCallResult(err(voteError(error)), 'vote'))

    // Then
    expect(results).toEqual(errors.map(({ tag }) => ({ submitted: false, refusal: tag })))
  })

  test('turns when a frozen vote can move into milliseconds', () => {
    // Given
    const seconds = BigInt(NOW / 1000 + 13 * 3600)

    // When
    const change = honourCallResult(
      err(voteError({ tag: 'ChangeTooSoon', value: { availableAt: seconds } })),
      'vote'
    )
    const clear = honourCallResult(
      err(clearError({ tag: 'ClearTooSoon', value: { availableAt: seconds } })),
      'clear'
    )

    // Then
    const availableAt = NOW + 13 * HOUR
    expect(change).toEqual({ submitted: false, refusal: 'ChangeTooSoon', availableAt })
    expect(clear).toEqual({ submitted: false, refusal: 'ClearTooSoon', availableAt })
  })

  test('tells a host that cannot take votes from one that will not let Browse ask', () => {
    expect(honourCallResult(err({ tag: 'Unsupported' }), 'vote')).toEqual({
      submitted: false,
      refusal: 'Unsupported'
    })
    expect(honourCallResult(err({ tag: 'Denied' }), 'clear')).toEqual({
      submitted: false,
      refusal: 'Denied'
    })
  })

  test('reports every other host failure as failed', () => {
    // Given
    const failures: CallErrorValue<VersionedHostHonourVoteError>[] = [
      { tag: 'HostFailure', value: { reason: 'panicked' } },
      { tag: 'MalformedFrame', value: { reason: 'short' } },
      { tag: 'Cancelled' }
    ]

    // When
    const results = failures.map((failure) => honourCallResult(err(failure), 'vote'))

    // Then
    expect(results).toEqual(failures.map(() => ({ submitted: false, refusal: 'Failed' })))
  })

  test('says when a frozen vote can move in hours, minutes, or a moment', () => {
    expect(honourAvailableIn(NOW + 12.2 * HOUR, NOW)).toBe('in 13 h')
    expect(honourAvailableIn(NOW + 25 * 60_000, NOW)).toBe('in 25 min')
    expect(honourAvailableIn(NOW - 20_000, NOW)).toBe('in a moment')
  })

  test('has words for every refusal', () => {
    // Given
    const votes: HonourVoteRefusal[] = [
      'InvalidSubject',
      'InProgress',
      'Declined',
      'AlreadyVoted',
      'ChangeTooSoon',
      'NoPointAvailable',
      'NotEligible',
      'Unreachable',
      'Unsupported',
      'Denied',
      'Failed'
    ]
    const clears: HonourClearRefusal[] = [
      'InvalidSubject',
      'InProgress',
      'Declined',
      'NotVoted',
      'ClearTooSoon',
      'NotEligible',
      'Unreachable',
      'Unsupported',
      'Denied',
      'Failed'
    ]

    // When
    const words = [
      ...votes.map((refusal) => honourVoteRefusalMessage({ refusal }, 'Chess', NOW)),
      ...clears.map((refusal) => honourClearRefusalMessage({ refusal }, 'Chess', NOW))
    ]

    // Then
    expect(words.every((message) => message.length > 0)).toBe(true)
  })

  test('tells the user when they can change or remove a frozen vote', () => {
    // Given
    const availableAt = NOW + 13 * HOUR

    // When
    const change = honourVoteRefusalMessage({ refusal: 'ChangeTooSoon', availableAt }, 'Chess', NOW)
    const clear = honourClearRefusalMessage({ refusal: 'ClearTooSoon', availableAt }, 'Chess', NOW)

    // Then
    expect(change).toBe('You can change your vote on Chess in 13 h')
    expect(clear).toBe('You can remove your vote on Chess in 13 h')
  })

  test('tells the user a press is still on its way', () => {
    expect(honourVoteRefusalMessage({ refusal: 'InProgress' }, 'Chess', NOW)).toBe(
      'Your vote on Chess is still being recorded'
    )
  })

  test('words a vote in a block by what it did', () => {
    expect(honourRecordedMessage({ tag: 'Vote', value: 'Up' }, 0, 'Chess')).toBe(
      'Your vote on Chess counts'
    )
    expect(honourRecordedMessage({ tag: 'Vote', value: 'Up' }, -1, 'Chess')).toBe(
      'Your vote on Chess is changed'
    )
    expect(honourRecordedMessage({ tag: 'Clear' }, 1, 'Chess')).toBe(
      'Your vote on Chess is removed'
    )
  })

  test('words a failed vote and a failed clear apart', () => {
    expect(honourFailedMessage({ tag: 'Vote', value: 'Down' }, 'Expired', 'Chess')).toBe(
      "Your vote on Chess didn't go through in time. Try again"
    )
    expect(honourFailedMessage({ tag: 'Clear' }, 'Rejected', 'Chess')).toBe(
      "Your vote on Chess wasn't removed. Try again"
    )
  })

  test('reads the direction a vote or clear leaves', () => {
    expect(directionOfAction({ tag: 'Vote', value: 'Up' })).toBe(1)
    expect(directionOfAction({ tag: 'Vote', value: 'Down' })).toBe(-1)
    expect(directionOfAction({ tag: 'Clear' })).toBe(0)
  })

  test('learns the direction from a refusal that names it', () => {
    expect(directionAfterVoteRefusal(1, 'ChangeTooSoon', 0)).toBe(-1)
    expect(directionAfterVoteRefusal(-1, 'Declined', 1)).toBe(1)
    expect(directionAfterClearRefusal('NotVoted', 1)).toBe(0)
    expect(directionAfterClearRefusal('ClearTooSoon', 1)).toBe(1)
  })

  test('learns nothing from AlreadyVoted, which the host answers for either direction', () => {
    expect(directionAfterVoteRefusal(1, 'AlreadyVoted', 0)).toBe(0)
  })
})
