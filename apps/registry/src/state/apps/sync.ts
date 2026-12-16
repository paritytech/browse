/**
 * Orchestrates apps discovery, hydration, and persistence.
 *
 * Owns chunking, TTL refresh, mid-batch persistence, and progress reporting.
 * Sits between `./remote` and `./queries` (React Query).
 */

import { type HonourByLabel, type HonourOfApp, newestHonour, resolveHonour } from './honour'
import { resolveIdentityH160 } from './identity'
import {
  HYDRATE_CHUNK_SIZE,
  hydrateLabelChunk,
  readPublishedLabelhashes,
  resolveLabels
} from './remote'
import { type AppEntry, labelToApp } from './types'
import { createOrUpdateLabels, type LabelEntry } from '../../db/labels'
import { HONOUR_FIXTURE_LABELS } from '../../lib/config'
import { hiddenLog } from '../../lib/debug'
import { knownCertificateAuthorities } from '../certificate-authorities/queries'
import type { CertificateAuthority } from '../certificate-authorities/types'

const METADATA_TTL_MS = 60 * 1000

/**
 * The published set could not be read.
 *
 * The cause may be the network or the host. It is thrown rather than answered
 * with the cached labels, so an empty cache never reads as an empty registry.
 */
export class PublishedSetUnreadableError extends Error {}

/**
 * Collapse a label cache into the live {@link AppEntry} list for the All tab,
 * with `fixtureLabels` shown while the catalog has no app.
 */
export function materialize(
  labels: Map<string, LabelEntry>,
  fixtureLabels: ReadonlySet<string> = HONOUR_FIXTURE_LABELS
): AppEntry[] {
  // A fixture label stands in for an app on a network with none: it shows,
  // listed or not and with content or not, only while no listed label has content.
  const catalogEmpty = ![...labels.values()].some(
    (metadata) => metadata.contentHash && metadata.published !== false
  )
  const apps: AppEntry[] = []
  for (const metadata of labels.values()) {
    const fixture = catalogEmpty && fixtureLabels.has(metadata.label)
    if (!fixture && (!metadata.contentHash || metadata.published === false)) continue
    apps.push(labelToApp(metadata))
  }
  return apps
}

/**
 * Hydrate `batch` labels in chunks of {@link HYDRATE_CHUNK_SIZE}, fanning out
 * progress and persistence per chunk.
 *
 * The first-chunk persist exists so cards-on-screen are durably backed within
 * seconds rather than at the end of a long batch.
 */
async function flushLabelBatch(
  labels: Map<string, LabelEntry>,
  batch: string[],
  identityH160: `0x${string}` | null,
  authorities: CertificateAuthority[],
  listedNames: ReadonlySet<string>,
  onProgress?: (apps: AppEntry[]) => void
): Promise<void> {
  for (let i = 0; i < batch.length; i += HYDRATE_CHUNK_SIZE) {
    const chunk = batch.slice(i, i + HYDRATE_CHUNK_SIZE)
    const entries = await hydrateLabelChunk(chunk, identityH160, authorities)
    // `published` is derived from the current Publisher set, not from hydration:
    // bookmarked labels are refreshed too but stay out of the All list.
    for (const entry of entries) {
      const cached = labels.get(entry.label)
      labels.set(entry.label, {
        ...entry,
        // A refresh that could not read the manifest carries no name or icon.
        // Keeping what the cache holds leaves the card as the user last saw it,
        // rather than falling back to the bare domain.
        name: entry.name ?? cached?.name ?? null,
        description: entry.name === null && cached ? cached.description : entry.description,
        iconCid: entry.iconCid ?? cached?.iconCid ?? null,
        // Hydration never reads Honour. It comes from its own batch and would
        // be dropped here on every refresh.
        honour: cached?.honour,
        published: listedNames.has(entry.label)
      })
    }
    applyNewestHonour(labels)
    onProgress?.(materialize(labels))

    // Persist after the first chunk so cards-on-screen are durably backed
    // within seconds, not at the end of a long batch.
    if (i === 0) await createOrUpdateLabels([...labels.values()])
  }
  // Final persist captures all labels resolved across remaining chunks.
  applyNewestHonour(labels)
  await createOrUpdateLabels([...labels.values()])
}

const sameHonour = (entry: LabelEntry, honour: HonourOfApp | undefined) =>
  entry.honour === honour?.net

/** Write fresh Honour onto the published labels, reporting whether any changed. */
function applyHonour(
  labels: Map<string, LabelEntry>,
  publishedNames: ReadonlySet<string>,
  honour: HonourByLabel
): boolean {
  let changed = false
  for (const name of publishedNames) {
    const entry = labels.get(name)
    const fresh = honour.get(name)
    if (!entry || sameHonour(entry, fresh)) continue
    labels.set(name, { ...entry, honour: fresh?.net })
    changed = true
  }
  return changed
}

/**
 * `apps` with the newest Honour read of each label.
 *
 * The watch reads each new block while a sync persists its result, and the
 * apps of the sync then replace what that read set.
 */
