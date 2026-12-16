/**
 * What a card shows while the user's vote or clear makes its way to the chain.
 *
 * The host answers a press as soon as it registers the vote, then reports its
 * status: pending, in a block, done (finalized) or failed. Finality takes much
 * longer than a block, so the card shows the vote as counted once it is in a
 * block, and settles quietly when it is final.
 *
 * Everything here is pure. Each label's state lives in the session, not in a
 * card, so a card that unmounts and comes back picks up where it was, and a
 * status the host reports again changes nothing. The score a card shows during
 * a press is always derived from the score before it, never added to what is
 * on screen.
 */

import type { HonourAction, HostHonourStatusSubscribeItem } from '@parity/truapi'

import { directionOfAction, type KnownDirection } from './honour-vote'

/** The Honour of one app: net score, absent at the default of -1. */
export interface HonourShown {
  net?: number
}

/** Where a press is: submitted by the host, pending, in a block, done or failed. */
export type HonourStage = 'submitted' | 'pending' | 'inblock' | 'done' | 'failed'

/** A vote or clear the host submitted, and what Browse knows of it. */
export interface HonourPress {
  /**
   * Which press this is, so work started for one press does not land on the
   * next: when Browse first knew of it, in milliseconds since the Unix epoch.
   */
  id: number
  action: HonourAction
  /** The direction the user's vote had before the press. */
  previous: KnownDirection
  /** The finalized score before the press. */
  baseline: HonourShown | undefined
  stage: HonourStage
  /** When each stage first showed, in milliseconds since the Unix epoch. */
  stagedAt: Partial<Record<HonourStage, number>>
  /** Pressed on this page, rather than found on load. Only these toast. */
  local: boolean
  /** The press's toast has shown. A reorg must not show it again. */
  announced: boolean
  /** The score read at the block that included the press. */
  inBlock?: HonourShown
  /** The number of the block that included the press. */
  block?: number
  /** The finalized score is written to the catalog, so the card shows that. */
  settled: boolean
}

/** One label's Honour state in this session. */
export interface HonourSession {
  /** The direction of the user's vote as far as this session knows. */
  direction: KnownDirection
  press?: HonourPress
}

/** What the card does after a status. */
export interface HonourEffects {
  /** Tell the user their vote is in a block. */
  announce?: boolean
  /** Tell the user their press failed, with its reason. */
  failed?: Extract<HostHonourStatusSubscribeItem, { tag: 'Failed' }>['value']
  /** Read the score at the block that included the press. */
  readAt?: { hash: `0x${string}`; number: number }
  /** Read the finalized score and write it to the catalog. */
  readFinalized?: boolean
  /** The status is from before the press: follow it again. */
  stale?: boolean
}

const sameAction = (a: HonourAction, b: HonourAction) =>
  a.tag === 'Clear' ? b.tag === 'Clear' : b.tag === 'Vote' && a.value === b.value

/**
 * How long after its submission a press takes an end with its own action for
 * the end of an earlier press with the same one.
 *
 * A host that registers the press before it answers reports the press itself
 * from its first status, and one that answers first can report the end of the
 * press before it for a moment. Neither tells the two apart. A press is not
 * final this soon, but it can fail this soon, and that failure then shows once
 * the window has passed. A host that reports the earlier end for longer still
 * has it taken for the end of this press. The score then comes from the chain,
 * since no block of this press is known, but the arrows show its direction.
 */
export const STALE_END_MS = 5_000

/** The session state of a press the host just submitted. */
export function pressSubmitted(
  session: HonourSession,
  action: HonourAction,
  baseline: HonourShown | undefined,
  now: number
): HonourSession {
  return {
    direction: session.direction,
    press: {
      id: now,
      action,
      previous: session.direction,
      baseline,
      stage: 'submitted',
      stagedAt: { submitted: now },
      local: true,
      announced: false,
      settled: false
    }
  }
}

function staged(press: HonourPress, stage: HonourStage, now: number): HonourPress {
  if (press.stage === stage) return press
  return { ...press, stage, stagedAt: { [stage]: now, ...press.stagedAt } }
}

/**
 * Apply one status from the host to a label's session state.
 *
 * `current` is the label's finalized Honour, which stands in for the score
 * before a press this page did not make.
 */
