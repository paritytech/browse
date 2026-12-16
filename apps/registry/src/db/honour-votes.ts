import { localStorage } from '../lib/local-storage'

/**
 * Labels Browse cast an Honour vote on that may still carry it. The host only
 * knows the votes of this product, so a card follows the host's status from its
 * first render only for these, and each follow on a paired host is a request to
 * the phone.
 */
const KEY = 'browse:honour-votes'

const READ_ATTEMPTS = 5

/**
 * The labels Browse voted on, retrying a store that does not answer. A failed
 * read must not read as an empty list, or the next vote would overwrite it.
 */
export async function readHonourVotes(): Promise<string[]> {
  for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt++) {
    try {
      return (await localStorage.readJSONOrThrow<string[]>(KEY)) ?? []
    } catch (err) {
      if (attempt === READ_ATTEMPTS) throw err
      await new Promise((resolve) => setTimeout(resolve, 200 * attempt))
    }
  }
  return []
}

export async function writeHonourVotes(labels: readonly string[]): Promise<void> {
  await localStorage.writeJSON(KEY, labels)
}
