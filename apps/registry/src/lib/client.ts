import {
  type BrowseSdk,
  createBrowseSdk,
  PASEONEXTV2_ASSETHUB_GENESIS,
  PREVIEWNET_ASSETHUB_GENESIS
} from '@parity/browse-sdk'
import { getHostProvider, isChainSupported } from '@parity/product-sdk/host'
import { MAX_HONOUR_TALLY_READ_IDS, readHonourTallies } from '@parity/product-sdk-reputation'
import { paseohub, paseopeople, previewnethub, previewnetpeople } from '@polkadot-api/descriptors'
import {
  AccountId,
  createClient,
  type PolkadotClient,
  type SS58String,
  type TypedApi
} from 'polkadot-api'

import { ASSETHUB_GENESIS, DUMMY_ORIGIN, NETWORK } from './config'

/** Generated Asset Hub bindings, keyed by genesis. */
export const ASSETHUB_DESCRIPTOR_BY_GENESIS = {
  [PASEONEXTV2_ASSETHUB_GENESIS]: paseohub,
  [PREVIEWNET_ASSETHUB_GENESIS]: previewnethub
} as const

const descriptor = (ASSETHUB_DESCRIPTOR_BY_GENESIS[ASSETHUB_GENESIS] ?? paseohub) as typeof paseohub

export type PaseoHubApi = TypedApi<typeof paseohub>

async function networkSupported(): Promise<boolean> {
  const result = await isChainSupported(ASSETHUB_GENESIS)
  return result.ok ? result.value : false
}

// Async singleton
let sdkPromise: Promise<BrowseSdk> | null = null

export function ensureBrowseSdk(): Promise<BrowseSdk> {
  if (!sdkPromise) {
    console.warn(
      'debug network connection',
      JSON.stringify({ event: 'ensureBrowseSdk:creating', genesis: ASSETHUB_GENESIS })
    )
    sdkPromise = (async () => {
      const supported = await networkSupported()
      console.warn(
        'debug network connection',
        JSON.stringify({ event: 'ensureBrowseSdk:networkSupported', supported })
      )
      if (!supported) {
        throw new Error(`Host does not support network ${ASSETHUB_GENESIS}`)
      }
      const provider = await getHostProvider(ASSETHUB_GENESIS)
      if (!provider) {
        throw new Error(`Host provider unavailable for network ${ASSETHUB_GENESIS}`)
      }
      const sdk = createBrowseSdk(NETWORK, provider)
      console.warn('debug network connection', JSON.stringify({ event: 'ensureBrowseSdk:created' }))
      return sdk
    })().catch((err) => {
      console.warn(
        'debug network connection',
        JSON.stringify({ event: 'ensureBrowseSdk:failed', err: String(err) })
      )
      sdkPromise = null
      throw err
    })
  } else {
    console.warn('debug network connection', JSON.stringify({ event: 'ensureBrowseSdk:reuse' }))
  }
  return sdkPromise
}

// A reset destroys the shared client, which disjoints every in-flight operation
// on it.
let pendingWrites = 0
let resetRequested = false

/** Bracket a network request so a concurrent reset is deferred, not applied under it. */
export function startTransaction(): void {
  pendingWrites += 1
  console.warn(
    'debug network connection',
    JSON.stringify({ event: 'startTransaction', pendingWrites })
  )
}

export function endTransaction(): void {
  pendingWrites = Math.max(0, pendingWrites - 1)
  console.warn(
    'debug network connection',
    JSON.stringify({ event: 'endTransaction', pendingWrites, resetRequested })
  )
  if (pendingWrites === 0 && resetRequested) {
    resetRequested = false
    resetBrowseSdk()
  }
}

/**
 * Drop the cached SDK and destroy the old client. Destroying propagates the
 * disconnect through the host bridge so the host deletes its chain-connection
 * entry. Otherwise it reuses a stale, post-background/foreground connection
 * that never recovers. Deferred while a chain write is in flight unless
 * `force` is set — foreground and hard-failure paths know the socket is dead
 * so preserving the in-flight write is pointless.
 */
