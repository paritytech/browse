import { localStorage } from '../lib/local-storage'
import type { AppCertificate } from '../state/apps/types'

const KEY = 'browse:labels'

export interface LabelEntry {
  label: string
  name: string | null
  description: string
  iconCid: string | null
  contentHash: string | null
  attestationCount: number | null
  /** Net Honour score, present only when somebody voted on the product. */
  honour?: number
  hasUserAttested: boolean
  certificates?: AppCertificate[]
  fetchedAt?: number
  published?: boolean
  publishedAt?: number
}

export async function readLabels(): Promise<LabelEntry[]> {
  return (await localStorage.readJSON<LabelEntry[]>(KEY)) ?? []
}

export async function createOrUpdateLabels(labels: LabelEntry[]): Promise<void> {
  await localStorage.writeJSON(KEY, labels)
}

/** Upsert a single label without disturbing the rest of the DB. */
export async function upsertLabel(entry: LabelEntry): Promise<void> {
  const all = await readLabels()
  const idx = all.findIndex((l) => l.label === entry.label)
  if (idx === -1) {
    all.push(entry)
  } else {
    all[idx] = { ...all[idx], ...entry }
  }
  await createOrUpdateLabels(all)
}

/** Set the cached Honour of one label. An absent score clears it. */
export async function updateHonour(label: string, honour: number | undefined): Promise<void> {
  const labels = await readLabels()
  const idx = labels.findIndex((l) => l.label === label)
  if (idx === -1) return
  labels[idx] = { ...labels[idx], honour }
  await createOrUpdateLabels(labels)
}

/** Set the cached Honour of several labels in one write. */
export async function updateHonours(
  honours: ReadonlyMap<string, { net?: number } | undefined>
): Promise<void> {
  const labels = await readLabels()
  let changed = false
  for (let i = 0; i < labels.length; i++) {
    const fresh = honours.get(labels[i].label)
    if (fresh === undefined && !honours.has(labels[i].label)) continue
    if (labels[i].honour === fresh?.net) continue
    labels[i] = { ...labels[i], honour: fresh?.net }
    changed = true
  }
  if (changed) await createOrUpdateLabels(labels)
}

export async function updateAttestationCount(
  label: string,
  delta: 1 | -1,
  hasUserAttested: boolean
): Promise<void> {
  const labels = await readLabels()
  const idx = labels.findIndex((l) => l.label === label)
  if (idx === -1) return
  const current = labels[idx].attestationCount ?? 0
  labels[idx] = {
    ...labels[idx],
    attestationCount: Math.max(0, current + delta),
    hasUserAttested
  }
  await createOrUpdateLabels(labels)
}
