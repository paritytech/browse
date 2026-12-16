/**
 * Whether the signed-in user can vote, checked without prompting.
 *
 * Honour votes need a full-person key in the People ring. The host lists the
 * personhood product's ring-VRF keys on request, and a key the host says sits
 * in the People ring is checked on chain: the listing carries every declared
 * ring, not whether the key is included, so `Members.Members` decides.
 *
 * Listing needs no sheet, but the host only answers for a product the
 * personhood product grants `context`, and an older host may lack the call or
 * withhold the public key; anything that does not answer for certain is
 * `unknown`, so the vote button stays enabled and the host decides on press.
 */

import { getAccountsProvider } from '@parity/product-sdk/host'
import { peopleRing, ringCollectionId } from '@parity/product-sdk/individuality'
import { toHex } from '@polkadot-api/utils'

import { ensurePeopleApi } from './client'
import { NETWORK } from './config'

/** What the check could tell about the signed-in user. */
export type HonourEligibility = 'eligible' | 'not-eligible' | 'unknown'

/** The product that owns the personhood ring-VRF keys on this network, e.g. `peopl.paseo`. */
export const PERSONHOOD_PRODUCT = `peopl.${NETWORK.TLD}`

/** A registered ring-VRF key as the accounts provider reports it. */
export interface ListedRingKey {
  publicKey?: Uint8Array
  rings: readonly {
    chainId: string
    junctions: readonly (
      | { tag: 'CollectionId'; value: string }
      | { tag: 'PalletInstance'; value: number }
    )[]
  }[]
}

/** Whether a listed key declares the full-person People ring on `genesis`. */
export function inPeopleRing(
  keys: readonly ListedRingKey[],
  genesis: `0x${string}`
): ListedRingKey[] {
  const people = peopleRing(genesis)
  const chainId = people.chainId.toLowerCase()
  const collection = people.junctions.find((j) => j.tag === 'CollectionId')?.value.toLowerCase()
  return keys.filter((key) =>
    key.rings.some(
      (ring) =>
        ring.chainId.toLowerCase() === chainId &&
        ring.junctions.some((j) => j.tag === 'CollectionId' && j.value.toLowerCase() === collection)
    )
  )
}

/** Whether `Members.Members` on People says `publicKey` is included in the People ring. */
export async function isIncludedPerson(publicKey: Uint8Array): Promise<boolean | null> {
  const api = await ensurePeopleApi()
  const collection = toHex(ringCollectionId('people'))
  const member = toHex(publicKey)
  const value = await api.query.Members.Members.getValue(collection, member)
  if (!value) return false
  return value.type === 'Included'
}

/**
 * Whether the signed-in user holds a full-person key, checked through the host
 * and the People chain with no sheet.
 *
 * `unknown` when not inside a host, not signed in, the host lacks the call or
 * withholds the key's public key, refuses the listing (for example no
 * `context` grant), or the network names no People chain.
 */
export async function checkHonourEligibility(): Promise<HonourEligibility> {
  const genesis = NETWORK.PEOPLE_GENESIS
  if (!genesis) return 'unknown'
  const provider = await getAccountsProvider()
  if (!provider) return 'unknown'
  const keys = await provider
    .listRingVrfKeys(PERSONHOOD_PRODUCT, 'PublicKey')
    .match(
      (value) => value,
      () => null
    )
    .catch(() => null)
  if (!keys) return 'unknown'
  const declared = inPeopleRing(keys, genesis)
  if (declared.length === 0) return 'not-eligible'
  if (declared.every((key) => !key.publicKey)) return 'unknown'
  for (const key of declared) {
    if (!key.publicKey) continue
    const included = await isIncludedPerson(key.publicKey).catch(() => null)
    if (included === null) return 'unknown'
    if (included) return 'eligible'
  }
  return 'not-eligible'
}