export function withNewestHonour(apps: AppEntry[]): AppEntry[] {
  const newest = newestHonour()
  if (newest.size === 0) return apps
  return apps.map((app) => {
    if (!newest.has(app.label)) return app
    return { ...app, honour: newest.get(app.label)?.net }
  })
}

/**
 * Write the newest Honour read of each label onto the labels, reporting
 * whether any changed. The cache a sync starts from holds older scores.
 */
function applyNewestHonour(labels: Map<string, LabelEntry>): boolean {
  let changed = false
  for (const [name, honour] of newestHonour()) {
    const entry = labels.get(name)
    if (!entry || sameHonour(entry, honour)) continue
    labels.set(name, { ...entry, honour: honour?.net })
    changed = true
  }
  return changed
}

/**
 * Run one full sync against the Publisher.
 *
 * Reads the published set, resolves labelhashes to strings, evicts cached
 * labels no longer present, hydrates the new + TTL-stale labels, and
 * materialises the result. Progress callbacks fire after every chunk. Throws
 * {@link PublishedSetUnreadableError} when the published set cannot be read.
 */
export async function syncAllApps(
  cachedLabels: LabelEntry[],
  onProgress?: (apps: AppEntry[]) => void,
  protectedLabels: ReadonlySet<string> | null = new Set()
): Promise<AppEntry[]> {
  const t0 = performance.now()
  hiddenLog(`Starting synchronization - cache holds ${cachedLabels.length} labels`)
  const labels = new Map(cachedLabels.map((entry) => [entry.label, entry]))

  // Kicked off up front so both settle while the published set loads. The
  // identity resolution caps its own wait: it needs the host product account,
  // which can hang forever on a disconnected host, and cards must never wait
  // on it.
  const identityPromise = resolveIdentityH160()
  // Hydrate certificates for every known authority, not only the enabled ones,
  // so a badge is already cached when its authority is enabled. Trust is a
  // display filter, not a fetch gate.
  const authoritiesPromise = knownCertificateAuthorities()

  let published: `0x${string}`[]
  try {
    published = await readPublishedLabelhashes()
  } catch (err) {
    hiddenLog(`Failed to fetch published set: ${err}`, 'error')
    throw new PublishedSetUnreadableError('Published set unreadable', { cause: err })
  }

  // Resolve labelhashes to label strings (cache hit avoids the labelOf call).
  const labelByHash = await resolveLabels(published, labels)
  const listedNames = new Set<string>(labelByHash.values())
  // Fixture labels hydrate and read Honour like listed ones, while their
  // `published` stays false, so `materialize` decides when they show.
  const publishedNames = new Set<string>([...listedNames, ...HONOUR_FIXTURE_LABELS])

  // One batch for the whole published set, started now so it settles while the
  // labels hydrate. Like the identity, it caps its own wait.
  const honourPromise = resolveHonour([...publishedNames])

  // Drop cached labels no longer in the published set, except bookmarked and
  // followed ones. A null set means the bookmarks could not be read, and
  // pruning then would throw away the name and icon of a bookmarked app for good.
  if (protectedLabels) {
    for (const name of [...labels.keys()]) {
      if (!publishedNames.has(name) && !protectedLabels.has(name)) labels.delete(name)
    }
  }

  // `published` is recomputed every sync from the current Publisher set. A kept
  // bookmark that isn't published is marked false, so it shows in Bookmarks but
  // never in the All list.
  for (const [name, entry] of labels) {
    entry.published = listedNames.has(name)
  }

  // New labels we need metadata for.
  const newLabels: string[] = []
  for (const name of publishedNames) {
    if (!labels.has(name)) newLabels.push(name)
  }

  // Stale (TTL-expired) cached labels need a metadata refresh. The hydrate path re-checks contenthash to detect content that
  // went away.
  const nowMs = Date.now()
  const staleLabels: string[] = []
  for (const entry of labels.values()) {
    if (!entry.fetchedAt || nowMs - entry.fetchedAt > METADATA_TTL_MS) staleLabels.push(entry.label)
  }

  const toRefresh = [...staleLabels, ...newLabels]
  if (toRefresh.length > 0) {
    const identityH160 = await identityPromise
    const authorities = await authoritiesPromise
    if (staleLabels.length > 0) {
      hiddenLog(`Refreshing ${staleLabels.length} stale label(s) (TTL ${METADATA_TTL_MS / 1000}s)`)
    }
    if (newLabels.length > 0) {
      hiddenLog(
        `Hydrating ${newLabels.length} new label(s)${identityH160 ? ' (including your attestations)' : ''}`
      )
    }
    await flushLabelBatch(labels, toRefresh, identityH160, authorities, listedNames, onProgress)
  }

  // Cards are on screen by now, from the cache or from the progress callbacks
  // above, so Honour only fills in. An unknown result leaves the cache alone.
  const honour = await honourPromise
  const honourChanged = honour ? applyHonour(labels, publishedNames, honour) : false
  const newestChanged = applyNewestHonour(labels)
  if (honourChanged || newestChanged) {
    await createOrUpdateLabels([...labels.values()])
  }

  const apps = materialize(labels)
  hiddenLog(
    `Synchronization complete: ${apps.length} apps in ${((performance.now() - t0) / 1000).toFixed(1)}s`
  )
  return apps
}
