import { useEffect, useRef, useState } from 'preact/hooks'

import type { HonourAction, HostHonourStatusSubscribeItem } from '@parity/truapi'
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'

import { ProductCard } from './index'
import { readHonourVotes, writeHonourVotes } from '../../db/honour-votes'
import { useEvent } from '../../hooks/use-event'
import { hiddenLog } from '../../lib/debug'
import {
  applyHonourStatus,
  givenUp,
  type HonourSession,
  type HonourShown,
  PRESS_GIVE_UP_MS,
  pressInFlight,
  pressSubmitted,
  scoreBeforePress,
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
import { honourBlockOf } from '../../state/apps/honour'
import { HONOUR_READ_KEY } from '../../state/apps/queries'
import { type AppCertificate, type AppEntry, withHonour } from '../../state/apps/types'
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
type HonourSessions = Record<string, HonourSession>
const NO_SESSION: HonourSession = { direction: 0 }
/** The labels Browse voted on, as `db/honour-votes` stores them. */
const honourVotesQuery = queryOptions({
  queryKey: ['honour', 'votes'],
  queryFn: readHonourVotes,
  staleTime: Infinity
})

/**
 * How soon a card follows a press again whose status is from before it: soon
 * at first, then as often as the host polls the chain, until the press shows.
 */
const STALE_RETRY_MS = 1_000
const STALE_RETRIES = 5
const HOST_POLL_MS = 6_000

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
  // Each watch read renders the card again while a block includes its press, so
  // the card switches from the press to the score read from that block on.
  useQuery({
    queryKey: HONOUR_READ_KEY,
    queryFn: () => 0,
    initialData: 0,
    staleTime: Infinity,
    notifyOnChangeProps: () => (sessionNow().press?.block === undefined ? [] : ['data'])
  })
  const { data: votedLabels } = useQuery(honourVotesQuery)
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
  // Adds or removes this label in the labels Browse voted on. A list that could
  // not be read stays as stored rather than being overwritten.
  const setVoted = async (voted: boolean) => {
    try {
      await queryClient.ensureQueryData(honourVotesQuery)
    } catch (err) {
      hiddenLog(`Honour votes of Browse unreadable: ${err}`, 'warn')
      return
    }
    const labels = queryClient.getQueryData(honourVotesQuery.queryKey) ?? []
    if (labels.includes(app.label) === voted) return
    const next = voted ? [...labels, app.label] : labels.filter((label) => label !== app.label)
    queryClient.setQueryData(honourVotesQuery.queryKey, next)
    await writeHonourVotes(next)
  }
  const onHonourStatus = useEvent((status: HostHonourStatusSubscribeItem) => {
    const { session: next, effects } = applyHonourStatus(
      sessionNow(),
      status,
      catalogHonour(app),
      Date.now(),
      honourBlockOf(app.label)
    )
    if (effects.stale) {
      followAgain(staleRetries.current++ < STALE_RETRIES ? STALE_RETRY_MS : HOST_POLL_MS)
      return
    }
    setSession(next)
    if (effects.forget) void setVoted(false)
    const name = app.name ?? app.label
    if (effects.failed) {
      showToast(honourFailedMessage(effects.failed.action, effects.failed.reason, name))
    }
    if (effects.announce && next.press) showToast(honourRecordedMessage(next.press.action, name))
    if (effects.final) onAttestationSettled?.()
  })

  // A stream that ends while a press is on its way, by an error, a status this
  // client cannot read, or a host restart, would leave the press unfollowed. The
  // host reports the current status first, so following again picks it up.
  const onHonourEnd = useEvent(() => {
    if (pressInFlight(sessionNow())) followAgain(HOST_POLL_MS)
  })

  // A press that no status of the host showed in time stops showing its score.
  // The timer fires at the deadline of the press it was set for, so a timer
  // that fires a moment early still lets that press go, and no other.
  const giveUp = useEvent((submittedAt: number) => {
    const before = sessionNow()
    if (before.press?.stagedAt.submitted !== submittedAt) return
    const next = givenUp(before, Math.max(Date.now(), submittedAt + PRESS_GIVE_UP_MS))
    if (next === before) return
    hiddenLog(`Honour press on ${app.label}: no status of it in time, no longer followed`, 'warn')
    if (followTimer.current) clearTimeout(followTimer.current)
    followTimer.current = null
    setSession(next)
  })
  const submittedAt =
    session.press?.stage === 'submitted' ? session.press.stagedAt.submitted : undefined
  useEffect(() => {
    if (submittedAt === undefined) return
    const timer = setTimeout(
      () => giveUp(submittedAt),
      Math.max(0, submittedAt + PRESS_GIVE_UP_MS - Date.now())
    )
    return () => clearTimeout(timer)
  }, [submittedAt, giveUp])

  // Follow the status of this product's latest vote on the label: after every
  // press, while a press is in flight, and on mount for a label Browse voted on
  // that this session has not followed, to pick up a vote cast before a reload.
  const mountFollow =
    pressInFlight(session) ||
    (isSignedIn && votedLabels?.includes(app.label) === true && !(app.label in honourSessions))
  const following = honourWatch > 0 || mountFollow
  useEffect(() => {
    if (!following) return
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
  }, [app.label, following, honourWatch, onHonourStatus, onHonourEnd])

  // A press the host submitted starts its status from the beginning.
  const pressed = (action: HonourAction) => {
    const before = sessionNow()
    const baseline = scoreBeforePress(before, catalogHonour(app), honourBlockOf(app.label))
    setSession(pressSubmitted(before, action, baseline, Date.now()))
    void setVoted(true)
    staleRetries.current = 0
    if (followTimer.current) clearTimeout(followTimer.current)
    followTimer.current = null
    setHonourWatch((watch) => watch + 1)
  }

  // A press of this product still on its way, which the card follows unless it
  // already does: following again restarts a read that a paired host can take
  // minutes to answer.
  const followProgress = () => {
    if (!pressInFlight(sessionNow())) followAgain(0)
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
        if (result.refusal === 'InProgress') followProgress()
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
      if (result.refusal === 'InProgress') followProgress()
      showToast(honourVoteRefusalMessage(result, name))
    } finally {
      setHonourCalling(false)
    }
  })

  const press = session.press
  const shown = shownHonour(session, honourBlockOf(app.label))

  return (
    <ProductCard
      app={shown ? withHonour(app, shown.net) : app}
      honourVote={shownDirection(session)}
      honourPending={honourCalling}
      honourBusy={pressInFlight(session)}
      honourRecording={press?.stage === 'submitted' || press?.stage === 'pending'}
      honourStage={press?.local ? { stage: press.stage, at: press.stagedAt } : undefined}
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
