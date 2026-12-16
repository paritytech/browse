import { localStorage } from '../lib/local-storage'

/**
 * Labels Browse cast an Honour vote on that may still hold it. The host only
 * knows the votes of this product, so a card follows its status only for these.
 */
const KEY = 'browse:honour-votes'

export async function readHonourVotes(): Promise<string[]> {
  return (await localStorage.readJSON<string[]>(KEY)) ?? []
}

export async function writeHonourVotes(labels: readonly string[]): Promise<void> {
  await localStorage.writeJSON(KEY, labels)
}