export function resetBrowseSdk(force: boolean = false): void {
  console.warn(
    'debug network connection',
    JSON.stringify({
      event: 'resetBrowseSdk:called',
      pendingWrites,
      hasSdk: !!sdkPromise,
      resetRequested
    })
  )
  if (pendingWrites > 0 && !force) {
    resetRequested = true
    console.warn('debug network connection', JSON.stringify({ event: 'resetBrowseSdk:deferred' }))
    return
  }
  if (pendingWrites > 0) {
    pendingWrites = 0
  }
  resetRequested = false
  const stale = sdkPromise
  sdkPromise = null
  if (!stale) {
    console.warn(
      'debug network connection',
      JSON.stringify({ event: 'resetBrowseSdk:nothingToDestroy' })
    )
    return
  }
  console.warn('debug network connection', JSON.stringify({ event: 'resetBrowseSdk:destroying' }))
  void stale
    .then((sdk) => {
      try {
        sdk.destroy()
        console.warn(
          'debug network connection',
          JSON.stringify({ event: 'resetBrowseSdk:destroyed' })
        )
      } catch (err) {
        // papi throws synchronously if a chainHead follow is still active
        console.warn(
          'debug network connection',
          JSON.stringify({ event: 'resetBrowseSdk:destroyThrew', err: String(err) })
        )
      }
    })
    .catch(() => {})
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(`RPC timeout after ${ms}ms: ${label}`)), ms)
    promise.then(
      (value) => {
        clearTimeout(id)
        resolve(value)
      },
      (err) => {
        clearTimeout(id)
        reject(err)
      }
    )
  })
}

export const ensureClient = async (): Promise<PolkadotClient> =>
  (await ensureBrowseSdk()).getClient()

export const ensureApi = async (): Promise<PaseoHubApi> =>
  (await ensureBrowseSdk()).getClient().getTypedApi(descriptor)

// Host rate limiter is 20 req/s with a 100-slot queue; each ReviveApi.call
// fans out to ~3 papi ops (pin + call + unpin), and other host apps share the
// queue. Pace browse at ~2.5 aggregate3/s to leave a wide margin.
const MIN_RPC_INTERVAL_MS = 400
let lastRpcAt = 0
let rpcGateChain: Promise<void> = Promise.resolve()

function rpcGate(): Promise<void> {
  rpcGateChain = rpcGateChain.then(async () => {
    const wait = Math.max(0, lastRpcAt + MIN_RPC_INTERVAL_MS - performance.now())
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    lastRpcAt = performance.now()
  })
  return rpcGateChain
}

export async function lookupOriginalAccount(h160: string): Promise<string | null> {
  const api = await ensureApi()
  await rpcGate()
  try {
    const h160Hex = (h160.startsWith('0x') ? h160 : `0x${h160}`) as `0x${string}`
    const mapped = await api.query.Revive.OriginalAccount.getValue(h160Hex)
    return mapped?.toString?.() ?? null
  } catch {
    return null
  }
}

export async function reviveCall(
  contractAddress: string,
  encodedData: `0x${string}`,
  origin: string = DUMMY_ORIGIN,
  _providedApi?: PaseoHubApi
): Promise<`0x${string}`> {
  void _providedApi
  // A dry-run contract read is sub-second when healthy. If it doesn't return in
  // RPC_TIMEOUT_MS the underlying request was almost certainly orphaned by a
  // socket swap.
  const RPC_TIMEOUT_MS = 8_000
  const attempt = async () => {
    const sdk = await ensureBrowseSdk()
    await rpcGate()
    console.warn(
      'debug network connection',
      JSON.stringify({ event: 'reviveCall:attempt', contractAddress })
    )
    return withTimeout(
      sdk.reviveCall(contractAddress as `0x${string}`, encodedData, origin),
      RPC_TIMEOUT_MS,
      contractAddress
    )
  }
  try {
    return await attempt()
  } catch (err) {
    console.warn(
      'debug network connection',
      JSON.stringify({ event: 'reviveCall:failed', contractAddress, err: String(err) })
    )
    resetBrowseSdk(true)
    return attempt()
  }
}

/** Generated People chain bindings, keyed by the Asset Hub genesis they pair with. */
export const PEOPLE_DESCRIPTOR_BY_ASSETHUB = {
  [PREVIEWNET_ASSETHUB_GENESIS]: previewnetpeople,
  [PASEONEXTV2_ASSETHUB_GENESIS]: paseopeople
} as const

type PeopleApi = TypedApi<typeof previewnetpeople>

let peoplePromise: Promise<PeopleApi> | null = null
// The client behind the typed api, for the reads its descriptor cannot type.
let peopleClient: PolkadotClient | null = null

export function ensurePeopleApi(): Promise<PeopleApi> {
  if (!peoplePromise) {
    console.warn('debug network connection', JSON.stringify({ event: 'ensurePeopleApi:creating' }))
    peoplePromise = (async () => {
      const genesis = NETWORK.PEOPLE_GENESIS
      const descriptor =
        PEOPLE_DESCRIPTOR_BY_ASSETHUB[
          ASSETHUB_GENESIS as keyof typeof PEOPLE_DESCRIPTOR_BY_ASSETHUB
        ]
      console.warn(
        'debug network connection',
        JSON.stringify({
          event: 'ensurePeopleApi:config',
          genesis,
          hasDescriptor: !!descriptor,
          assethub: ASSETHUB_GENESIS
        })
      )
      if (!genesis || !descriptor) {
        throw new Error(`No People chain configured for network ${ASSETHUB_GENESIS}`)
      }
      const provider = await getHostProvider(genesis)
      if (!provider) {
        throw new Error(`Host provider unavailable for People chain ${genesis}`)
      }
      const client = createClient(provider)
      peopleClient = client
      console.warn('debug network connection', JSON.stringify({ event: 'ensurePeopleApi:created' }))
      return client.getTypedApi(descriptor) as PeopleApi
    })().catch((err) => {
      console.warn(
        'debug network connection',
        JSON.stringify({ event: 'ensurePeopleApi:failed', err: String(err) })
      )
      peoplePromise = null
      peopleClient = null
      throw err
    })
  } else {
    console.warn('debug network connection', JSON.stringify({ event: 'ensurePeopleApi:reuse' }))
  }
  return peoplePromise
}

