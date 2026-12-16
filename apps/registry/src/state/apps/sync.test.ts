import { describe, expect, test } from 'bun:test'

import type { LabelEntry } from '../../db/labels'

const { materialize } = await import('./sync')

const FIXTURES: ReadonlySet<string> = new Set(['fixture-app'])

const entry = (label: string, contentHash: string | null): LabelEntry => ({
  label,
  name: null,
  description: '',
  iconCid: null,
  contentHash,
  attestationCount: null,
  hasUserAttested: false,
  published: true
})

const labels = (...entries: LabelEntry[]) =>
  new Map(entries.map((labelEntry) => [labelEntry.label, labelEntry]))

describe('fixture labels work', () => {
  test('shows a fixture label without content on a network with no app', () => {
    // When
    const apps = materialize(labels(entry('fixture-app', null)), FIXTURES)

    // Then
    expect(apps.map((app) => app.label)).toEqual(['fixture-app'])
  })

  // A build with the variable set must not list unpublished labels next to real apps.
  test('hides a fixture label once the network has a published app', () => {
    // When
    const apps = materialize(labels(entry('fixture-app', null), entry('chess', '0xabc')), FIXTURES)

    // Then
    expect(apps.map((app) => app.label)).toEqual(['chess'])
  })
})
