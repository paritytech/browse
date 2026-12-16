import {
  activeAttestationResolver,
  activeSchemaId,
  isKnownGenesis,
  nameWithTld,
  type NetworkGenesis,
  PASEONEXTV2_ASSETHUB_GENESIS,
  selectNetwork,
  stripTld
} from '@parity/browse-sdk'

declare const process: { env?: Record<string, string | undefined> }

// The browser bundle reads import.meta.env. Playwright fixtures read process.env.
const NETWORK_GENESIS_HASH =
  import.meta.env?.NETWORK_GENESIS_HASH ??
  process.env?.NETWORK_GENESIS_HASH ??
  PASEONEXTV2_ASSETHUB_GENESIS

if (!isKnownGenesis(NETWORK_GENESIS_HASH)) {
  throw new Error(`Unknown NETWORK_GENESIS_HASH: ${NETWORK_GENESIS_HASH}`)
}

export const ASSETHUB_GENESIS: NetworkGenesis = NETWORK_GENESIS_HASH

export const NETWORK = selectNetwork(ASSETHUB_GENESIS)
export const ACTIVE_ATTESTATION_RESOLVER = activeAttestationResolver(NETWORK)
export const ACTIVE_SCHEMA_ID = activeSchemaId(NETWORK)

/**
 * Lowercased certificate authority resolver addresses trusted by default.
 *
 * Their badges show and earn the Relevant boost until the user switches them off
 * under Relevant in the Order by popover. Read as a
 * comma-separated list from `APP_DEFAULT_CERTIFICATES`, falling back to the
 * network built-in trusted-attester resolver so the bundled authority is trusted
 * out of the box.
 */
export const DEFAULT_CERTIFICATES: string[] = (
  import.meta.env?.APP_DEFAULT_CERTIFICATES ??
  process.env?.APP_DEFAULT_CERTIFICATES ??
  NETWORK.TRUSTED_ATTESTER_RESOLVER
)
  .split(',')
  .map((address: string) => address.trim().toLowerCase())
  .filter(Boolean)

const honourFixtureLabels: string =
  import.meta.env?.APP_HONOUR_FIXTURE_LABELS ?? process.env?.APP_HONOUR_FIXTURE_LABELS ?? ''

/**
 * Bare labels shown as cards while the catalog of the network has no app.
 *
 * Local Honour vote build only: the cards exist so there is something to vote
 * on. Votes on them and their scores are real, the listing is not. A network
 * with a listed app that has content shows none of them. Set
 * `APP_HONOUR_FIXTURE_LABELS` to a comma-separated list, such as `chess,notes`.
 */
export const HONOUR_FIXTURE_LABELS: ReadonlySet<string> = new Set(
  honourFixtureLabels
    .split(',')
    .map((label: string) => label.trim())
    .filter(Boolean)
)

export const DRY_RUN_WEIGHT_LIMIT = {
  ref_time: 18_446_744_073_709_551_615n,
  proof_size: 18_446_744_073_709_551_615n
}
export const DRY_RUN_STORAGE_LIMIT = 18_446_744_073_709_551_615n

export const DUMMY_ORIGIN = '5C4hrfjw9DjXZTzV3MwzrrAr9P1MLDHajjSidz9bR544LEq1'

const APP_DOTNS_DOMAIN =
  import.meta.env?.APP_DOTNS_DOMAIN ?? process.env?.APP_DOTNS_DOMAIN ?? 'browse'

export const SELF_LABEL = stripTld(APP_DOTNS_DOMAIN, NETWORK.TLD)

/**
 * Pins the domain suggestions to one snapshot instead of the current one.
 *
 * Snapshot CIDs rotate daily, so a baked value goes stale. Leave it unset and
 * the client reads the current CID from the `snapshot.domains` text record on
 * the name this deployment lives at. The e2e suite sets it to a fixture.
 */
export const DOMAINS_SNAPSHOT_CID =
  import.meta.env?.APP_DOMAINS_SNAPSHOT_CID ?? process.env?.APP_DOMAINS_SNAPSHOT_CID ?? undefined

/**
 * Pins the username suggestions to one snapshot, the counterpart to
 * {@link DOMAINS_SNAPSHOT_CID}. Unset reads the `snapshot.usernames` record.
 */
export const USERNAMES_SNAPSHOT_CID =
  import.meta.env?.APP_USERNAMES_SNAPSHOT_CID ??
  process.env?.APP_USERNAMES_SNAPSHOT_CID ??
  undefined

/**
 * Product identity presented on localhost, where the
 * real product account is not provisionable. The e2e host maps this same id to
 * a funded account, so keep the two in sync.
 */
export const LOCALHOST_SELF_DOTNS = nameWithTld(`${SELF_LABEL}-beta00`, NETWORK.TLD)

/**
 * The identifier we present to the host when deriving the product account and
 * signing transactions.
 */
function resolveSelfDotns(): string {
  const fallback = nameWithTld(SELF_LABEL, NETWORK.TLD)
  if (typeof window === 'undefined') return fallback
  const hostname = window.location.hostname.toLowerCase()
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1') {
    return LOCALHOST_SELF_DOTNS
  }
  return fallback
}

export const SELF_DOTNS = resolveSelfDotns()

/**
 * How long to wait for the host to fund the product account with PGAS after a
 * SmartContractAllowance grant before giving up.
 *
 * Overridable via `APP_PGAS_FUNDING_TIMEOUT`.
 *
 * The e2e suite sets it low so the unfundable path
 * fails fast instead of hanging on the full wait.
 */
export const PGAS_FUNDING_TIMEOUT = Number(
  import.meta.env?.APP_PGAS_FUNDING_TIMEOUT ?? process.env?.APP_PGAS_FUNDING_TIMEOUT ?? 30_000
)