/** The finalized People block a batch of Honour reads comes from. */
export interface HonourSnapshot {
  hash: `0x${string}`
  number: number
}

/** Honour of many subjects, lined up with the subjects asked for. */
export interface HonourReads {
  /** The block every value was read at, `null` when no subject was asked for. */
  at: HonourSnapshot | null
  /** Net score, `undefined` for a subject at the pallet's default of -1. */
  tallies: (number | undefined)[]
}

/**
 * Read the Honour of many subjects at one block, the finalized one unless
 * `block` names another.
 *
 * The scores come through the reader of product-sdk, one People chain request
 * per {@link MAX_HONOUR_TALLY_READ_IDS} subjects. A read that fails fails the
 * whole read, so the caller keeps the Honour it has.
 */
export async function readHonour(
  subjects: readonly `0x${string}`[],
  block?: HonourSnapshot
): Promise<HonourReads> {
  if (subjects.length === 0) return { at: null, tallies: [] }
  const api = await ensurePeopleApi()
  const client = peopleClient
  if (!client) throw new Error('People chain client went away')
  const { hash, number } = block ?? (await client.getFinalizedBlock())
  const at = { blockHash: hash, blockNumber: number }
  const chain = { individuality: api, raw: { individuality: client } }
  const pages: `0x${string}`[][] = []
  for (let start = 0; start < subjects.length; start += MAX_HONOUR_TALLY_READ_IDS) {
    pages.push(subjects.slice(start, start + MAX_HONOUR_TALLY_READ_IDS))
  }
  const tallies = await Promise.all(
    pages.map(async (page) => {
      const read = await readHonourTallies(chain, page, { at })
      if (!read.ok) throw read.error
      return read.value
    })
  )
  return {
    at: { hash: hash as `0x${string}`, number },
    tallies: tallies.flat().map(({ score, hasStoredTally }) => (hasStoredTally ? score : undefined))
  }
}

/** The People chain block before `hash`, from its header. */
export async function peopleBlockParent(hash: `0x${string}`): Promise<HonourSnapshot> {
  await ensurePeopleApi()
  const client = peopleClient
  if (!client) throw new Error('People chain client went away')
  const header = await client.getBlockHeader(hash)
  return { hash: header.parentHash as `0x${string}`, number: header.number - 1 }
}

/**
 * Call `onBlock` with the People chain best block whenever a new best block is
 * seen, until the returned function is called.
 *
 * The observable replays the latest known blocks on subscribe, and only its
 * first element is the best block; the others are ancestors down to the
 * finalized one. A block seen already is skipped.
 */
export async function subscribePeopleBestBlocks(
  onBlock: (best: HonourSnapshot) => void
): Promise<() => void> {
  await ensurePeopleApi()
  const client = peopleClient
  if (!client) throw new Error('People chain client went away')
  let lastHash: string | undefined
  const subscription = client.bestBlocks$.subscribe({
    next: (blocks) => {
      const best = blocks[0]
      if (!best || best.hash === lastHash) return
      lastHash = best.hash
      onBlock({ hash: best.hash as `0x${string}`, number: best.number })
    },
    error: (err) => {
      console.warn(
        'debug network connection',
        JSON.stringify({ event: 'subscribePeopleBestBlocks:failed', err: String(err) })
      )
    }
  })
  return () => subscription.unsubscribe()
}

/**
 * Resolve a bare DotNS username to the 32-byte
 * public key of its owning root account, or `null` when the username owns no
 * account.
 */
export async function resolveUsernameOwner(username: string): Promise<Uint8Array | null> {
  console.warn(
    'debug network connection',
    JSON.stringify({ event: 'resolveUsernameOwner:start', username })
  )
  const api = await ensurePeopleApi()
  console.warn(
    'debug network connection',
    JSON.stringify({ event: 'resolveUsernameOwner:querying' })
  )
  const owner = await api.query.Resources.UsernameOwnerOf.getValue(
    new TextEncoder().encode(username)
  )
  console.warn(
    'debug network connection',
    JSON.stringify({ event: 'resolveUsernameOwner:returned', owner: owner ?? null })
  )
  if (!owner) return null
  return AccountId().enc(owner as SS58String)
}
