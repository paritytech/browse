import { memo, useEffect, useState } from 'preact/compat'

import { nameWithTld } from '@parity/browse-sdk'
import {
  ArrowBigDown,
  ArrowBigUp,
  ArrowUpRight,
  Award,
  Bookmark,
  Share2,
  Star
} from 'lucide-preact'

import { BubbleBurst } from './bubble-burst'
import { NETWORK } from '../../lib/config'
import { type HonourStage } from '../../lib/honour-status'
import { HONOUR_DEFAULT_SCORE } from '../../state/apps/honour'
import { useIconBlob } from '../../state/apps/icon'
import { type AppCertificate, type AppEntry, displayName } from '../../state/apps/types'
import { CertificateBadge } from '../certificate-badge'
import { Identicon } from '../identicon'
import './styles.css'

/** Identicon seed for a placeholder. Fixed, so the mark holds still while the name is typed. */
const PLACEHOLDER_SEED = 'dot'

/**
 * The domain of a product, or null when its title already is that domain.
 *
 * Only the phone layout asks. It gives the domain a line of its own, and a title
 * that already is the domain would fill that line with the same string twice.
 * `displayName` falls back to `<label>.<TLD>` for a product carrying no name, and a
 * product whose name was set to its own domain string comes to the same thing.
 * Skipping the line hands it to a second line of description instead.
 *
 * The desktop caption asks nothing. It carries the domain on every card.
 */
function stackedDomain(app: AppEntry): string | null {
  const domain = nameWithTld(app.label, NETWORK.TLD)
  if (app.name === null) return null
  if (app.name.trim().toLowerCase() === domain.toLowerCase()) return null
  return domain
}

/** The Honour score the chain stores, signed. A missing score reads as the pallet's default. */
function formatHonour(net: number | undefined): string {
  const score = net ?? HONOUR_DEFAULT_SCORE
  if (score > 0) return `+${score}`
  return score < 0 ? `−${-score}` : '0'
}

interface ProductCardProps {
  app: AppEntry
  index: number
  bookmarked?: boolean
  recommended?: boolean
  attestationPending?: boolean
  provisioning?: boolean
  recommending?: boolean
  showMenu?: boolean
  /**
   * Stand-in for an app we have not confirmed exists, carrying only a name.
   *
   * Drops the actions row so Open still lines up, and shows a fixed mark instead
   * of a label Identicon, which would redraw on every keystroke.
   *
   * Claims no `data-label` either. It names no app yet, so it must not answer a
   * query for one, and staying unlabelled also keeps it out of `useFlipReorder`.
   */
  isPlaceholder?: boolean
  onClick: (label: string) => void
  onBookmark?: (label: string) => void
  onShare?: (app: AppEntry) => void
  onClickAttestation?: () => void
  onClickCertificate?: (certificate: AppCertificate) => void
  /** The direction the user voted, shown as the filled arrow. */
  honourVote?: 1 | -1 | 0
  /** The host's sheet is open: the vote dims. */
  honourPending?: boolean
  /** A vote or clear is on its way, so the arrows wait. */
  honourBusy?: boolean
  /** The vote is submitted but in no block yet: its arrow shows faintly. */
  honourRecording?: boolean
  /** Where this page's latest press is, and when each stage showed, for tests. */
  honourStage?: { stage: HonourStage; at: Partial<Record<HonourStage, number>> }
  /** Why the user cannot vote, shown on the arrows; they stay disabled while set. */
  honourUnavailable?: string
  /** Replaces the recommend button with an up and down vote when set. */
  onHonourVote?: (direction: 1 | -1) => void
}

/** The stage attributes on the vote group, which the lab's scenarios wait on. */
function stageAttributes(stage: ProductCardProps['honourStage']): Record<string, string | number> {
  if (!stage) return {}
  const attributes: Record<string, string | number> = { 'data-honour-stage': stage.stage }
  for (const [name, at] of Object.entries(stage.at)) attributes[`data-honour-stage-at-${name}`] = at
  return attributes
}

