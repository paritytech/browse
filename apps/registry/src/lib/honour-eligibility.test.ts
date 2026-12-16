import { describe, expect, test } from 'bun:test'

import { inPeopleRing, type ListedRingKey } from './honour-eligibility'

const GENESIS = '0x4a2b5b737de1da59e209b0000a876ec2fa20035dc34fd292a848da32d255ad48'
const PEOPLE = '0x706f703a706f6c6b61646f742e6e6574776f726b2f70656f706c652020202020'
const LITE = '0x706f703a706f6c6b61646f742e6e6574776f726b2f70656f706c652d6c697465'

const key = (chainId: string, collection: string): ListedRingKey => ({
  rings: [{ chainId, junctions: [{ tag: 'CollectionId', value: collection }] }]
})

describe('honour eligibility works', () => {
  test('accepts a key declaring the full-person People ring', () => {
    expect(inPeopleRing([key(GENESIS, PEOPLE)], GENESIS)).toHaveLength(1)
  })

  test('rejects a key only in the Lite ring or another chain', () => {
    expect(inPeopleRing([key(GENESIS, LITE)], GENESIS)).toHaveLength(0)
    expect(inPeopleRing([key('0x' + 'ab'.repeat(32), PEOPLE)], GENESIS)).toHaveLength(0)
  })

  test('accepts a key carrying an extra PalletInstance junction and mixed case', () => {
    const withPallet: ListedRingKey = {
      rings: [
        {
          chainId: GENESIS.toUpperCase().replace('0X', '0x'),
          junctions: [
            { tag: 'PalletInstance', value: 41 },
            { tag: 'CollectionId', value: PEOPLE.toUpperCase().replace('0X', '0x') }
          ]
        }
      ]
    }
    expect(inPeopleRing([withPallet], GENESIS)).toHaveLength(1)
  })
})
