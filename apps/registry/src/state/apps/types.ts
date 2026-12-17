import { nameWithTld } from '@parity/browse-sdk'

import type { LabelEntry } from '../../db/labels'
import { NETWORK } from '../../lib/config'
import type { CertificateIdentity } from '../certificate-authorities/types'

/**
 * A product active compliance attestation from one certificate authority, used
 * to render the badge and the certificate modal.
 *
 * The issuer and presentation fields come from {@link CertificateIdentity}. The
 * rest describe the concrete attestation instance.
 */
export interface AppCertificate extends CertificateIdentity {
  /** Attestation id, the certificate fingerprint. */
  id: string
  /** Unix seconds the attestation was issued. */
  issuedAt: number
  /** Unix seconds it expires, or 0 for never. */
  expiresAt: number
}

export interface AppEntry {
  label: string
  name: string | null
  description: string
  iconCid: string | null
  contentHash: string | null
  isLive: boolean
  attestationCount: number | null
  /**
   * Net Honour score, when somebody voted on the product.
   *
   * Absent for an unvoted product and whenever Honour is off.
   */
  honour?: number
  hasUserAttested: boolean
  /** Active certificates from every trusted authority that certified this product. */
  certificates: AppCertificate[]
  /** Publish time in unix seconds, from `Publisher.publicationOf`, or null. */
  publishedAt: number | null
}

/** `app` with the Honour score `net`, or with none when `net` is `undefined`. */
export function withHonour(app: AppEntry, net: number | undefined): AppEntry {
  const next = { ...app, honour: net }
  if (net === undefined) delete next.honour
  return next
}

/** Map a persisted {@link LabelEntry} to a live {@link AppEntry}. */
export function labelToApp(l: LabelEntry): AppEntry {
  return {
    label: l.label,
    name: l.name,
    description: l.description,
    iconCid: l.iconCid ?? null,
    contentHash: l.contentHash,
    isLive: l.contentHash !== null,
    attestationCount: l.attestationCount,
    // A score cached while Honour was on must not show once it is off.
    ...(l.honour !== undefined ? { honour: l.honour } : {}),
    hasUserAttested: l.hasUserAttested,
    certificates: l.certificates ?? [],
    publishedAt: l.publishedAt ?? null
  }
}

export const FILTER_MODES = ['all', 'bookmarks', 'following'] as const
export type FilterMode = (typeof FILTER_MODES)[number]

export function isFilterMode(value: string): value is FilterMode {
  return (FILTER_MODES as readonly string[]).includes(value)
}

export const SORT_MODES = ['relevant', 'honoured', 'new'] as const
export type SortMode = (typeof SORT_MODES)[number]

export function isSortMode(value: string): value is SortMode {
  return (SORT_MODES as readonly string[]).includes(value)
}

export const DEFAULT_SORT_MODE: SortMode = 'relevant'

export function displayName(app: AppEntry): string {
  return app.name ?? nameWithTld(app.label, NETWORK.TLD)
}

// Ranking modifiers. See docs/ranking-algorithm.md.
const DEMAND_PRIOR = 1
const CERTIFIED_BOOST = 2.0
const INCOMPLETE_PENALTY = 0.6
const NEW_BOOST = 1.0
const NEW_HALF_LIFE_DAYS = 14
const DAY_MS = 86_400_000

/** An app is complete when it has an icon, a description, and live content. */
function isComplete(app: AppEntry): boolean {
  return app.iconCid !== null && app.description.trim() !== '' && app.isLive
}

/** Decaying launch boost from the publish time, or 1 when it is unknown. */
function freshness(app: AppEntry, nowMs: number): number {
  if (app.publishedAt == null) return 1
  const ageDays = Math.max(0, (nowMs - app.publishedAt * 1000) / DAY_MS)
  return 1 + NEW_BOOST * 0.5 ** (ageDays / NEW_HALF_LIFE_DAYS)
}

/** The score an app shows: Honour `Tally`, which reads -1 for an app nobody voted on. */
const tallyOf = (app: AppEntry) => app.honour ?? -1

/**
 * Demand from the Honour score: 1 for an app nobody voted on, one more per net
 * up vote, and a half, a third and so on for one, two or more net down votes.
 * It stays positive, so the badge, completeness and launch factors keep scaling
 * an app with a negative score the same way.
 */
