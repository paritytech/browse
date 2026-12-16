/**
 * The Honour subject of a product: what a vote names and what its score is kept under.
 *
 * A product is a `DotNs` subject, named by its full dotNS name under the TLD of
 * the network, such as `chess.testnet`. Its id is the one product-sdk computes,
 * `blake2_256("honour/subject/dotns:" ++ name)`. The host reads a name under the
 * TLD of its stack, which is the TLD of the network, so it votes on the id
 * Browse reads.
 */

import { nameWithTld } from '@parity/browse-sdk'
import { honourSubjectId } from '@parity/product-sdk-reputation'
import { asProductId, type HonourSubject } from '@parity/truapi'

import { NETWORK } from './config'

/** The 32-byte id Honour keeps a subject's score under, as hex. */
export type SubjectId = `0x${string}`

// Every sort asks for the whole catalog again, so each label hashes once.
const ids = new Map<string, SubjectId>()

/**
 * The subject a vote on a product names, from its bare label.
 *
 * DotNS labels are lower-case already, so the name is in the form the host
 * normalizes it to and hashes.
 */
export function honourSubjectOf(label: string): HonourSubject {
  return { tag: 'DotNs', value: asProductId(nameWithTld(label, NETWORK.TLD)) }
}

/** The id Honour keeps a published product's score under, from its bare label. */
export function honourSubject(label: string): SubjectId {
  let id = ids.get(label)
  if (!id) {
    const hashed = honourSubjectId(honourSubjectOf(label))
    if (!hashed.ok) throw hashed.error
    id = hashed.value
    ids.set(label, id)
  }
  return id
}
