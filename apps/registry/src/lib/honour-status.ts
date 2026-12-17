/**
 * What a card shows while the user's vote or clear makes its way to the chain.
 *
 * The host answers a press as soon as it registers the vote, then reports its
 * status: pending, in a block, done (finalized) or failed. The card counts the
 * vote from the answer of the host, so the score moves when the sheet closes,
 * and shows the chain score once Browse reads a block that includes the press.
 * A press that fails takes its vote back out.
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
  action: HonourAction
  /** The direction the user's vote had before the press. */
  previous: KnownDirection
  /**
   * The score the card showed before the press. Absent for a press Browse first
   * saw in a block, because the cached score can already include it.
   */
  baseline?: HonourShown
  stage: HonourStage
  /** When each stage first showed, in milliseconds since the Unix epoch. */
  stagedAt: Partial<Record<HonourStage, number>>
  /** Pressed on this page, rather than found on load. Only these toast. */
  local: boolean
  /** The press's toast has shown. A reorg must not show it again. */
  announced: boolean
  /** The number of the block that includes the press, until a reorg moves it out. */
  block?: number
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
  /** The press is final. */
  final?: boolean
  /** Browse has no vote left on the label, so a reload need not follow its status. */
  forget?: boolean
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

/**
 * The session state of a press the host just submitted.
 *
 * `baseline` is the score before the press, from {@link scoreBeforePress}. A
 * press the card still follows has ended for the host, which takes a new press
 * only after that, so the new press replaces its vote, as the baseline counts
 * it.
 */
