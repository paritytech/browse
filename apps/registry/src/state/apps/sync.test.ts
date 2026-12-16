import { describe, expect, test } from 'bun:test'

import type { LabelEntry } from '../../db/labels'

const { materialize } = await import('./sync')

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
