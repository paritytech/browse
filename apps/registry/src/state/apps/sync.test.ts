import { describe, expect, test } from 'bun:test'

import type { LabelEntry } from '../../db/labels'
import type { AppEntry } from './types'

const { materialize, withNewestHonour } = await import('./sync')
const { recordHonourRead } = await import('./honour')

const FIXTURES: ReadonlySet<string> = new Set(['fixture-app'])

/** A cached label; sync marks one the Publisher does not list as not published. */
const entry = (label: string, contentHash: string | null, published: boolean): LabelEntry => ({
  label,
  name: null,
  description: '',
  iconCid: null,
  contentHash,
  attestationCount: null,
  hasUserAttested: false,
  published
})

const labels = (...entries: LabelEntry[]) =>
  new Map(entries.map((labelEntry) => [labelEntry.label, labelEntry]))

const app = (label: string, honour?: number): AppEntry => ({
  label,
  name: null,
  description: '',
  iconCid: null,
  contentHash: '0xabc',
  isLive: true,
  attestationCount: null,
  ...(honour === undefined ? {} : { honour }),
  hasUserAttested: false,
  certificates: [],
  publishedAt: null
})

describe('fixture labels work', () => {
  test('shows a fixture label on a network with no app, with content or without', () => {
    // When
    const bare = materialize(labels(entry('fixture-app', null, false)), FIXTURES)
    const live = materialize(labels(entry('fixture-app', '0xdef', false)), FIXTURES)

    // Then
    expect(bare.map((shown) => shown.label)).toEqual(['fixture-app'])
    expect(live.map((shown) => shown.label)).toEqual(['fixture-app'])
  })

  // A build with the variable set must not list unpublished labels next to real apps.
  test('hides a fixture label once the network lists an app, also one with content', () => {
    // When
    const apps = materialize(
      labels(entry('fixture-app', '0xdef', false), entry('chess', '0xabc', true)),
      FIXTURES
    )

    // Then
    expect(apps.map((shown) => shown.label)).toEqual(['chess'])
  })
})

describe('a sync after newer Honour reads works', () => {
  // The watch reads best blocks while a sync writes the older score it started from.
  test('puts the newest Honour read on the apps of a sync, and leaves unread apps alone', () => {
    // Given
    recordHonourRead(['sync-read'], [5], 140)

    // When
    const apps = withNewestHonour([app('sync-read', 1), app('sync-unread', 2)])

    // Then
    expect(apps.map((shown) => shown.honour)).toEqual([5, 2])
  })
})
