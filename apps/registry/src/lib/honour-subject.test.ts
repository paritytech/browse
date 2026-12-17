import { describe, expect, test } from 'bun:test'

import { blake2b } from '@noble/hashes/blake2.js'
import { honourSubjectId } from '@parity/product-sdk-reputation'
import { asProductId } from '@parity/truapi'

const { NETWORK } = await import('./config')
const { honourSubject, honourSubjectOf } = await import('./honour-subject')

const hex = (bytes: Uint8Array) =>
  `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`

describe('honour subject works', () => {
  test('names a product by its full dotNS name', () => {
    // Given
    const label = 'chess'

    // When
    const subject = honourSubjectOf(label)

    // Then
    expect(subject).toEqual({ tag: 'DotNs', value: `chess.${NETWORK.TLD}` })
  })

  test('keys a product under the dotns prefix and its full name', () => {
    // Given
    const preimage = new TextEncoder().encode(`honour/subject/dotns:chess.${NETWORK.TLD}`)

    // When
    const id = honourSubject('chess')

    // Then
    expect(id).toBe(hex(blake2b(preimage, { dkLen: 32 })) as `0x${string}`)
  })

  // The vector of the host core, from trinity-user-agents
  // rust/crates/truapi/src/runtime/honour/subject/tests.rs.
  test('hashes a name to the id the host keys it under', () => {
    // Given
    const subject = { tag: 'DotNs' as const, value: asProductId('chess.dot') }

    // When
    const id = honourSubjectId(subject)

    // Then
    expect(id).toEqual({
      ok: true,
      value: '0x4e30d167e62d6b44fb601c5cb285de76b2226a3baa138f19633dc65fb01c24f9'
    })
  })
})
