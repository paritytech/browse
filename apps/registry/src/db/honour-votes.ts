import { localStorage } from '../lib/local-storage'

/**
 * Labels Browse cast an Honour vote on that may still carry it. The host only
 * knows the votes of this product, so a card follows the host's status from its
 * first render only for these, and each follow on a paired host is a request to
 * the phone.
 */
const KEY = 'browse:honour-votes'

/**
 * The labels Browse voted on. Fails when the store stays unreadable, so a vote
 * never overwrites a list it could not read.
 */
export async function readHonourVotes(): Promise<string[]> {
  return (await localStorage.readJSONWithRetry<string[]>(KEY)) ?? []
}

export async function writeHonourVotes(labels: readonly string[]): Promise<void> {
  await localStorage.writeJSON(KEY, labels)
}
