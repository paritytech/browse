/**
 * Casting and removing an Honour vote through the host, and what to tell the user.
 *
 * The host shows the user a sheet and, once they confirm, submits the vote with
 * their personhood key. Its answer comes as soon as it has registered the vote
 * with the engine that submits it: what the chain makes of it follows through
 * {@link watchHonourStatus}. Browse never
 * sees a proof, an alias, or the user's other votes. The score itself is read
 * from the chain like any other.
 */

import { getTruApi, type TruApi } from '@parity/product-sdk/host'
import type {
  HonourAction,
  HonourDirection,
  HonourFailure,
  HostHonourClearError,
  HostHonourStatusSubscribeItem,
  HostHonourVoteError
} from '@parity/truapi'

import { hiddenLog } from './debug'
import { honourSubjectOf } from './honour-subject'

/**
 * Why the host did not submit a vote.
 *
 * The domain errors come from the host. A reason that names the user's vote or
 * points reaches Browse only once the user has acknowledged the host's notice
 * that states it; a user who declines that notice reads as `Declined`.
 * `InvalidSubject` is a subject the host does not vote on: a development
 * `localhost` id, or a name under a TLD its stack does not serve.
 * `Unsupported` is a host or a People chain that cannot take votes, `Denied` a
 * host that will not let this product ask, and `Failed` any other host or
 * transport failure, among them a product name the host cannot parse.
 */
export type HonourVoteRefusal = HostHonourVoteError['tag'] | 'Unsupported' | 'Denied' | 'Failed'

/** Why the host did not submit a clear. Read like {@link HonourVoteRefusal}. */
export type HonourClearRefusal = HostHonourClearError['tag'] | 'Unsupported' | 'Denied' | 'Failed'

/** How the host answered a vote or a clear. */
export type HonourCallResult<Refusal> =
  | { submitted: true }
  | {
      submitted: false
      refusal: Refusal
      /** When a frozen vote can move, in milliseconds since the Unix epoch. */
      availableAt?: number
    }

type VoteReply = Awaited<ReturnType<TruApi['honour']['vote']>>
type ClearReply = Awaited<ReturnType<TruApi['honour']['clear']>>

/** Reduce the host's answer to a vote or a clear to one result, logging what it drops. */
export function honourCallResult(
  reply: VoteReply | ClearReply,
  what: 'vote' | 'clear'
): HonourCallResult<HonourVoteRefusal | HonourClearRefusal> {
  if (reply.isOk()) return { submitted: true }
  const error = reply.error
  switch (error.tag) {
    case 'Domain': {
      const domain = error.value.value
      if (domain.tag === 'InvalidSubject') hiddenLog(`Honour ${what}: invalid subject`, 'error')
      // The chain's clock gives seconds; Browse compares against Date.now().
      const availableAt =
        domain.value && 'availableAt' in domain.value
          ? Number(domain.value.availableAt) * 1000
          : undefined
      return {
        submitted: false,
        refusal: domain.tag,
        ...(availableAt === undefined ? {} : { availableAt })
      }
    }
    case 'Unsupported':
    case 'Denied':
      return { submitted: false, refusal: error.tag }
    case 'HostFailure':
    case 'MalformedFrame':
      hiddenLog(`Honour ${what}: ${error.tag}, ${error.value.reason}`, 'error')
      return { submitted: false, refusal: 'Failed' }
    case 'Cancelled':
      return { submitted: false, refusal: 'Failed' }
  }
}

/**
 * Ask the host to cast a vote on a product, from its bare label.
 *
 * Resolves once the user has decided and, if they confirmed, the host has
 * registered the vote with the engine that submits it. Never rejects.
 */