export function pressSubmitted(
  session: HonourSession,
  action: HonourAction,
  baseline: HonourShown,
  now: number
): HonourSession {
  const previous =
    session.press && pressInFlight(session)
      ? directionOfAction(session.press.action)
      : session.direction
  return {
    direction: previous,
    press: {
      action,
      previous,
      baseline,
      stage: 'submitted',
      stagedAt: { submitted: now },
      local: true,
      announced: false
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
 * `current` is the label's cached score, which stands in for the score before a
 * pending press this page did not make. `readBlock` is the block of the newest
 * read of the label, `undefined` before any.
 */
export function applyHonourStatus(
  session: HonourSession,
  status: HostHonourStatusSubscribeItem,
  current: HonourShown,
  now: number,
  readBlock?: number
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
      return { session, effects: { forget: true } }
    case 'Pending':
    case 'InBlock': {
      const { action } = status.value
      // A press that ended stays ended: another with the same action is a new one.
      const base: HonourPress =
        press && pressInFlight(session) && sameAction(press.action, action)
          ? press
          : {
              // A press from before a reload, which does not toast. Only while
              // it is pending does the cached score come from before it.
              action,
              previous: session.direction,
              ...(status.tag === 'Pending' ? { baseline: current } : {}),
              stage: 'pending',
              stagedAt: {},
              local: false,
              announced: true
            }
      if (status.tag === 'Pending') {
        // A reorg moves a press out of its block.
        const pending = { ...staged(base, 'pending', now) }
        delete pending.block
        return { session: { ...session, press: pending }, effects: {} }
      }
      const next = {
        ...staged(base, 'inblock', now),
        announced: true,
        block: Number(status.value.blockNumber)
      }
      return {
        session: { ...session, press: next },
        effects: { announce: !base.announced && base.local }
      }
    }
    case 'Done': {
      const direction = directionOfAction(status.value.action)
      const forget = status.value.action.tag === 'Clear'
      if (!press || !sameAction(press.action, status.value.action)) {
        // A vote this product cast before: it fills the arrow, nothing more.
        return { session: { direction }, effects: forget ? { forget } : {} }
      }
      // A card that comes back hears the end again.
      if (press.stage === 'done') return unchanged
      // With no status that showed its block, a press of this page counts until
      // the next read. On a connection that lags, that read can still be from
      // before its block.
      const block = press.block ?? (press.local ? (readBlock ?? -1) + 1 : undefined)
      return {
        session: {
          direction,
          press: { ...staged(press, 'done', now), ...(block === undefined ? {} : { block }) }
        },
        effects: {
          announce: !press.announced && press.local,
          final: true,
          ...(forget ? { forget } : {})
        }
      }
    }
    case 'Failed': {
      if (!press || !sameAction(press.action, status.value.action)) {
        return session.direction === 0 ? { session, effects: { forget: true } } : unchanged
      }
      if (press.stage === 'failed') return unchanged
      return {
        session: { direction: press.previous, press: staged(press, 'failed', now) },
        effects: {
          ...(press.local ? { failed: status.value } : {}),
          ...(press.previous === 0 ? { forget: true } : {})
        }
      }
    }
  }
}

/**
 * The direction the card's arrows show.
 *
 * A vote shows its direction from the moment the host submits it, faintly
 * until a block holds it. A clear keeps showing the vote it removes, faintly,
 * until a block holds the clear, so both have a visible pending state. The
 * score already leaves that vote out from the answer of the host.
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

/** Whether a press is still on its way, so the card follows it. */
export function pressInFlight(session: HonourSession): boolean {
  const stage = session.press?.stage
  return stage === 'submitted' || stage === 'pending' || stage === 'inblock'
}

/**
 * The score the card shows in place of the catalog's, or `undefined` for the
 * catalog's.
 *
 * From the answer of the host on, the card shows the score before the press
 * with the press applied. It does so until the newest read of the label, from
 * `readBlock`, is from the block that includes the press or later. Browse reads
 * through its own connection, which can learn of a block later than the host
 * does. A press that fails shows the catalog score again.
 *
 * A press found on load shows the catalog score until a status shows its
 * block: its baseline is the cached score, which can already include it.
 */
export function shownHonour(
  session: HonourSession,
  readBlock: number | undefined
): HonourShown | undefined {
  const press = session.press
  if (!press?.baseline || press.stage === 'failed') return undefined
  if (press.block === undefined) {
    if (!press.local || press.stage === 'done') return undefined
  } else if (readBlock !== undefined && readBlock >= press.block) {
    return undefined
  }
  return withAction(press.baseline, press.previous, press.action)
}

/**
 * The score before a new press: the one the card shows, with a press still on
 * its way counted.
 *
 * A press the card still follows has ended for the host, which takes a new
 * press only after that. {@link pressSubmitted} takes its vote as the one the
 * new press replaces, so the score before counts it too, also where the card
 * shows a catalog score that does not include it yet. A press found on load
 * whose block no status showed counts as the catalog has it, which can already
 * include it. So does one whose label Browse has not read since the load, as
 * the cached score can include it too.
 */
export function scoreBeforePress(
  session: HonourSession,
  catalog: HonourShown,
  readBlock: number | undefined
): HonourShown {
  const shown = shownHonour(session, readBlock)
  if (shown) return shown
  const press = session.press
  if (!press || !pressInFlight(session) || press.block === undefined) return catalog
  const unknown = readBlock === undefined || readBlock >= press.block
  return unknown ? catalog : withAction(catalog, press.previous, press.action)
}

/**
 * How long a press waits for a status of its own before the card lets it go.
 *
 * The host registers a press before it answers, so its first status reports it
 * at once. A host can take up to three minutes to answer a status read, and a
 * status from before the press makes the card read again, so a press none of
 * them showed by five minutes is one the card cannot follow.
 */
export const PRESS_GIVE_UP_MS = 5 * 60_000

/**
 * The session once the card stops following a press no status of the host has
 * shown within {@link PRESS_GIVE_UP_MS}, or `session` itself.
 *
 * The arrows and the score go back to what Browse knew before the press: the
 * score comes from the chain again, where a press that counted shows. The card
 * still follows the label, so a status of the press that arrives later picks
 * it up from there.
 */
export function givenUp(session: HonourSession, now: number): HonourSession {
  const press = session.press
  if (press?.stage !== 'submitted') return session
  if (now - (press.stagedAt.submitted ?? now) < PRESS_GIVE_UP_MS) return session
  return { direction: press.previous }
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