export const ProductCard = memo(function ProductCard({
  app,
  index,
  bookmarked,
  recommended,
  attestationPending,
  provisioning = false,
  recommending = false,
  showMenu = true,
  isPlaceholder = false,
  onClick,
  onBookmark,
  onShare,
  onClickAttestation,
  onClickCertificate,
  honourVote = 0,
  honourPending = false,
  honourBusy = false,
  honourRecording = false,
  honourStage,
  honourUnavailable,
  onHonourVote
}: ProductCardProps) {
  const instant = index < 0
  const delay = instant ? 0 : Math.min(index * 100, 700)
  const name = displayName(app)
  const domain = nameWithTld(app.label, NETWORK.TLD)
  const stacked = stackedDomain(app)
  const displayCount = app.attestationCount ?? 0
  const { url: iconBlobUrl, failed: iconFailed, markFailed } = useIconBlob(app.iconCid)
  const [iconLoaded, setIconLoaded] = useState(false)
  const willLoadIcon = !!app.iconCid && !iconFailed
  const haveIconBytes = willLoadIcon && !!iconBlobUrl
  const showActions = showMenu && onBookmark && onShare

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const bursting = recommending && !reduceMotion

  // Keep the gooey layer mounted after the burst ends so it can recede slowly.
  // The confirmation toast lands as `bursting` flips off. `gooVisible` is
  // DERIVED (not set in an effect) so it turns on in the SAME render as
  // `bursting`/`--active`. A one-render lag would let --active start its 150ms
  // background fade before --bursting's instant fill applied, leaving the button
  // briefly translucent and flashing the goo through it.
  const [lingering, setLingering] = useState(false)
  useEffect(() => {
    if (bursting) {
      setLingering(true)
      return
    }
    if (!lingering) return
    const id = setTimeout(() => setLingering(false), 2800)
    return () => clearTimeout(id)
  }, [bursting, lingering])
  const gooVisible = bursting || lingering
  const gooFading = !bursting && lingering

  return (
    <div
      class={`product-card${instant ? ' product-card--instant' : ''}${isPlaceholder ? ' product-card--placeholder' : ''}`}
      style={`animation-delay: ${delay}ms`}
      data-label={isPlaceholder ? undefined : app.label}
      data-testid={isPlaceholder ? undefined : `app-card-${app.label}`}
      title={`${isPlaceholder ? 'Go to' : 'Open'} ${nameWithTld(app.label, NETWORK.TLD)}`}
      tabIndex={0}
      onClick={() => onClick(app.label)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick(app.label)
        }
      }}
    >
      <div class='product-card__thumb'>
        {willLoadIcon ? (
          <>
            {!iconLoaded && <div class='product-card__thumb-pulse' />}
            {haveIconBytes && (
              <img
                class={`product-card__thumb-img${iconLoaded ? ' product-card__thumb-img--loaded' : ''}`}
                src={iconBlobUrl as string}
                alt=''
                onLoad={() => setIconLoaded(true)}
                onError={markFailed}
              />
            )}
          </>
        ) : (
          <Identicon seed={isPlaceholder ? PLACEHOLDER_SEED : app.label} size={42} />
        )}
      </div>
      <div class='product-card__body'>
        <div class='product-card__text'>
          <div class='product-card__title-row'>
            <span class='product-card__name'>{name}</span>
            {app.certificates.map((certificate) => (
              <button
                key={certificate.resolver}
                class='product-card__certified'
                aria-label={certificate.name ?? 'Certificate'}
                onClick={(e) => {
                  e.stopPropagation()
                  onClickCertificate?.(certificate)
                }}
              >
                <CertificateBadge cid={certificate.badgeIconCid} size={14} />
              </button>
            ))}
            {showActions && (
              <button
                class={`product-card__bookmark${bookmarked ? ' product-card__bookmark--active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onBookmark(app.label)
                }}
                aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark'}
                aria-pressed={bookmarked}
              >
                <Bookmark size={16} fill={bookmarked ? 'currentColor' : 'none'} />
              </button>
            )}
          </div>
          {stacked && (
            <span class='product-card__domain product-card__domain--stacked' title={stacked}>
              {stacked}
            </span>
          )}
          <p class='product-card__desc'>{app.description}</p>
        </div>
        <div class='product-card__footer'>
          {/* Open, with the domain hung underneath it from 768px up. */}
          <span class='product-card__open-group'>
            <button
              class='product-card__open'
              onClick={(e) => {
                e.stopPropagation()
                onClick(app.label)
              }}
            >
              <span>Open</span>
              <ArrowUpRight size={14} />
            </button>
            <span class='product-card__domain product-card__domain--caption' title={domain}>
              {domain}
            </span>
          </span>
          {showActions && (
            <div class='product-card__footer-end'>
              {!onHonourVote && app.honour !== undefined && (
                <span
                  class='product-card__honour'
                  title={`Honour ${formatHonour(app.honour)}`}
                  aria-label={`Honour ${formatHonour(app.honour)}`}
                >
                  <Award size={14} />
                  {formatHonour(app.honour)}
                </span>
              )}
              {onHonourVote && (
                <span
                  class={`product-card__vote${honourPending ? ' product-card__vote--pending' : ''}${honourRecording ? ' product-card__vote--recording' : ''}`}
                  role='group'
                  aria-label={
                    honourUnavailable
                      ? `Honour ${formatHonour(app.honour)}: ${honourUnavailable}`
                      : `Honour ${formatHonour(app.honour)}`
                  }
                  aria-busy={honourBusy}
                  title={honourUnavailable}
                  {...stageAttributes(honourStage)}
                >
                  <button
                    class={`product-card__vote-button${honourVote === 1 ? ' product-card__vote-button--up' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onHonourVote(1)
                    }}
                    disabled={honourPending || honourBusy || !!honourUnavailable}
                    aria-label='Honour'
                    aria-pressed={honourVote === 1}
                    title={honourUnavailable}
                    data-testid='honour-up'
                  >
                    <ArrowBigUp size={18} fill={honourVote === 1 ? 'currentColor' : 'none'} />
                  </button>
                  <span class='product-card__vote-score' data-testid='honour-score'>
                    {formatHonour(app.honour)}
                  </span>
                  <button
                    class={`product-card__vote-button${honourVote === -1 ? ' product-card__vote-button--down' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onHonourVote(-1)
                    }}
                    disabled={honourPending || honourBusy || !!honourUnavailable}
                    aria-label='Dishonour'
                    aria-pressed={honourVote === -1}
                    title={honourUnavailable}
                    data-testid='honour-down'
                  >
                    <ArrowBigDown size={18} fill={honourVote === -1 ? 'currentColor' : 'none'} />
                  </button>
                </span>
              )}
              {onClickAttestation && !onHonourVote && (
                <span class='product-card__upvote-wrap'>
                  {/* The goo lives OUTSIDE the button: upvote-pop's transform makes
                      the button a stacking context, which would pull a z-index'd
                      child in front of its own fill. As a sibling it stays behind. */}
                  {gooVisible && <BubbleBurst fading={gooFading} />}
                  <button
                    class={`product-card__upvote${recommended ? ' product-card__upvote--active' : ''}${attestationPending ? ' product-card__upvote--pending' : ''}${provisioning ? ' product-card__upvote--provisioning' : ''}${gooVisible ? ' product-card__upvote--bursting' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onClickAttestation()
                    }}
                    disabled={attestationPending}
                    aria-label={recommended ? 'Remove recommendation' : 'Recommend'}
                    aria-pressed={recommended}
                    aria-busy={attestationPending}
                  >
                    <span class='product-card__upvote-label'>
                      <Star class='product-card__upvote-icon' size={16} />
                      {displayCount > 0 && (
                        <span class='product-card__upvote-count'>
                          {displayCount > 999 ? '999+' : displayCount}
                        </span>
                      )}
                    </span>
                  </button>
                </span>
              )}
              <button
                class='product-card__share'
                onClick={(e) => {
                  e.stopPropagation()
                  onShare(app)
                }}
                aria-label='Share'
              >
                <Share2 size={16} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
})