export async function castHonourVote(
  label: string,
  direction: HonourDirection
): Promise<HonourCallResult<HonourVoteRefusal>> {
  const truApi = await getTruApi()
  // Outside a host there is no client, and an older host client has no vote.
  if (!truApi || !('honour' in truApi)) return { submitted: false, refusal: 'Unsupported' }
  try {
    const reply = await truApi.honour.vote({ subject: honourSubjectOf(label), direction })
    return honourCallResult(reply, 'vote') as HonourCallResult<HonourVoteRefusal>
  } catch (err) {
    hiddenLog(`Honour vote: the call failed, ${err}`, 'error')
    return { submitted: false, refusal: 'Failed' }
  }
}

/** Ask the host to remove the user's vote on a product. Read like {@link castHonourVote}. */
export async function castHonourClear(
  label: string
): Promise<HonourCallResult<HonourClearRefusal>> {
  const truApi = await getTruApi()
  // Outside a host there is no client, and an older host client has no clear.
  if (!truApi || !('honour' in truApi) || !('clear' in truApi.honour)) {
    return { submitted: false, refusal: 'Unsupported' }
  }
  try {
    const reply = await truApi.honour.clear({ subject: honourSubjectOf(label) })
    return honourCallResult(reply, 'clear') as HonourCallResult<HonourClearRefusal>
  } catch (err) {
    hiddenLog(`Honour clear: the call failed, ${err}`, 'error')
    return { submitted: false, refusal: 'Failed' }
  }
}

/**
 * Follow the latest vote or clear this product made on a product, from its bare label.
 *
 * The host answers with the current status first, so a page that reloads
 * picks up a vote it cast before, then with each change. It ends after `None`,
 * `Done` or `Failed`, and `onEnd` hears every end, including an error or a
 * host that stops answering. Returns the function that stops following, or
 * `null` where the host cannot follow votes.
 */