export function applyHonourStatus(
  session: HonourSession,
  status: HostHonourStatusSubscribeItem,
  current: HonourShown | undefined,
  now: number
): { session: HonourSession; effects: HonourEffects } {
  const press = session.press
  const unchanged = { session, effects: {} }

  // A press still waiting for its first status can be answered with the one
  // before it: nothing yet, or the end of the previous press, whose action
  // can be the same as the action of this one.
  if (press?.stage === 'submitted') {
    const matches = status.tag !== 'None' && sameAction(status.value.action, press.action)
    const ended = status.tag === 'Done' || status.tag === 'Failed'
    const early = now - (press.stagedAt.submitted ?? now) < STALE_END_MS
    if (!matches || (ended && early)) return { session, effects: { stale: true } }
  }

  switch (status.tag) {
    case 'None':
      return unchanged
    case 'Pending':
    case 'InBlock': {
      const { action } = status.value
      // A press that ended stays ended: another with the same action is a new one.
      const base: HonourPress =
        press && pressInFlight(session) && sameAction(press.action, action)
          ? press
          : {
              // A press from before a reload: its score before is not known,
              // so the finalized one stands in, and it does not toast.
              id: now,
              action,
              previous: session.direction,
              baseline: current,
              stage: 'pending',
              stagedAt: {},
              local: false,
              announced: true,
              settled: false
            }
      if (status.tag === 'Pending') {
        // A reorg moves a press out of its block, and the score read there with it.
        const pending = { ...staged(base, 'pending', now) }
        delete pending.inBlock
        delete pending.block
        return { session: { ...session, press: pending }, effects: {} }
      }
      const { blockHash, blockNumber } = status.value
      const next = {
        ...staged(base, 'inblock', now),
        announced: true,
        block: Number(blockNumber)
      }
      return {
        session: { ...session, press: next },
        effects: {
          announce: !base.announced && base.local,
          readAt: { hash: blockHash as `0x${string}`, number: Number(blockNumber) }
        }
      }
    }
    case 'Done': {
      const direction = directionOfAction(status.value.action)
      if (!press || !sameAction(press.action, status.value.action)) {
        // A vote this product cast before: it fills the arrow, nothing more.
        return { session: { direction }, effects: {} }
      }
      // A card that comes back hears the end again.
      if (press.stage === 'done') return unchanged
      return {
        session: { direction, press: staged(press, 'done', now) },
        effects: { announce: !press.announced && press.local, readFinalized: true }
      }
    }
    case 'Failed': {
      if (!press || !sameAction(press.action, status.value.action)) return unchanged
      if (press.stage === 'failed') return unchanged
      return {
        session: { direction: press.previous, press: staged(press, 'failed', now) },
        effects: press.local ? { failed: status.value } : {}
      }
    }
  }
}

/**
 * The direction the card's arrows show.
 *
 * A vote shows its direction from the moment the host submits it, faintly
 * until a block holds it. A clear keeps showing the vote it removes, faintly,
 * until a block holds the clear, so both have a visible pending state.
 *
 * Once a press ends, the session's direction decides: a press's end sets it,
 * and so does every refusal after it. The host's status only knows what this
 * product did with the user's key, on this host or on one paired with it, so a
 * vote changed elsewhere shows only once a refusal reveals it, and the refusal
 * must win over the press.
 */
export function shownDirection(session: HonourSession): KnownDirection {
  const press = session.press
  if (!press || !pressInFlight(session)) return session.direction
  const waiting = press.stage === 'submitted' || press.stage === 'pending'
  if (press.action.tag === 'Clear' && waiting) return press.previous
  return directionOfAction(press.action)
}

/**
 * The direction the user's vote had before `action`, from the score just
 * before and just after the block that holds it.
 *
 * The host never says whether a vote replaced another, so that the user's
 * earlier vote stays theirs. The chain shows it: a vote that takes one from
 * the other side changed a vote, and a clear takes one from the side it
 * removes. A vote that moves the score by two changed one. Anything else keeps
 * `fallback`.
 */
export function previousFromChain(
  action: HonourAction,
  before: HonourShown | undefined,
  after: HonourShown,
  fallback: KnownDirection
): KnownDirection {
  const direction = directionOfAction(action)
  const moved = tallyOf(after) - tallyOf(before)
  if (direction === 0) return moved === -1 ? 1 : moved === 1 ? -1 : fallback
  if (moved === 2 * direction) return direction === 1 ? -1 : 1
  if (moved === direction) return 0
  return fallback
}

/** Whether a press is still on its way, so the arrows wait. */
export function pressInFlight(session: HonourSession): boolean {
  const stage = session.press?.stage
  return stage === 'submitted' || stage === 'pending' || stage === 'inblock'
}

/**
 * The score the card holds in place of the catalog's, or
 * `undefined` to keep the catalog's.
 *
 * Once a press is in a block, the card shows the score read at that block, or
 * until that read lands, the score before the press with the press applied.
 * That stays until the finalized score reaches the catalog.
 */
export function shownHonour(session: HonourSession): HonourShown | undefined {
  const press = session.press
  if (!press || press.settled) return undefined
  if (press.stage !== 'inblock' && press.stage !== 'done') return undefined
  return pressHonour(press)
}

/**
 * The score a press leaves: read at its block, or until that read
 * lands, the score before the press with the press applied.
 */
export function pressHonour(press: HonourPress): HonourShown {
  return press.inBlock ?? withAction(press.baseline, press.previous, press.action)
}

/** The score raw from the chain: `Tally`, which reads -1 for a subject without votes. */
const tallyOf = (honour: HonourShown | undefined) => honour?.net ?? -1

/**
 * The score after `action`, from those before it and the vote it replaces.
 *
 * A vote takes back the vote it replaces and adds its own. A clear only takes
 * back. A previous direction Browse does not know counts as none.
 */
export function withAction(
  before: HonourShown | undefined,
  previous: KnownDirection,
  action: HonourAction
): HonourShown {
  let tally = tallyOf(before)
  if (previous === 1) {
    tally -= 1
  } else if (previous === -1) {
    tally += 1
  }
  const direction = directionOfAction(action)
  if (direction === 1) {
    tally += 1
  } else if (direction === -1) {
    tally -= 1
  }
  return tally === -1 ? {} : { net: tally }
}
