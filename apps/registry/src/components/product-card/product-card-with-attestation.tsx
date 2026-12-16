import { useEffect, useRef, useState } from 'preact/hooks'

import type { HonourAction, HostHonourStatusSubscribeItem } from '@parity/truapi'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ProductCard } from './index'
import { updateHonour } from '../../db/labels'
import { useEvent } from '../../hooks/use-event'
import { checkHonourEligibility, type HonourEligibility } from '../../lib/honour-eligibility'
import {
  applyHonourStatus,
  type HonourPress,
  type HonourSession,
  type HonourShown,
  pressHonour,
  pressInFlight,
  pressSubmitted,
  previousFromChain,
  shownDirection,
  shownHonour
} from '../../lib/honour-status'
import {
  castHonourClear,
  castHonourVote,
  directionAfterClearRefusal,
  directionAfterVoteRefusal,
  honourClearRefusalMessage,
  honourFailedMessage,
  honourRecordedMessage,
  honourVoteRefusalMessage,
  watchHonourStatus
} from '../../lib/honour-vote'
import { honourAfterVote, honourAroundBlock, settleHonourOf } from '../../state/apps/honour'
import { ALL_APPS_KEY } from '../../state/apps/queries'
import { type AppCertificate, type AppEntry } from '../../state/apps/types'
import {
  describeError,
  useAttestProduct,
  useRevokeApp
} from '../../state/recommendations/mutations'
import { useToast } from '../toast/context'

/**
 * Each label's Honour state in this session: the direction of the user's vote
 * as far as Browse knows, and the latest press on its way to the chain.
 *
 * It lives here rather than in a card, so a card that unmounts and comes back
 * keeps its press. It is not a record of the user's votes: the host reveals
 * the outcome of a press, and the status of votes this product cast on this
 * host, nothing else.
 */
const HONOUR_SESSION_KEY = ['honour', 'session'] as const
/** Whether the signed-in user can vote, checked without a sheet. */
const HONOUR_ELIGIBILITY_KEY = ['honour', 'eligibility'] as const
type HonourSessions = Record<string, HonourSession>
const NO_SESSION: HonourSession = { direction: 0 }

/**
 * How soon a card follows a press again whose status is from before it: soon
 * at first, then as often as the host polls the chain, until the press shows.
 */
const STALE_RETRY_MS = 1_000
const STALE_RETRIES = 5
const HOST_POLL_MS = 6_000

/** An app with the Honour it shows in place of the catalog's. */
function withHonour(app: AppEntry, honour: HonourShown | undefined): AppEntry {
  const next = { ...app, honour: honour?.net }
  if (next.honour === undefined) delete next.honour
  return next
}

/** The finalized Honour the catalog holds for an app. */
const catalogHonour = (app: AppEntry): HonourShown =>
  app.honour === undefined ? {} : { net: app.honour }

interface ProductCardWithAttestationProps {
  app: AppEntry
  index: number
  bookmarked: boolean
  isSignedIn: boolean
  showMenu?: boolean
  onClick: (label: string) => void
  onBookmark: (label: string) => void
  onShare: (app: AppEntry) => void
  onAttestationSettled?: () => void
  onClickCertificate?: (certificate: AppCertificate) => void
}

