/**
 * IP -> country/city for the audit trail, resolved LOCALLY.
 *
 * This used to call `http://ip-api.com/json/<ip>` on every audit event: plaintext HTTP, a
 * third-party disclosure of every visitor's address, and an unauthenticated response written
 * straight into audit_log. Now the lookup runs in-process against an MMDB file, so no client
 * IP leaves the box and the audit trail no longer depends on a network call succeeding.
 *
 * The bundled database is DB-IP City Lite (CC-BY-4.0, no account required). GeoLite2-City is
 * the same MMDB format and the same reader — to switch, drop the file on the box and point
 * GEOIP_DB_PATH at it. No code change.
 *
 * Attribution: DB-IP City Lite is CC-BY-4.0 and requires visible credit to <https://db-ip.com>.
 *
 * The file is a read-only bind mount, not baked into the image (it is ~125MB). If it is
 * missing the lookup degrades to 'Unknown' rather than throwing — a geo miss must never be
 * able to fail an audit write.
 */
import { open, type CityResponse, type Reader } from 'maxmind'

interface GeoResult { country: string; city: string }

const UNKNOWN: GeoResult = { country: 'Unknown', city: '' }
const LOCAL: GeoResult = { country: 'Local', city: '' }

const DB_PATH = process.env.GEOIP_DB_PATH || '/geoip/dbip-city-lite.mmdb'

/**
 * Addresses that are ours, not the internet's. The old version tested only 127.0.0.1, ::1,
 * `192.168.` and `10.` by string prefix, which sent the Docker bridge (172.16/12) and the
 * tailnet (100.64/10) to a third party as if they were public. Both are covered here.
 */
const PRIVATE_CIDRS = [
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '100.64.0.0/10',
  '0.0.0.0/8',
]

function toUint32(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let out = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (n > 255) return null
    out = (out << 8) | n
  }
  return out >>> 0
}

function isPrivate(ip: string): boolean {
  const num = toUint32(ip)
  if (num === null) return false
  return PRIVATE_CIDRS.some(cidr => {
    const [network, bits] = cidr.split('/')
    const netNum = toUint32(network)
    if (netNum === null) return false
    const mask = (0xffffffff << (32 - Number(bits))) >>> 0
    return (num & mask) === (netNum & mask)
  })
}

// One reader for the process. `open()` mmaps the file, so this is cheap to hold and the
// per-lookup cost is a few microseconds — the old response cache existed only to stay under
// ip-api's 45 req/min and is no longer needed.
let readerPromise: Promise<Reader<CityResponse> | null> | null = null

function getReader(): Promise<Reader<CityResponse> | null> {
  if (!readerPromise) {
    readerPromise = open<CityResponse>(DB_PATH).catch((err: unknown) => {
      console.error(`[geo] MMDB unavailable at ${DB_PATH}; country/city will be Unknown:`, err)
      return null
    })
  }
  return readerPromise
}

export async function getCountryFromIP(ip: string): Promise<GeoResult> {
  if (!ip) return LOCAL
  // IPv6-mapped IPv4 (::ffff:10.0.0.1) reaches us from some proxies; unwrap before testing.
  const addr = ip.startsWith('::ffff:') ? ip.slice(7) : ip.trim()
  if (addr === '::1' || isPrivate(addr)) return LOCAL

  try {
    const reader = await getReader()
    if (!reader) return UNKNOWN
    const res = reader.get(addr)
    if (!res) return UNKNOWN
    return {
      country: res.country?.names?.en ?? res.registered_country?.names?.en ?? 'Unknown',
      city: res.city?.names?.en ?? '',
    }
  } catch {
    return UNKNOWN
  }
}
