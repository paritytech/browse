import { describe, expect, test } from 'bun:test'

const { honourBlockOf, honourOf, newestHonour, recordHonourRead } = await import('./honour')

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

describe('recording Honour reads works', () => {
  test('gives every label read an entry, with no score for one nobody voted on', () => {
    // When
    const scores = recordHonourRead(['read-voted', 'read-unvoted'], [4, -1], 100)

    // Then
    expect(scores.get('read-voted')).toEqual({ net: 4 })
    expect(scores.has('read-unvoted')).toBe(true)
    expect(scores.get('read-unvoted')).toBeUndefined()
  })

  // A sync reads the finalized block while the watch reads best blocks, so a
  // read can land after one from a later block.
  test('keeps the score of a later block over a read from an earlier one that lands after it', () => {
    // Given
    recordHonourRead(['read-order'], [5], 140)

    // When
    const late = recordHonourRead(['read-order'], [3], 121)

    // Then
    expect(late.get('read-order')).toEqual({ net: 5 })
    expect(newestHonour().get('read-order')).toEqual({ net: 5 })
    expect(honourBlockOf('read-order')).toBe(140)
  })

  test('takes a read from a later block, also when it clears the score', () => {
    // Given
    recordHonourRead(['read-clear'], [0], 200)

    // When
    const cleared = recordHonourRead(['read-clear'], [undefined], 201)

    // Then
    expect(cleared.get('read-clear')).toBeUndefined()
    expect(newestHonour().has('read-clear')).toBe(true)
    expect(honourBlockOf('read-clear')).toBe(201)
  })
})
