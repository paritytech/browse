/**
 * Background read of the Honour of published apps.
 *
 * One batched People chain read per sync, never one per card, and one per
 * People best block for the cards on screen. Honour only decorates cards, so
 * no caller may block on it for long: the wait is capped, and a read that
 * lands late still counts for the labels it covers.
 */

import {
  type HonourSnapshot,
  readHonour as readHonourOnChain,
  subscribePeopleBestBlocks
} from '../../lib/client'
import { hiddenLog } from '../../lib/debug'
import { honourSubject } from '../../lib/honour-subject'

/**
 * Ceiling on how long a sync waits for Honour.
 *
 * The People chain connection goes through the host and can sit pending on a
 * host that never answers, so this is a backstop, not a latency budget. A
 * healthy read of the whole catalog returns in well under a second.
 */
const HONOUR_RESOLVE_TIMEOUT_MS = 3_000

/** The Honour of one app. */
export interface HonourOfApp {
  /** Net score, absent when it reads as the pallet's default. */
  net?: number
}

/**
 * The Honour of the labels of one read, by label. Every label read has an
 * entry, `undefined` for a product nobody voted on.
 */
export type HonourByLabel = ReadonlyMap<string, HonourOfApp | undefined>

/** The newest Honour read of each label, and the People block it is from. */
const newest = new Map<string, { honour: HonourOfApp | undefined; block: number }>()

/** The People block of the newest Honour read of `label`, `undefined` before any. */
export function honourBlockOf(label: string): number | undefined {
  return newest.get(label)?.block
}

/** The newest Honour read of every label read so far. */
export function newestHonour(): HonourByLabel {
  return new Map([...newest].map(([label, { honour }]) => [label, honour]))
}

/**
 * Record a read of `labels` at `block`, lined up with `tallies`, and return
 * the Honour each label shows from now on.
 *
 * Reads overlap: a sync reads the finalized block while the watch reads best
 * blocks, so a read can land after one from a later block. A label keeps the
 * score of the later block.
 */
export function recordHonourRead(
  labels: readonly string[],
  tallies: readonly (number | undefined)[],
  block: number
): HonourByLabel {
  const scores = new Map<string, HonourOfApp | undefined>()
  labels.forEach((label, i) => {
    const known = newest.get(label)
    if (known && known.block > block) {
      scores.set(label, known.honour)
      return
    }
    const honour = honourOf(tallies[i])
    newest.set(label, { honour, block })
    scores.set(label, honour)
  })
  return scores
}

/**
 * The Honour of `labels`, or `null` when it is not known.
 *
 * `null` means the read failed or timed out with no earlier read of every
 * label to fall back on, and the caller should keep whatever it has cached.
 */
export function resolveHonour(labels: readonly string[]): Promise<HonourByLabel | null> {
  // A label published since the last read would otherwise read as unvoted.
  const fallback = (): HonourByLabel | null => {
    const scores = new Map<string, HonourOfApp | undefined>()
    for (const label of labels) {
      const known = newest.get(label)
      if (!known) return null
      scores.set(label, known.honour)
    }
    return scores
  }
  return Promise.race([
    readHonour(labels).catch((err) => {
      hiddenLog(`Honour read failed: ${err}`, 'warn')
      return fallback()
    }),
    new Promise<HonourByLabel | null>((resolve) =>
      setTimeout(() => resolve(fallback()), HONOUR_RESOLVE_TIMEOUT_MS)
    )
  ])
}

/** The score a subject nobody voted on reads as, which the pallet does not store. */
export const HONOUR_DEFAULT_SCORE = -1

/**
 * One label's Honour from a read, or `undefined` when it holds nothing to show.
 *
 * A missing `Tally` reads as the pallet's default of -1, which shows nothing.
 */
export function honourOf(tally: number | undefined): HonourOfApp | undefined {
  return tally === undefined || tally === HONOUR_DEFAULT_SCORE ? undefined : { net: tally }
}

async function readHonour(labels: readonly string[], at?: HonourSnapshot): Promise<HonourByLabel> {
  const started = performance.now()
  const { at: readAt, tallies } = await readHonourOnChain(labels.map(honourSubject), at)
  if (!readAt) return new Map()
  const scores = recordHonourRead(labels, tallies, readAt.number)
  const voted = [...scores.values()].filter((honour) => honour !== undefined).length
  const ms = Math.round(performance.now() - started)
  // The batch cost through the host is an open question of the design, so it
  // is logged where the other connection timings are.
  console.warn(
    'debug network connection',
    JSON.stringify({
      event: 'resolveHonour:read',
      block: readAt.number,
      subjects: labels.length,
      voted,
      ms
    })
  )
  hiddenLog(`Honour: read ${labels.length} subject(s) in ${ms}ms, ${voted} with a score`)
  return scores
}

/**
 * Re-read the Honour of `getLabels()` whenever the People chain has a new best
 * block, reading at that block, and hand each fresh read to `onScores`.
 *
 * Votes cast elsewhere, such as in another host, land in a new block. Watching
 * best blocks turns that into an update without waiting for finality or
 * polling on a timer. Reads are coalesced: a block that lands while a read is
 * in flight schedules one more after it at the newest block, so no block's
 * write is missed.
 *
 * Returns the function that stops watching.
 */
export async function watchHonour(
  getLabels: () => readonly string[],
  onScores: (scores: HonourByLabel) => void
): Promise<() => void> {
  let stopped = false
  let reading = false
  let reread = false
  let pending: HonourSnapshot | undefined
  const refresh = async () => {
    if (stopped) return
    if (reading) {
      reread = true
      return
    }
    reading = true
    const block = pending
    pending = undefined
    try {
      const labels = getLabels()
      if (labels.length > 0) {
        const scores = await readHonour(labels, block)
        if (!stopped) onScores(scores)
      }
    } catch (err) {
      hiddenLog(`Honour watch read failed: ${err}`, 'warn')
    } finally {
      reading = false
      if (reread && !stopped) {
        reread = false
        void refresh()
      }
    }
  }
  const stop = await subscribePeopleBestBlocks((best) => {
    pending = best
    void refresh()
  })
  return () => {
    stopped = true
    stop()
  }
}