export async function watchHonourStatus(
  label: string,
  onStatus: (status: HostHonourStatusSubscribeItem) => void,
  onEnd: () => void = () => {}
): Promise<(() => void) | null> {
  try {
    const truApi = await getTruApi()
    if (!truApi || !('honour' in truApi) || !('statusSubscribe' in truApi.honour)) return null
    const subscription = truApi.honour
      .statusSubscribe({ request: { subject: honourSubjectOf(label) } })
      .subscribe({
        // The client closes the stream when a handler throws, which would read
        // as a host failure. Browse's own mistake stays in the log.
        next: (status) => {
          try {
            onStatus(status)
          } catch (err) {
            hiddenLog(`Honour status of ${label}: handling it failed, ${err}`, 'error')
          }
        },
        error: (error) => {
          hiddenLog(`Honour status of ${label}: ${error.message}`, 'warn')
          onEnd()
        },
        complete: onEnd
      })
    return () => subscription.unsubscribe()
  } catch (err) {
    // A host client that cannot be reached, or a call that throws, ends the
    // stream as an error does, so the caller can follow a press on its way again.
    hiddenLog(`Honour status of ${label}: the call failed, ${err}`, 'warn')
    onEnd()
    return null
  }
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/**
 * When a frozen vote can move, as the user reads it: "in 13 h", "in 25 min".
 *
 * The time comes from the chain's clock, which can run some seconds behind the
 * device, so a time already past reads "in a moment".
 */
export function honourAvailableIn(availableAt: number, now: number): string {
  const wait = availableAt - now
  if (wait < MINUTE_MS) return 'in a moment'
  if (wait < HOUR_MS) return `in ${Math.ceil(wait / MINUTE_MS)} min`
  return `in ${Math.ceil(wait / HOUR_MS)} h`
}

/** What to tell the user when the host did not submit their vote on the product called `name`. */
export function honourVoteRefusalMessage(
  result: { refusal: HonourVoteRefusal; availableAt?: number },
  name: string,
  now: number = Date.now()
): string {
  const at = (availableAt: number | undefined) =>
    availableAt === undefined ? 'later' : honourAvailableIn(availableAt, now)
  switch (result.refusal) {
    case 'Declined':
      return 'No vote cast'
    case 'InProgress':
      return `Your vote on ${name} is still being recorded`
    case 'AlreadyVoted':
      return `You already voted on ${name}`
    case 'ChangeTooSoon':
      return `You can change your vote on ${name} ${at(result.availableAt)}`
    case 'NoPointAvailable':
      return `You've used all your votes for now. You can vote again ${at(result.availableAt)}`
    case 'NotEligible':
      return 'Only fully verified people can vote'
    case 'InvalidSubject':
      return `${name} can't take votes`
    case 'Unreachable':
      return "Couldn't connect. Check your connection and try again"
    case 'Unsupported':
      return "Voting isn't available here yet"
    case 'Denied':
      return "This app isn't allowed to ask for votes here"
    case 'Failed':
      return 'Something went wrong. Try again'
  }
}

/** What to tell the user when the host did not submit removing their vote. */
export function honourClearRefusalMessage(
  result: { refusal: HonourClearRefusal; availableAt?: number },
  name: string,
  now: number = Date.now()
): string {
  switch (result.refusal) {
    case 'Declined':
      return 'Your vote stays'
    case 'InProgress':
      return `Your vote on ${name} is still being recorded`
    case 'NotVoted':
      // The arrow showed a vote this product cast, which was since removed
      // elsewhere: the host's status only knows this product's presses.
      return `There's no vote on ${name} to remove`
    case 'ClearTooSoon':
      return `You can remove your vote on ${name} ${
        result.availableAt === undefined ? 'later' : honourAvailableIn(result.availableAt, now)
      }`
    case 'NotEligible':
      return 'Only fully verified people can vote'
    case 'InvalidSubject':
      return `${name} can't take votes`
    case 'Unreachable':
      return "Couldn't connect. Check your connection and try again"
    case 'Unsupported':
      return "Removing a vote isn't available here yet"
    case 'Denied':
      return "This app isn't allowed to change your votes here"
    case 'Failed':
      return 'Something went wrong. Try again'
  }
}

/** The direction of the user's vote as far as this session knows: up, down, or not known. */
export type KnownDirection = 1 | -1 | 0

/** The direction a vote or clear leaves the user's vote in. */
export function directionOfAction(action: HonourAction): KnownDirection {
  if (action.tag === 'Clear') return 0
  return action.value === 'Up' ? 1 : -1
}

/** What to tell the user once their vote or clear is in a block. */
export function honourRecordedMessage(
  action: HonourAction,
  previous: KnownDirection,
  name: string
): string {
  if (action.tag === 'Clear') return `Your vote on ${name} is removed`
  return previous === -directionOfAction(action)
    ? `Your vote on ${name} is changed`
    : `Your vote on ${name} counts`
}

/** What to tell the user when their submitted vote or clear can no longer take effect. */
export function honourFailedMessage(
  action: HonourAction,
  reason: HonourFailure,
  name: string
): string {
  const removing = action.tag === 'Clear'
  if (reason === 'Expired') {
    return removing
      ? `Removing your vote on ${name} took too long. Try again`
      : `Your vote on ${name} didn't go through in time. Try again`
  }
  return removing
    ? `Your vote on ${name} wasn't removed. Try again`
    : `Your vote on ${name} wasn't recorded. Try again`
}

/**
 * The user's vote direction on a product after the host refused a press of `pressed`.
 *
 * Every refusal that names a vote reaches Browse only after the user
 * acknowledged the host's notice that states it, so it tells Browse nothing the
 * user did not agree to share. `AlreadyVoted` names no direction: on a runtime
 * without clear, the host answers it for either direction.
 */
export function directionAfterVoteRefusal(
  pressed: 1 | -1,
  refusal: HonourVoteRefusal,
  known: KnownDirection
): KnownDirection {
  switch (refusal) {
    case 'ChangeTooSoon':
      return pressed === 1 ? -1 : 1
    default:
      return known
  }
}

/** The user's vote direction on a product after the host refused to remove it. */
export function directionAfterClearRefusal(
  refusal: HonourClearRefusal,
  known: KnownDirection
): KnownDirection {
  return refusal === 'NotVoted' ? 0 : known
}
