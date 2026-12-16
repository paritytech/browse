/**
 * Background read of the Honour of every published app.
 *
 * One batched People chain read per sync, never one per card. Honour only
 * decorates cards, so no caller may block on it for long: the wait is capped,
 * and a read that lands late is kept for the next sync.
 */

import {
  type HonourSnapshot,
  peopleBlockParent,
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

/** The Honour of the labels last read, by label. Only the labels somebody voted on have an entry. */
export type HonourByLabel = ReadonlyMap<string, HonourOfApp>

/** The last batch read, and the People block it was read at. */
let lastRead: {
  labels: ReadonlySet<string>
  scores: HonourByLabel
  block: number | undefined
} | null = null

/**
 * The Honour a vote settled on this page left a label with, and how to tell a
 * read that already holds it.
 *
 * `block` is the People block from which the chain holds the vote, when Browse
 * knows it. Otherwise `seq` orders the settle among the reads, and a read that
 * started after it counts as holding it.
 */
export interface SettledHonour {
  honour: HonourOfApp | undefined
  block?: number
  seq: number
}

/** Where a batch read stands: the settle count when it started, and its block. */
export interface ReadPoint {
  mark: number
  block: number | undefined
}

/**
 * Whether a read holds a settled vote, so its own score replaces the settled one.
 *
 * The connection of Browse can lag the one of the host, so a read that started
 * later can still be from a block before the vote. With the block of the vote
 * known, only a read at or after it holds the vote.
 */
export function readHoldsSettled(entry: SettledHonour, read: ReadPoint): boolean {
  if (entry.block === undefined) return entry.seq <= read.mark
  return read.block !== undefined && read.block >= entry.block
}

const settled = new Map<string, SettledHonour>()
let settles = 0

/**
 * Record the Honour a vote left `label` with, `undefined` for none, held by
 * the chain from `block` on when that is known, and return the Honour the
 * label shows from now on.
 *
 * Reads that do not hold it yet, and the last batch a sync falls back on,
 * give way to it. A vote settled from a later block, or a batch read from
 * this block or later, already holds it, and that Honour stays.
 */
export function settleHonourOf(
  label: string,
  honour: HonourOfApp | undefined,
  block?: number
): HonourOfApp | undefined {
  const newer = settled.get(label)
  if (block !== undefined && newer?.block !== undefined && newer.block > block) {
    return newer.honour
  }
  const known = lastRead
  if (
    block !== undefined &&
    known?.block !== undefined &&
    known.block >= block &&
    known.labels.has(label)
  ) {
    return known.scores.get(label)
  }
  settles += 1
  settled.set(label, { honour, seq: settles, ...(block === undefined ? {} : { block }) })
  if (known?.labels.has(label)) {
    const scores = new Map(known.scores)
    if (honour === undefined) scores.delete(label)
    else scores.set(label, honour)
    lastRead = { ...known, scores }
  }
  return honour
}

/** The Honour of each label a settled vote left newer than its last read. */
export function settledHonour(): ReadonlyMap<string, HonourOfApp | undefined> {
  return new Map([...settled].map(([label, { honour }]) => [label, honour]))
}

/**
 * Give each label of a read the Honour a vote settled that the read does not
 * hold yet, and drop the settled Honour the read replaces.
 */
function withSettled(labels: readonly string[], scores: Map<string, HonourOfApp>, read: ReadPoint) {
  for (const label of labels) {
    const entry = settled.get(label)
    if (!entry) continue
    if (readHoldsSettled(entry, read)) settled.delete(label)
    else if (entry.honour === undefined) scores.delete(label)
    else scores.set(label, entry.honour)
  }
}

/**
 * The Honour of `labels`, or `null` when it is not known.
 *
 * A label missing from the map was read and has no votes. `null` means the read
 * failed or timed out with nothing earlier to fall back on, and the caller
 * should keep whatever it has cached.
 */
export function resolveHonour(labels: readonly string[]): Promise<HonourByLabel | null> {
  const fallback = () => {
    // An earlier read only answers for the labels it covered. A label published
    // since then would otherwise read as unvoted.
    const known = lastRead
    return known && labels.every((label) => known.labels.has(label)) ? known.scores : null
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
  const mark = settles
  const { at: readAt, tallies } = await readHonourOnChain(labels.map(honourSubject), at)
  const block = readAt?.number
  // A read that started before another and lands after it is the older one,
  // and the newer batch stands.
  const known = lastRead
  if (
    known?.block !== undefined &&
    block !== undefined &&
    known.block > block &&
    labels.every((label) => known.labels.has(label))
  ) {
    return known.scores
  }
  const scores = new Map<string, HonourOfApp>()
  labels.forEach((label, i) => {
    const honour = honourOf(tallies[i])
    if (honour) scores.set(label, honour)
  })
  withSettled(labels, scores, { mark, block })
  lastRead = { labels: new Set(labels), scores, block }
  const voted = [...scores.values()].filter((honour) => honour.net !== undefined).length
  const ms = Math.round(performance.now() - started)
  // The batch cost through the host is an open question of the design, so it
  // is logged where the other connection timings are.
  console.warn(
    'debug network connection',
    JSON.stringify({
      event: 'resolveHonour:read',
      block: readAt?.number,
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
 * write is missed. The read goes through {@link readHonour}, so a vote settled
 * on this page keeps its score until a read holds it.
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

/** How long {@link honourAroundBlock} waits for its reads. */
const AT_BLOCK_TIMEOUT_MS = 4_000

/** A product's Honour just before and just after one block. */
export interface HonourAround {
  /** At the block. An app without votes reads as `{}`. */
  after: HonourOfApp
  /** At the block's parent, absent when that read failed. */
  before?: HonourOfApp
}

/**
 * A product's Honour at a block that is not finalized and at its parent, from
 * its bare label, or `undefined` when the read at the block fails or takes too
 * long.
 *
 * The two reads show what the block did to the score, so the user's press can
 * be told apart from what happened before it. Browse's own connection can
 * learn of a new block after the host does, so a read there may fail; the
 * caller then keeps what it computed. The results stay out of the catalog and
 * the last batch: only finalized scores go there.
 */
export async function honourAroundBlock(
  label: string,
  at: HonourSnapshot
): Promise<HonourAround | undefined> {
  const subjects = [honourSubject(label)]
  const readAt = async (block: HonourSnapshot): Promise<HonourOfApp> => {
    const { tallies } = await readHonourOnChain(subjects, block)
    return honourOf(tallies[0]) ?? {}
  }
  const parent = peopleBlockParent(at.hash)
    .then(readAt)
    .catch((err) => {
      hiddenLog(`Honour read of ${label} before #${at.number} failed: ${err}`, 'warn')
      return undefined
    })
  const read = Promise.all([readAt(at), parent]).then(
    ([after, before]) => ({ after, ...(before ? { before } : {}) }),
    (err) => {
      hiddenLog(`Honour read of ${label} at #${at.number} failed: ${err}`, 'warn')
      return undefined
    }
  )
  const late = new Promise<undefined>((resolve) => setTimeout(resolve, AT_BLOCK_TIMEOUT_MS))
  return Promise.race([read, late])
}

/** How often, and how many times, {@link honourAfterVote} reads before it gives up. */
const AFTER_VOTE_INTERVAL_MS = 2_000
const AFTER_VOTE_READS = 6
/** How long one of those reads may take, so a dead connection cannot hold the vote. */
const AFTER_VOTE_READ_TIMEOUT_MS = 4_000

/** `promise`, or a rejection once `ms` have passed without it settling. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

/** One finalized read of the Honour of a product, and the People block it is from. */
export interface HonourRead {
  honour: HonourOfApp | undefined
  block: number | undefined
}

/**
 * Whether a read after a vote answers for it.
 *
 * With the block of the vote known, a read from a later block shows what the
 * vote left, whether the score moved or not, and an earlier one cannot hold
 * the vote even where other votes moved the score. Without it, a score that
 * moved from `before` is the only sign.
 */
export function readAnswersVote(
  read: HonourRead,
  before: number | undefined,
  voteBlock: number | undefined
): boolean {
  if (voteBlock !== undefined && read.block !== undefined) {
    // A number names a block on each fork, and a reorg can move the vote to a
    // later one, so a read at that number also needs a score that moved.
    const moved = read.honour?.net !== before
    return read.block > voteBlock || (read.block === voteBlock && moved)
  }
  return read.honour?.net !== before
}

/**
 * What the reads after a vote settle on when none answered for it.
 *
 * With the block of the vote known, every read was from before it or failed,
 * so none says anything about the vote: `null`, and the score the caller
 * computed stands in. Without it, a read that lags cannot be told from the
 * answer of the chain, and the last one stands, since the press may never
 * have landed.
 */
export function readAfterUnanswered(
  last: HonourRead | undefined,
  voteBlock: number | undefined
): HonourRead | null {
  return voteBlock === undefined && last ? last : null
}

/**
 * A product's Honour once the user's vote or clear shows, from its bare label,
 * or `null` when no read did.
 *
 * The host reports a vote done once it is finalized, but Browse reads
 * finalized state through its own connection, which can be blocks behind.
 * With `voteBlock`, the block that holds the vote, this reads until a read is
 * from that block or later. Without it, since every vote, change of direction
 * and clear moves the net score, it reads until the score differs from
 * `before`.
 */
export async function honourAfterVote(
  label: string,
  before: number | undefined,
  voteBlock: number | undefined
): Promise<HonourRead | null> {
  let last: HonourRead | undefined
  for (let read = 0; read < AFTER_VOTE_READS; read++) {
    if (read > 0) await new Promise((resolve) => setTimeout(resolve, AFTER_VOTE_INTERVAL_MS))
    try {
      const { at, tallies } = await within(
        readHonourOnChain([honourSubject(label)]),
        AFTER_VOTE_READ_TIMEOUT_MS
      )
      last = {
        honour: honourOf(tallies[0]),
        block: at?.number
      }
      if (readAnswersVote(last, before, voteBlock)) return last
    } catch (err) {
      hiddenLog(`Honour read after vote failed: ${err}`, 'warn')
    }
  }
  hiddenLog(`Honour of ${label}: no read after the vote answered for it`, 'warn')
  return readAfterUnanswered(last, voteBlock)
}
