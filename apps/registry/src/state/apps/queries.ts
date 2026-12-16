/**
 * React Query bindings for the apps subsystem.
 *
 */

import { type QueryClient, queryOptions, useQuery } from '@tanstack/react-query'

import { newestHonour } from './honour'
import { resolveIdentityH160 } from './identity'
import { hydrateLabelChunk } from './remote'
import { materialize, PublishedSetUnreadableError, syncAllApps, withHonours } from './sync'
import { type AppEntry, labelToApp } from './types'
import { readBookmarksWithRetry } from '../../db/bookmarks'
import { type LabelEntry, readLabels } from '../../db/labels'
import { ensureBrowseSdk } from '../../lib/client'
import { knownCertificateAuthorities } from '../certificate-authorities/queries'

const ALL_APPS_KEY = ['apps', 'all'] as const
const LABELS_KEY = ['labels', 'db'] as const
/** Count of Honour watch reads. A card whose press is in a block renders again on each. */
const HONOUR_READ_KEY = ['honour', 'read'] as const

/** Subscribe to the full labels DB as a Map. */
export function useLabelsStorage() {
  return useQuery<Map<string, LabelEntry>>({
    queryKey: LABELS_KEY,
    queryFn: async () => new Map((await readLabels()).map((entry) => [entry.label, entry])),
    staleTime: Infinity
  })
}

export { ALL_APPS_KEY, HONOUR_READ_KEY, LABELS_KEY }

/** Read the labels blob from the host bridge once per session and materialise it. */
let initialDiskLoad: Promise<AppEntry[]> | null = null

function loadInitialApps(): Promise<AppEntry[]> {
  if (!initialDiskLoad) {
    initialDiskLoad = readLabels().then((entries) =>
      materialize(new Map(entries.map((entry) => [entry.label, entry])))
    )
  }
  return initialDiskLoad
}

export function getAllAppsOptions(queryClient: QueryClient) {
  const pendingLabels = (): Set<string> => {
    const labels = new Set<string>()
    for (const mutation of queryClient.getMutationCache().findAll({ status: 'pending' })) {
      const variables = mutation.state.variables
      if (typeof variables === 'string') labels.add(variables)
    }
    return labels
  }
  const merge = (prev: AppEntry[] | undefined, fresh: AppEntry[]): AppEntry[] => {
    const pending = pendingLabels()
    if (!prev || pending.size === 0) return fresh
    const prevByLabel = new Map(prev.map((app) => [app.label, app]))
    return fresh.map((next) =>
      pending.has(next.label) ? (prevByLabel.get(next.label) ?? next) : next
    )
  }
  return queryOptions<AppEntry[]>({
    queryKey: ALL_APPS_KEY,
    queryFn: async () => {
      // Probe network reachability up front
      await ensureBrowseSdk()
      const cachedLabels = await readLabels()
      // Bookmarked labels are kept through the sync prune even when unpublished,
      // so their cached name/icon survives for the Bookmarks tab. A store that
      // will not answer leaves the set unknown, and the prune is skipped.
      const protectedLabels = await readBookmarksWithRetry()
        .then((labels) => new Set(labels))
        .catch(() => null)
      const finalApps = await syncAllApps(
        cachedLabels,
        (progressApps) => {
          queryClient.setQueryData<AppEntry[]>(ALL_APPS_KEY, (prev) => merge(prev, progressApps))
        },
        protectedLabels
      )
      // Sync has rewritten the labels DB.
      await queryClient.invalidateQueries({ queryKey: LABELS_KEY })
      // A block read during those writes is newer than the apps of the sync.
      return merge(
        queryClient.getQueryData<AppEntry[]>(ALL_APPS_KEY),
        withHonours(finalApps, newestHonour())
      )
    },
    staleTime: 5 * 60_000,
    // A failure here is usually a stale chain connection after a long
    // background/foreground. Retry with backoff so it self-heals before
    // surfacing the toast. An unreadable published set is not retried: every
    // read behind it already rebuilt the SDK and tried again, so another round
    // only doubles the wait before the user is told.
    retry: (failureCount, error) =>
      !(error instanceof PublishedSetUnreadableError) && failureCount < 1,
    retryDelay: (attempt) => Math.min(2000 * 2 ** attempt, 8000)
  })
}

export function useGetAllApps(queryClient: QueryClient) {
  return useQuery(getAllAppsOptions(queryClient))
}

export async function prefetchAllApps(queryClient: QueryClient) {
  const cached = await loadInitialApps()
  if (cached.length > 0) {
    // updatedAt: 0 marks the cached data as stale so useQuery will trigger a
    // background refetch (the actual network sync) when a subscriber mounts.
    queryClient.setQueryData<AppEntry[]>(ALL_APPS_KEY, cached, { updatedAt: 0 })
  }
}

/**
 * Resolve a single label to an {@link AppEntry} with live state.
 */
async function resolveLabel(name: string): Promise<AppEntry | null> {
  const [identityH160, authorities] = await Promise.all([
    resolveIdentityH160(),
    knownCertificateAuthorities()
  ])
  const [entry] = await hydrateLabelChunk([name], identityH160, authorities)
  if (!entry?.contentHash) return null

  return labelToApp(entry)
}
/**
 * Ceiling on one address lookup, above what the lookup actually costs.
 *
 * It is a backstop against a hung socket, not a latency budget, so it has to sit
 * clear of a healthy resolve. Measured cold against previewnet through the host, a
 * first resolve lands at 8 to 9 seconds: it spends three round trips on the
 * identity, the authorities, and a two-pass hydrate, and each one queues behind the
 * client rate gate. Anything under that resolves every uncached address to null and
 * leaves a real product looking like an empty placeholder.
 */
const LABEL_RESOLVE_TIMEOUT_MS = 15_000

/**
 * Resolve one label, giving up after {@link LABEL_RESOLVE_TIMEOUT_MS}.
 *
 * The timeout rejects rather than resolving null. A null is an answer, and
 * `staleTime` would cache it, so a single slow read used to claim for a whole
 * minute that nothing is published under a name that is. Rejecting keeps it a
 * failure, which retries and never becomes the cached truth.
 */
export function useResolveLabel(label: string, enabled: boolean) {
  return useQuery<AppEntry | null>({
    queryKey: ['resolveLabel', label],
    queryFn: () =>
      Promise.race([
        resolveLabel(label),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`resolve timed out: ${label}`)),
            LABEL_RESOLVE_TIMEOUT_MS
          )
        )
      ]),
    enabled: enabled && label.length > 0,
    retry: 2,
    staleTime: 60_000
  })
}
