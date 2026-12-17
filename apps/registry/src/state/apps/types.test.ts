import { describe, expect, test } from 'bun:test'

import type { AppEntry } from './types'

const { filterApps } = await import('./types')

function app(label: string, extra: Partial<AppEntry> = {}): AppEntry {
  return {
    label,
    name: label,
    description: `${label} description`,
    iconCid: 'cid',
    contentHash: `ipfs://Qm${label}`,
    isLive: true,
    attestationCount: 0,
    hasUserAttested: false,
    certificates: [],
    publishedAt: null,
    ...extra
  }
}

const CERTIFICATE = {
  id: 'fingerprint',
  issuedAt: 0,
  expiresAt: 0
} as unknown as AppEntry['certificates'][number]

const order = (apps: AppEntry[], sort: 'relevant' | 'honoured' | 'new', query = '') =>
  filterApps(apps, query, 'all', undefined, undefined, undefined, sort).map((entry) => entry.label)

describe('ordering by Honour works', () => {
  test('puts the most honoured app first, and a downvoted one below one nobody voted on', () => {
    // Given
    const apps = [
      app('unvoted'),
      app('downvoted', { honour: -3 }),
      app('liked', { honour: 4 }),
      app('one-up', { honour: 0 })
    ]

    // When
    const sorted = order(apps, 'honoured')

    // Then
    expect(sorted).toEqual(['liked', 'one-up', 'unvoted', 'downvoted'])
  })

  test('ranks apps with the same score by relevance', () => {
    // Given
    const apps = [
      app('plain', { honour: 1 }),
      app('certified', { honour: 1, certificates: [CERTIFICATE] })
    ]

    // When
    const sorted = order(apps, 'honoured')

    // Then
    expect(sorted).toEqual(['certified', 'plain'])
  })

  test('keeps the closest match first when searching', () => {
    // Given
    const apps = [app('chess-clock', { honour: 9 }), app('chess')]

    // When
    const sorted = order(apps, 'honoured', 'chess')

    // Then
    expect(sorted).toEqual(['chess', 'chess-clock'])
  })
})

describe('ranking by relevance works', () => {
  test('lifts an honoured app over one with more recommendations', () => {
    // Given
    const apps = [app('recommended', { attestationCount: 5 }), app('honoured', { honour: 2 })]

    // When
    const sorted = order(apps, 'relevant')

    // Then
    expect(sorted).toEqual(['honoured', 'recommended'])
  })

  test('ranks a downvoted app below one nobody voted on', () => {
    // Given
    const apps = [app('downvoted', { honour: -2 }), app('unvoted')]

    // When
    const sorted = order(apps, 'relevant')

    // Then
    expect(sorted).toEqual(['unvoted', 'downvoted'])
  })

  // The badge still doubles an app, also one with a negative score.
  test('keeps the badge boost for a downvoted app', () => {
    // Given
    const apps = [
      app('plain-downvoted', { honour: -2 }),
      app('certified-downvoted', { honour: -2, certificates: [CERTIFICATE] })
    ]

    // When
    const sorted = order(apps, 'relevant')

    // Then
    expect(sorted).toEqual(['certified-downvoted', 'plain-downvoted'])
  })

  // Recommendations only break a tie: two apps published at different times
  // already differ in their launch boost.
  test('breaks a tie in score with recommendations', () => {
    // Given
    const apps = [app('few', { attestationCount: 1 }), app('many', { attestationCount: 3 })]

    // When
    const sorted = order(apps, 'relevant')

    // Then
    expect(sorted).toEqual(['many', 'few'])
  })
})