export function ProductCardWithAttestation({
  app,
  index,
  bookmarked,
  isSignedIn,
  showMenu,
  onClick,
  onBookmark,
  onShare,
  onAttestationSettled,
  onClickCertificate
}: ProductCardWithAttestationProps) {
  const attestProduct = useAttestProduct()
  const revokeApp = useRevokeApp()
  const { showToast } = useToast()

  // True from the moment the tx broadcasts until it confirms in a best block, so
  // the bubbling spans the whole in-flight window and ends with the toast.
  const [recommending, setRecommending] = useState(false)

  const handleAttestation = useEvent(() => {
    if (!isSignedIn) {
      showToast('Sign in to recommend')
      return
    }
    if (app.hasUserAttested) {
      revokeApp.mutate(
        { label: app.label },
        {
          onSuccess: () => {
            showToast('Unrecommended!')
            onAttestationSettled?.()
          },
          onError: (err) => showToast(describeError(err))
        }
      )
    } else {
      attestProduct.mutate(
        // The count goes up and the bubbling starts the moment the tx broadcasts.
        { label: app.label, onBroadcast: () => setRecommending(true) },
        {
          onSuccess: () => {
            setRecommending(false)
            showToast('Recommended!')
            onAttestationSettled?.()
          },
          onError: (err) => {
            setRecommending(false)
            showToast(describeError(err))
          }
        }
      )
    }
  })

  // The card takes an Honour vote in place of a recommendation, cast by the
  // host after its own sheet.
  const queryClient = useQueryClient()
  const { data: honourSessions } = useQuery<HonourSessions>({
    queryKey: HONOUR_SESSION_KEY,
    queryFn: () => ({}),
    initialData: {},
    staleTime: Infinity
  })
  const session = honourSessions[app.label] ?? NO_SESSION
  // Checked without a sheet through the host's ring-VRF key listing. `unknown`
  // leaves the arrows enabled, so the host still decides on press.
  const { data: eligibility = 'unknown' } = useQuery<HonourEligibility>({
    queryKey: HONOUR_ELIGIBILITY_KEY,
    queryFn: checkHonourEligibility,
    staleTime: 5 * 60_000,
    enabled: isSignedIn
  })
  // The host's sheet is open.
  const [honourCalling, setHonourCalling] = useState(false)
  // Bumped to follow the label's status again: after a press, or a stale status.
  const [honourWatch, setHonourWatch] = useState(0)
  const staleRetries = useRef(0)
  const followTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const followAt = useRef(0)
  // Follow the status again after `wait`, once, however many reasons ask for
  // it, at the soonest time any of them asks for. The host ends the stream
  // right after a stale status, so the slower follow after the end must not
  // replace the quick one after the stale status.
  const followAgain = (wait: number) => {
    const at = Date.now() + wait
    if (followTimer.current) {
      if (followAt.current <= at) return
      clearTimeout(followTimer.current)
    }
    followAt.current = at
    followTimer.current = setTimeout(() => {
      followTimer.current = null
      setHonourWatch((watch) => watch + 1)
    }, wait)
  }
  useEffect(
    () => () => {
      if (followTimer.current) clearTimeout(followTimer.current)
    },
    []
  )

  // Read and written through the cache, never from the render, so a status
  // that lands between renders builds on the latest state.
  const sessionNow = () =>
    queryClient.getQueryData<HonourSessions>(HONOUR_SESSION_KEY)?.[app.label] ?? NO_SESSION
  const setSession = (next: HonourSession) =>
    queryClient.setQueryData<HonourSessions>(HONOUR_SESSION_KEY, (all) => ({
      ...all,
      [app.label]: next
    }))
  // Reads finish after the user may have pressed again, so each change names
  // the press it belongs to and leaves a newer one alone.
  const isCurrent = (press: HonourPress) => sessionNow().press?.id === press.id
  const updatePress = (press: HonourPress, update: (current: HonourPress) => HonourPress) => {
    const now = sessionNow()
    if (now.press?.id === press.id) setSession({ ...now, press: update(now.press) })
  }

  // What the press replaced, as the chain shows it, worded for the user. The
  // host never says whether a vote changed another, so the toast waits for the
  // reads that show it.
  const announcePress = (
    press: HonourPress,
    before: HonourShown | undefined,
    after: HonourShown | undefined
  ) => {
    if (!isCurrent(press)) return
    const previous = after
      ? previousFromChain(press.action, before, after, press.previous)
      : press.previous
    updatePress(press, (current) => ({ ...current, previous }))
    showToast(honourRecordedMessage(press.action, previous, app.name ?? app.label))
  }

  // The score at the block that holds the press, in place of the computed one,
  // and at the block before it.
  const readAroundBlock = async (
    at: { hash: `0x${string}`; number: number },
    announce: boolean
  ) => {
    const press = sessionNow().press
    if (!press) return
    const read = await honourAroundBlock(app.label, at)
    if (read) {
      updatePress(press, (current) =>
        current.stage === 'inblock' || current.stage === 'done'
          ? { ...current, inBlock: read.after }
          : current
      )
    }
    if (announce) announcePress(press, read?.before ?? press.baseline, read?.after)
  }

  // Once the press is final, its score goes to the catalog and the card shows that.
  const settleHonour = async (announce: boolean) => {
    const press = sessionNow().press
    if (!press) return
    // A read from the block of the press on holds the final score. Without
    // the block, a score that moved from the one before the press shows it.
    const read = await honourAfterVote(app.label, press.baseline?.net, press.block)
    // A press made during the reads settles the label itself, from a later block.
    if (!isCurrent(press)) {
      onAttestationSettled?.()
      return
    }
    // When no read answered for the press, the score the press left stands
    // in: read at its block, or the one before it with the press applied.
    // The read at its block may have landed meanwhile. A read from that block
    // on replaces the stand-in, and one that landed already wins over it.
    const left = read ? read.honour : pressHonour(sessionNow().press ?? press)
    const fresh = settleHonourOf(app.label, left, read ? read.block : press.block)
    queryClient.setQueryData<AppEntry[]>(ALL_APPS_KEY, (apps) =>
      apps?.map((entry) => (entry.label === app.label ? withHonour(entry, fresh) : entry))
    )
    await updateHonour(app.label, fresh?.net)
    // No status showed the block, so the score before the press stands in
    // for the one just before it. Without a read after it either, the
    // direction the press replaced stays as the session knew it.
    if (announce) announcePress(press, press.baseline, read ? (read.honour ?? {}) : undefined)
    updatePress(press, (current) => ({ ...current, settled: true }))
    onAttestationSettled?.()
  }

  const onHonourStatus = useEvent((status: HostHonourStatusSubscribeItem) => {
    const { session: next, effects } = applyHonourStatus(
      sessionNow(),
      status,
      catalogHonour(app),
      Date.now()
    )
    if (effects.stale) {
      followAgain(staleRetries.current++ < STALE_RETRIES ? STALE_RETRY_MS : HOST_POLL_MS)
      return
    }
    setSession(next)
    if (effects.failed) {
      const name = app.name ?? app.label
      showToast(honourFailedMessage(effects.failed.action, effects.failed.reason, name))
    }
    const announce = effects.announce === true
    if (effects.readAt) void readAroundBlock(effects.readAt, announce)
    if (effects.readFinalized) void settleHonour(announce && !effects.readAt)
  })

  // A stream that ends while a press is on its way, by an error, a status this
  // client cannot read, or a host restart, would leave the press unfollowed. The
  // host reports the current status first, so following again picks it up.
  const onHonourEnd = useEvent(() => {
    if (pressInFlight(sessionNow())) followAgain(HOST_POLL_MS)
  })

  // Follow the status of this product's latest vote on the label: on mount, to
  // pick up a vote cast before a reload, and after every press.
  useEffect(() => {
    let stop: (() => void) | null = null
    let gone = false
    // An end heard after this follow was replaced or the card went away
    // would start a timer nothing clears.
    const onEnd = () => {
      if (!gone) onHonourEnd()
    }
    void watchHonourStatus(app.label, onHonourStatus, onEnd).then((unsubscribe) => {
      if (gone) unsubscribe?.()
      else stop = unsubscribe
    })
    return () => {
      gone = true
      stop?.()
    }
  }, [app.label, honourWatch, onHonourStatus, onHonourEnd])

  // A press the host submitted starts its status from the beginning.
  const pressed = (action: HonourAction) => {
    const before = sessionNow()
    // The score before the press: the one an unsettled earlier press shows,
    // which the catalog may not hold yet, or else the catalog's.
    setSession(
      pressSubmitted(before, action, shownHonour(before) ?? catalogHonour(app), Date.now())
    )
    staleRetries.current = 0
    if (followTimer.current) clearTimeout(followTimer.current)
    followTimer.current = null
    setHonourWatch((watch) => watch + 1)
  }

  // Pressing the arrow of the vote this session knows removes it, as votes
  // usually work. Any other press votes, or changes the vote's direction.
  const handleHonourVote = useEvent(async (direction: 1 | -1) => {
    const name = app.name ?? app.label
    const known = shownDirection(sessionNow())
    setHonourCalling(true)
    try {
      if (known === direction) {
        const result = await castHonourClear(app.label)
        if (result.submitted) return pressed({ tag: 'Clear' })
        const now = sessionNow()
        setSession({ ...now, direction: directionAfterClearRefusal(result.refusal, known) })
        // This product's own press still on its way: follow it.
        if (result.refusal === 'InProgress') followAgain(0)
        showToast(honourClearRefusalMessage(result, name))
        return
      }
      const value = direction === 1 ? 'Up' : 'Down'
      const result = await castHonourVote(app.label, value)
      if (result.submitted) return pressed({ tag: 'Vote', value })
      const now = sessionNow()
      setSession({
        ...now,
        direction: directionAfterVoteRefusal(direction, result.refusal, known)
      })
      if (result.refusal === 'InProgress') followAgain(0)
      showToast(honourVoteRefusalMessage(result, name))
    } finally {
      setHonourCalling(false)
    }
  })

  const press = session.press
  const shown = shownHonour(session)

  return (
    <ProductCard
      app={shown ? withHonour(app, shown) : app}
      honourVote={shownDirection(session)}
      honourPending={honourCalling}
      honourBusy={pressInFlight(session)}
      honourRecording={press?.stage === 'submitted' || press?.stage === 'pending'}
      honourStage={press?.local ? { stage: press.stage, at: press.stagedAt } : undefined}
      honourUnavailable={
        eligibility === 'not-eligible' ? 'Only fully verified people can vote' : undefined
      }
      onHonourVote={handleHonourVote}
      index={index}
      bookmarked={bookmarked}
      showMenu={showMenu}
      recommended={app.hasUserAttested}
      attestationPending={attestProduct.isPending || revokeApp.isPending}
      // Pulse the whole recommend.
      provisioning={attestProduct.isPending && !recommending}
      recommending={recommending}
      onClick={onClick}
      onBookmark={onBookmark}
      onShare={onShare}
      onClickAttestation={handleAttestation}
      onClickCertificate={onClickCertificate}
    />
  )
}
