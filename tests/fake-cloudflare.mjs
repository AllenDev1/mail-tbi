// A small in-memory stand-in for the Cloudflare DNS API (v4), for the dev stack
// and tests/e2e.ts. It implements only what the backend uses: list zones, list,
// create, update and delete DNS records, with Cloudflare's response envelope,
// pagination, auth errors and duplicate/CNAME-conflict rules.
//
//   node tests/fake-cloudflare.mjs            (port 8787)
//   GET  /__state   every record, for assertions
//   POST /__reset   back to the seed below
//   POST /__zone    {"name": "x.test"} adds an empty zone
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const TOKEN = process.env.FAKE_CF_TOKEN ?? 'dev-fake-cloudflare-token'
const PORT = Number(process.env.PORT ?? 8787)

// Mirrors the real account: Zoho MX and SPF on the main domain, the website on
// Netlify, a few more domains, some without any mail yet.
function seed() {
  const z = (name, records) => ({ id: randomUUID().replaceAll('-', ''), name, status: 'active', records: records.map(rec) })
  const zoho = [
    { type: 'MX', name: '@', content: 'mx.zoho.com', priority: 10 },
    { type: 'MX', name: '@', content: 'mx2.zoho.com', priority: 20 },
    { type: 'MX', name: '@', content: 'mx3.zoho.com', priority: 50 },
  ]
  const zones = [
    z('tbi.test', [
      ...zoho,
      { type: 'TXT', name: '@', content: '"v=spf1 include:zohomail.com include:_spf.google.com ~all"' },
      { type: 'TXT', name: 'zmail._domainkey', content: 'v=DKIM1; k=rsa; p=ZOHOKEY' },
      { type: 'TXT', name: '@', content: 'google-site-verification=abc123' },
      { type: 'A', name: '@', content: '75.2.60.5', proxied: true },
      { type: 'CNAME', name: 'www', content: 'apex-loadbalancer.netlify.com', proxied: true },
      { type: 'A', name: 'mail', content: '203.0.113.10' },
    ]),
    z('nepaler.test', [...zoho, { type: 'TXT', name: '@', content: 'v=spf1 include:zohomail.com ~all' }]),
    z('nepedu.test', [{ type: 'A', name: '@', content: '203.0.113.20', proxied: true }]),
    z('jestha.test', [...zoho]),
    z('pixery.test', []),
  ]
  for (const zone of zones) for (const r of zone.records) r.name = full(r.name, zone.name)
  return zones
}

function full(name, zone) {
  return name === '@' ? zone : name.endsWith(zone) ? name : `${name}.${zone}`
}

function rec(r) {
  const out = { id: randomUUID().replaceAll('-', ''), ttl: 1, proxied: false, comment: null, ...r }
  if (r.type === 'SRV' && r.data) out.content = `${r.data.weight} ${r.data.port} ${r.data.target}`
  if (r.type === 'SRV' && r.data) out.priority = r.data.priority
  return out
}

let zones = seed()

const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
const ok = (res, result, info) => send(res, 200, { success: true, errors: [], messages: [], result, ...(info ? { result_info: info } : {}) })
const fail = (res, status, code, message) => send(res, status, { success: false, errors: [{ code, message }], messages: [], result: null })

function page(items, url) {
  const per = Number(url.searchParams.get('per_page') ?? 20)
  const p = Number(url.searchParams.get('page') ?? 1)
  const slice = items.slice((p - 1) * per, p * per)
  return [slice, { page: p, per_page: per, count: slice.length, total_count: items.length, total_pages: Math.max(1, Math.ceil(items.length / per)) }]
}

function validate(zone, r, selfId) {
  if (!r.type || !r.name) return [9000, 'type and name are required']
  if (r.type === 'MX' && (r.priority === undefined || !r.content)) return [9100, 'MX records need content and priority']
  if (r.type === 'SRV' && !r.data) return [9101, 'SRV records need data']
  if (!['MX', 'TXT', 'SRV', 'CNAME', 'A', 'AAAA'].includes(r.type)) return [9102, 'unsupported type in fake']
  const same = zone.records.filter((x) => x.id !== selfId && x.name === r.name)
  if (r.type === 'CNAME' ? same.length > 0 : same.some((x) => x.type === 'CNAME')) {
    return [81053, 'An A, AAAA, or CNAME record with that host already exists.']
  }
  const content = r.type === 'SRV' ? `${r.data.weight} ${r.data.port} ${r.data.target}` : r.content
  if (same.some((x) => x.type === r.type && x.content === content)) return [81058, 'An identical record already exists.']
  return null
}

async function body(req) {
  let s = ''
  for await (const c of req) s += c
  return s ? JSON.parse(s) : {}
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/__state') return ok(res, zones.map((z) => ({ name: z.name, records: z.records })))
  if (url.pathname === '/__reset' && req.method === 'POST') return ok(res, (zones = seed()).length)
  if (url.pathname === '/__zone' && req.method === 'POST') {
    const { name } = await body(req)
    zones.push({ id: randomUUID().replaceAll('-', ''), name, status: 'active', records: [] })
    return ok(res, name)
  }

  if (req.headers.authorization !== `Bearer ${TOKEN}`) return fail(res, 403, 10000, 'Authentication error')
  const m = url.pathname.match(/^\/client\/v4\/zones(?:\/([^/]+)\/dns_records(?:\/([^/]+))?)?$/)
  if (!m) return fail(res, 404, 7003, 'Could not route to ' + url.pathname)
  const [, zoneId, recId] = m

  if (!zoneId) {
    if (req.method !== 'GET') return fail(res, 405, 10000, 'method not allowed')
    const [items, info] = page(zones.map(({ id, name, status }) => ({ id, name, status })), url)
    return ok(res, items, info)
  }
  const zone = zones.find((z) => z.id === zoneId)
  if (!zone) return fail(res, 404, 7003, 'Could not route to zone')

  if (req.method === 'GET' && !recId) {
    const [items, info] = page(zone.records, url)
    return ok(res, items, info)
  }
  if (req.method === 'POST' && !recId) {
    const r = await body(req)
    if (r.name) r.name = full(r.name.toLowerCase(), zone.name)
    const err = validate(zone, r)
    if (err) return fail(res, 400, ...err)
    const created = rec(r)
    zone.records.push(created)
    return ok(res, created)
  }
  const i = zone.records.findIndex((x) => x.id === recId)
  if (i < 0) return fail(res, 404, 81044, 'Record does not exist.')
  if (req.method === 'PATCH') {
    const merged = { ...zone.records[i], ...(await body(req)), id: recId }
    const err = validate(zone, merged, recId)
    if (err) return fail(res, 400, ...err)
    zone.records[i] = rec(merged)
    zone.records[i].id = recId
    return ok(res, zone.records[i])
  }
  if (req.method === 'DELETE') {
    zone.records.splice(i, 1)
    return ok(res, { id: recId })
  }
  return fail(res, 405, 10000, 'method not allowed')
}).listen(PORT, () => console.log(`fake Cloudflare API on :${PORT}`))
