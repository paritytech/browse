import { describe, expect, test } from 'bun:test'

const {
  honourOf,
  readAfterUnanswered,
  readAnswersVote,
  readHoldsSettled,
  settleHonourOf,
  settledHonour
} = await import('./honour')

describe('reading one subject’s Honour works', () => {
  test('shows the score of a voted subject', () => {
    expect(honourOf(3)).toEqual({ net: 3 })
    expect(honourOf(0)).toEqual({ net: 0 })
  })

  test('shows nothing for a subject nobody voted on', () => {
    expect(honourOf(undefined)).toBeUndefined()
    expect(honourOf(-1)).toBeUndefined()
  })
})

describe('a settled vote outlasting older reads works', () => {
  test('keeps the Honour a vote settled at for the syncs that started before it', () => {
    // Given
    const honour = { net: 2 }

    // When
    settleHonourOf('settled-up', honour)

    // Then
    expect(settledHonour().get('settled-up')).toEqual(honour)
  })

  test('keeps a clear that left no votes as no Honour, not as unknown', () => {
    // When
    settleHonourOf('settled-clear', undefined)

    // Then
    const settled = settledHonour()
    expect(settled.has('settled-clear')).toBe(true)
    expect(settled.get('settled-clear')).toBeUndefined()
  })

  test('keeps only the latest vote on a label', () => {
    // When
    settleHonourOf('settled-twice', { net: 0 })
    settleHonourOf('settled-twice', { net: 1 })

    // Then
    expect(settledHonour().get('settled-twice')).toEqual({ net: 1 })
  })

  test('keeps a vote settled from a later block over one that settles after it', () => {
    // Given
    settleHonourOf('settled-newer', { net: 5 }, 140)

    // When
    const shown = settleHonourOf('settled-newer', { net: 3 }, 121)

    // Then
    expect(shown).toEqual({ net: 5 })
    expect(settledHonour().get('settled-newer')).toEqual({ net: 5 })
  })

  test('gives way to a read from the block of the vote or later', () => {
    // Given
    const vote = { honour: { net: 2 }, block: 100, seq: 3 }

    // When
    const atBlock = readHoldsSettled(vote, { mark: 3, block: 100 })
    const later = readHoldsSettled(vote, { mark: 3, block: 105 })

    // Then
    expect(atBlock).toBe(true)
    expect(later).toBe(true)
  })

  test('outlasts a read that started later from a block before the vote', () => {
    // Given
    const vote = { honour: { net: 2 }, block: 100, seq: 3 }

    // When
    const lagging = readHoldsSettled(vote, { mark: 9, block: 99 })
    const unknown = readHoldsSettled(vote, { mark: 9, block: undefined })

    // Then
    expect(lagging).toBe(false)
    expect(unknown).toBe(false)
  })

  test('gives way to a read that started after a vote whose block is unknown', () => {
    // Given
    const vote = { honour: { net: 2 }, seq: 3 }

    // When
    const earlier = readHoldsSettled(vote, { mark: 2, block: 500 })
    const after = readHoldsSettled(vote, { mark: 3, block: 1 })

    // Then
    expect(earlier).toBe(false)
    expect(after).toBe(true)
  })
})

describe('reading the Honour of a product after a vote works', () => {
  test('answers for a vote whose block is unknown once the score moved', () => {
    // When
    const moved = readAnswersVote({ honour: { net: 2 }, block: 90 }, 1, undefined)
    const still = readAnswersVote({ honour: { net: 1 }, block: 90 }, 1, undefined)

    // Then
    expect(moved).toBe(true)
    expect(still).toBe(false)
  })

  test('answers for the vote from a later block, even when the score did not move', () => {
    // When
    const answers = readAnswersVote({ honour: { net: 1 }, block: 101 }, 1, 100)

    // Then
    expect(answers).toBe(true)
  })

  // A reorg can move the vote to a later block that the host never reported.
  test('answers at the number of the vote block only once the score moved', () => {
    // When
    const moved = readAnswersVote({ honour: { net: 2 }, block: 100 }, 1, 100)
    const still = readAnswersVote({ honour: { net: 1 }, block: 100 }, 1, 100)

    // Then
    expect(moved).toBe(true)
    expect(still).toBe(false)
  })

  test('does not answer from a block before the vote, even where the score moved', () => {
    // When
    const unmoved = readAnswersVote({ honour: { net: 1 }, block: 99 }, 1, 100)
    const movedByOthers = readAnswersVote({ honour: { net: 3 }, block: 99 }, 1, 100)

    // Then
    expect(unmoved).toBe(false)
    expect(movedByOthers).toBe(false)
  })

  test('leaves it to the press when every read lagged or failed', () => {
    // Given
    const lagging = { honour: { net: 1 }, block: 99 }

    // When
    const afterLag = readAfterUnanswered(lagging, 100)
    const afterFailures = readAfterUnanswered(undefined, 100)

    // Then
    expect(afterLag).toBeNull()
    expect(afterFailures).toBeNull()
  })

  test('takes the last read when the block of the vote is unknown', () => {
    // Given
    const last = { honour: { net: 1 }, block: 99 }

    // When
    const settled = readAfterUnanswered(last, undefined)

    // Then
    expect(settled).toEqual(last)
  })
})