function honourDemand(app: AppEntry): number {
  // `Tally` starts at -1, so the net of up and down votes is one above it.
  const net = tallyOf(app) + 1
  return net >= 0 ? DEMAND_PRIOR + net : DEMAND_PRIOR / (1 - net)
}

/** Composite ranking score for the All and Following tabs. Higher ranks first. */
export function rankScore(app: AppEntry, nowMs: number = Date.now()): number {
  const demand = honourDemand(app)
  const trust = app.certificates.length > 0 ? CERTIFIED_BOOST : 1
  const quality = isComplete(app) ? 1 : INCOMPLETE_PENALTY
  return demand * trust * quality * freshness(app, nowMs)
}

/**
 * Where the query matched, lowest first, or null when it did not match at all.
 *
 * The score measures popularity, so ordering by it alone let a hit buried in a
 * description outrank the app whose domain is the query itself. The tier sets the
 * broad order and the score decides within a tier.
 */
function matchTier(app: AppEntry, needle: string): number | null {
  const label = app.label.toLowerCase()
  if (label === needle || nameWithTld(label, NETWORK.TLD) === needle) return 0
  if (label.startsWith(needle)) return 1
  if (label.includes(needle) || nameWithTld(label, NETWORK.TLD).includes(needle)) return 2
  if (app.name?.toLowerCase().includes(needle)) return 3
  if (app.description.toLowerCase().includes(needle)) return 4
  return null
}

export function filterApps(
  apps: AppEntry[],
  query: string,
  mode: FilterMode = 'all',
  bookmarkedApps?: Set<string>,
  followingApps?: Set<string>,
  publishedApps?: Set<string>,
  sort: SortMode = DEFAULT_SORT_MODE
): AppEntry[] {
  const filterByMode: Record<FilterMode, (app: AppEntry) => boolean> = {
    all: (app) => publishedApps?.has(app.label) ?? true,
    bookmarks: (app) => bookmarkedApps?.has(app.label) ?? false,
    following: (app) => followingApps?.has(app.label) ?? false
  }
  let filtered = apps.filter(filterByMode[mode])

  const needle = query.toLowerCase().trim()
  const tiers = new Map<string, number>()
  if (needle) {
    for (const app of filtered) {
      const tier = matchTier(app, needle)
      if (tier !== null) tiers.set(app.label, tier)
    }
    filtered = filtered.filter((app) => tiers.has(app.label))
  }

  // A closer match always outranks a looser one, whatever the sort, because a
  // score cannot make a description hit mean more than the domain the user typed.
  const byTier = (a: AppEntry, b: AppEntry) => (tiers.get(a.label) ?? 0) - (tiers.get(b.label) ?? 0)

  // Every tab follows the chosen sort. Relevant ranks by the composite score,
  // then recommendation count, then name. Most honoured orders by the Honour
  // score, and New by publish time (newest first, unpublished last), and both
  // then fall back to relevance.
  const now = Date.now()
  if (sort === 'honoured') {
    return filtered.sort(
      (a, b) => byTier(a, b) || tallyOf(b) - tallyOf(a) || byRelevance(a, b, now)
    )
  }
  if (sort === 'new') {
    return filtered.sort((a, b) => {
      const tier = byTier(a, b)
      if (tier !== 0) return tier
      const publishedA = a.publishedAt ?? -Infinity
      const publishedB = b.publishedAt ?? -Infinity
      if (publishedA !== publishedB) return publishedB - publishedA
      const scoreA = rankScore(a, now)
      const scoreB = rankScore(b, now)
      if (scoreA !== scoreB) return scoreB - scoreA
      return displayName(a).localeCompare(displayName(b))
    })
  }
  return filtered.sort((a, b) => byTier(a, b) || byRelevance(a, b, now))
}

/** The Relevant order: the composite score, then recommendation count, then name. */
function byRelevance(a: AppEntry, b: AppEntry, nowMs: number): number {
  const scoreA = rankScore(a, nowMs)
  const scoreB = rankScore(b, nowMs)
  if (scoreA !== scoreB) return scoreB - scoreA
  const countA = a.attestationCount ?? 0
  const countB = b.attestationCount ?? 0
  if (countA !== countB) return countB - countA
  return displayName(a).localeCompare(displayName(b))
}
