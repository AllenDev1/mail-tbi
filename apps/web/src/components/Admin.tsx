import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AdminDomain, AdminGroup, AdminUser, AuditEntry, CloudflareZones, DnsChange, DnsReport, Me, MxPreview } from '@tbi/jmap'
import { api, errorText, generatePassword, href } from '../lib'
import { Icon, type IconName } from './Icons'
import { useConfirm } from '../useConfirm'
import { Notice } from './Notice'

const TABS: { key: string; label: string; icon: IconName }[] = [
  { key: 'users', label: 'People', icon: 'users' },
  { key: 'groups', label: 'Group addresses', icon: 'group' },
  { key: 'domains', label: 'Domains', icon: 'globe' },
  { key: 'system', label: 'System & audit', icon: 'shield' },
]

export function Admin({ tab, me }: { tab: string; me: Me }) {
  if (me.twoFactorRequired) {
    return (
      <section className="admin">
        <div className="admin-body">
          <h2>Admin console</h2>
          <Notice kind="warn">
            The admin console needs two-step sign-in. <a href={href({ view: 'account', tab: 'two-step' })}>Turn it on under Account security</a>,
            or if it is already on, sign out and sign in again with your code.
          </Notice>
        </div>
      </section>
    )
  }
  return (
    <section className="admin">
      <nav className="tabs">
        {TABS.map((t) => (
          <a key={t.key} href={href({ view: 'admin', tab: t.key })} className={tab === t.key ? 'active' : ''}>
            <Icon name={t.icon} /> {t.label}
          </a>
        ))}
      </nav>
      <div className="admin-body">
        {tab === 'users' && <Users me={me} />}
        {tab === 'groups' && <Groups me={me} />}
        {tab === 'domains' && <Domains />}
        {tab === 'system' && <System />}
      </div>
    </section>
  )
}

function useLoad<T>(fn: () => Promise<T>) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const reload = useCallback(() => fn().then(setData, (e) => setError(errorText(e))), [fn])
  useEffect(() => { reload() }, [reload])
  return { data, error, setError, reload }
}

// ---------------------------------------------------------------------- people

const listUsers = () => api.users()

function Users({ me }: { me: Me }) {
  const [confirm, confirmDialog] = useConfirm()
  const { data: users, error, setError, reload } = useLoad(listUsers)
  const [creating, setCreating] = useState(false)
  const [secret, setSecret] = useState<{ who: string; password: string } | null>(null)
  const [filter, setFilter] = useState('')

  async function resetPassword(u: AdminUser) {
    const ok = await confirm({
      title: 'Reset password?', icon: 'key', confirmLabel: 'Reset password',
      body: <p>A new password is made for <b>{u.email}</b>. They're signed out everywhere and sign in again with it.</p>,
    })
    if (!ok) return
    const password = generatePassword()
    try {
      await api.updateUser(u.id, { password })
      setSecret({ who: u.email, password })
    } catch (e) { setError(errorText(e)) }
  }

  async function resetTwoFactor(u: AdminUser) {
    const ok = await confirm({
      title: 'Turn off two-step sign-in?', icon: 'shield', destructive: true, confirmLabel: 'Turn it off',
      body: <>
        <p>For <b>{u.email}</b>. Only do this once you're sure it's really them (in person or by phone), for example
          when they lost their phone and their recovery codes.</p>
        <p>They're signed out everywhere and can set it up again.</p>
      </>,
    })
    if (!ok) return
    try { await api.resetUserTwoFactor(u.id); reload() } catch (e) { setError(errorText(e)) }
  }

  async function editAliases(u: AdminUser) {
    const current = u.emails.slice(1).join(', ')
    const input = prompt(`Extra addresses for ${u.email} (any company domain), comma separated:`, current)
    if (input === null) return
    try {
      await api.updateUser(u.id, { aliases: input.split(/[\s,]+/).filter(Boolean) })
      reload()
    } catch (e) { setError(errorText(e)) }
  }

  async function toggleAdmin(u: AdminUser) {
    try { await api.updateUser(u.id, { isAdmin: !u.isAdmin }); reload() } catch (e) { setError(errorText(e)) }
  }

  async function remove(u: AdminUser) {
    const typed = prompt(`This permanently deletes ${u.email} and ALL of their mail.\nType the address to confirm:`)
    if (typed?.trim().toLowerCase() !== u.email) return
    try { await api.deleteUser(u.id); reload() } catch (e) { setError(errorText(e)) }
  }

  const shown = (users ?? []).filter((u) => !filter || (u.displayName + u.emails.join()).toLowerCase().includes(filter.toLowerCase()))

  return (
    <>
      {confirmDialog}
      <div className="admin-head">
        <h2>People <span className="muted">{users?.length ?? ''}</span></h2>
        <input className="filter" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="btn primary" onClick={() => setCreating(true)}>New account</button>
      </div>
      {error && <Notice kind="error" onDismiss={users ? () => setError('') : undefined}>{error}</Notice>}
      {secret && (
        <Notice kind="ok" onDismiss={() => setSecret(null)}>
          New password for <b>{secret.who}</b>: <code className="secret">{secret.password}</code>{' '}
          <button className="link" onClick={() => navigator.clipboard.writeText(secret.password)}>Copy</button>
          {' '}· Share it privately. It won't be shown again.
        </Notice>
      )}
      {creating && <NewUser me={me} onDone={(pw) => { setCreating(false); if (pw) setSecret(pw); reload() }} />}
      <table className="grid">
        <thead><tr><th>Name</th><th>Addresses</th><th>Storage</th><th>Role</th><th>Two-step</th><th /></tr></thead>
        <tbody>
          {shown.map((u) => (
            <tr key={u.id}>
              <td><b>{u.displayName || '—'}</b><div className="muted small">{u.email}</div></td>
              <td>{u.emails.map((e) => <div key={e} className="small">{e}</div>)}</td>
              <td className="small">{u.usedMB} MB{u.quotaMB ? ` / ${u.quotaMB} MB` : ''}</td>
              <td>{u.isAdmin ? <span className="chip">Admin</span> : <span className="muted small">Member</span>}</td>
              <td>{u.twoFactor ? <span className="chip ready">On</span> : <span className={`small ${u.isAdmin ? 'error' : 'muted'}`}>Off</span>}</td>
              <td className="actions">
                <button className="link" onClick={() => editAliases(u)}>Addresses</button>
                <button className="link" onClick={() => resetPassword(u)}>Reset password</button>
                {u.twoFactor && <button className="link" onClick={() => resetTwoFactor(u)}>Reset two-step</button>}
                {u.email !== me.login && <button className="link" onClick={() => toggleAdmin(u)}>{u.isAdmin ? 'Remove admin' : 'Make admin'}</button>}
                {u.email !== me.login && <button className="link danger" onClick={() => remove(u)}>Delete</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

function NewUser({ me, onDone }: { me: Me; onDone: (pw?: { who: string; password: string }) => void }) {
  const [displayName, setDisplayName] = useState('')
  const [local, setLocal] = useState('')
  const [domain, setDomain] = useState(me.domains[0] ?? '')
  const [aliases, setAliases] = useState('')
  const [quota, setQuota] = useState('10240')
  const [isAdmin, setIsAdmin] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    const email = `${local.trim().toLowerCase()}@${domain}`
    const password = generatePassword()
    try {
      await api.createUser({
        email, displayName, password, isAdmin,
        aliases: aliases.split(/[\s,]+/).filter(Boolean),
        quotaMB: Number(quota) || undefined,
      })
      onDone({ who: email, password })
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      <h3>New account</h3>
      <label>Full name<input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></label>
      <label>Primary address
        <span className="addr">
          <input required value={local} onChange={(e) => setLocal(e.target.value)} placeholder="first.last" />
          <span>@</span>
          <select value={domain} onChange={(e) => setDomain(e.target.value)}>
            {me.domains.map((d) => <option key={d}>{d}</option>)}
          </select>
        </span>
      </label>
      <label>Extra addresses <small className="muted">optional, on any company domain, comma separated</small>
        <input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder={`e.g. ${local || 'name'}@${me.domains[1] ?? 'other-domain.com'}`} />
      </label>
      <label>Storage limit (MB)<input type="number" min={0} value={quota} onChange={(e) => setQuota(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={isAdmin} onChange={(e) => setIsAdmin(e.target.checked)} /> Administrator</label>
      <p className="muted small">A strong password is generated and shown once after creation.</p>
      {error && <Notice kind="error" onDismiss={() => setError('')}>{error}</Notice>}
      <div className="row-btns">
        <button className="btn primary" disabled={busy}>Create</button>
        <button type="button" className="btn ghost" onClick={() => onDone()}>Cancel</button>
      </div>
    </form>
  )
}

// -------------------------------------------------------------------- groups

const listGroups = () => api.groups()

function Groups({ me }: { me: Me }) {
  const [confirm, confirmDialog] = useConfirm()
  const { data: groups, error, setError, reload } = useLoad(listGroups)
  const [local, setLocal] = useState('')
  const [domain, setDomain] = useState(me.domains[0] ?? '')
  const [title, setTitle] = useState('')
  const [members, setMembers] = useState('')

  async function create(e: FormEvent) {
    e.preventDefault()
    try {
      await api.createGroup({ email: `${local.trim().toLowerCase()}@${domain}`, title, members: members.split(/[\s,]+/).filter(Boolean) })
      setLocal(''); setTitle(''); setMembers('')
      reload()
    } catch (err) { setError(errorText(err)) }
  }

  async function edit(g: AdminGroup) {
    const input = prompt(`Members of ${g.email} (addresses, comma separated; outside addresses allowed):`, g.members.join(', '))
    if (input === null) return
    try { await api.updateGroup(g.id, { members: input.split(/[\s,]+/).filter(Boolean) }); reload() } catch (e) { setError(errorText(e)) }
  }

  return (
    <>
      {confirmDialog}
      <div className="admin-head"><h2>Group addresses</h2></div>
      <p className="muted">Shared addresses such as <code>info@</code> or <code>support@</code> on any company domain, delivered to several people.</p>
      {error && <Notice kind="error" onDismiss={groups ? () => setError('') : undefined}>{error}</Notice>}
      <form className="card form inline" onSubmit={create}>
        <span className="addr">
          <input required value={local} onChange={(e) => setLocal(e.target.value)} placeholder="info" />
          <span>@</span>
          <select value={domain} onChange={(e) => setDomain(e.target.value)}>{me.domains.map((d) => <option key={d}>{d}</option>)}</select>
        </span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Description" />
        <input required value={members} onChange={(e) => setMembers(e.target.value)} placeholder="Members: a@x.com, b@x.com" />
        <button className="btn primary">Add</button>
      </form>
      <table className="grid">
        <thead><tr><th>Address</th><th>Description</th><th>Members</th><th /></tr></thead>
        <tbody>
          {(groups ?? []).map((g) => (
            <tr key={g.id}>
              <td><b>{g.email}</b></td>
              <td>{g.title}</td>
              <td className="small">{g.members.join(', ') || '—'}</td>
              <td className="actions">
                <button className="link" onClick={() => edit(g)}>Members</button>
                <button className="link danger" onClick={async () => {
                  const ok = await confirm({
                    title: `Delete ${g.email}?`, icon: 'trash', destructive: true, confirmLabel: 'Delete group',
                    body: <p>Mail sent to this address will bounce.</p>,
                  })
                  if (ok) { await api.deleteGroup(g.id).catch((e) => setError(errorText(e))); reload() }
                }}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

// ------------------------------------------------------------------- domains

const loadDomains = () => Promise.all([api.domains(), api.cloudflareZones()])

function Domains() {
  const { data, error, setError, reload } = useLoad(loadDomains)
  const [domains, cf] = data ?? [[] as AdminDomain[], undefined]
  const [open, setOpen] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, DnsChange[]>>({})
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [progress, setProgress] = useState('')
  const [name, setName] = useState('')

  const zones = cf?.zones ?? []
  const names = [...new Set([...domains.map((d) => d.name), ...zones.map((z) => z.name)])].sort()
  const waiting = zones.filter((z) => !z.hosted && z.status === 'active')

  async function setup(n: string) {
    setBusy((b) => ({ ...b, [n]: true }))
    try {
      const r = await api.setupDomain(n)
      setResults((prev) => ({ ...prev, [n]: r.changes }))
    } catch (e) {
      setResults((prev) => ({ ...prev, [n]: [{ action: 'failed', kind: 'SETUP', type: '', name: n, content: '', note: errorText(e) }] }))
    } finally {
      setBusy((b) => ({ ...b, [n]: false }))
    }
  }

  async function setupAll() {
    for (const [i, z] of waiting.entries()) {
      setProgress(`Setting up ${z.name} (${i + 1} of ${waiting.length})…`)
      await setup(z.name)
    }
    setProgress('')
    reload()
  }

  async function add(e: FormEvent) {
    e.preventDefault()
    try {
      await api.addDomain(name)
      setOpen(name.trim().toLowerCase())
      setName('')
      reload()
    } catch (err) { setError(errorText(err)) }
  }

  return (
    <>
      <div className="admin-head">
        <h2>Domains</h2>
        {waiting.length > 0 && (
          <button className="btn primary" disabled={!!progress} onClick={setupAll}>
            {progress || `Set up all (${waiting.length})`}
          </button>
        )}
      </div>
      <p className="muted">
        <b>Set up</b> publishes the DNS records a domain needs; mail keeps going to your current provider.
        Mail only moves here when you choose <b>Switch mail here</b>, and that can be undone.
      </p>
      {error && <Notice kind="error" onDismiss={data ? () => setError('') : undefined}>{error}</Notice>}
      <CloudflareCard cf={cf} />
      <ul className="domains">
        {names.map((n) => {
          const d = domains.find((x) => x.name === n)
          return (
            <DomainRow key={n} name={n} d={d} zone={zones.find((z) => z.name === n)} cfConnected={!!cf?.connected && !cf.error}
              open={open === n} toggle={() => setOpen(open === n ? null : n)}
              busy={!!busy[n]} changes={results[n]}
              onSetup={async () => { await setup(n); reload(); setOpen(n) }} />
          )
        })}
      </ul>
      <form className="card form inline add-domain" onSubmit={add}>
        <span className="muted small">Domain not on Cloudflare? Add it here and copy its records by hand:</span>
        <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="example.com" />
        <button className="btn ghost">Add domain</button>
      </form>
    </>
  )
}

function CloudflareCard({ cf }: { cf?: CloudflareZones }) {
  if (!cf) return null
  if (!cf.connected) {
    return (
      <Notice>
        <b>Cloudflare isn't connected.</b> For one-click setup, ask whoever runs the server to add a Cloudflare API
        token (see the deployment guide). Until then, add domains below and copy their records by hand.
      </Notice>
    )
  }
  if (cf.error) return <Notice kind="error"><b>Cloudflare refused the request:</b> {cf.error}. Check the token's permissions.</Notice>
  return (
    <p className="cf-status small"><Icon name="check" size={14} /> Connected to Cloudflare: {cf.zones.length} domain{cf.zones.length === 1 ? '' : 's'} found.</p>
  )
}

function DomainRow({ name, d, zone, cfConnected, open, toggle, busy, changes, onSetup }: {
  name: string; d?: AdminDomain; zone?: CloudflareZones['zones'][number]; cfConnected: boolean
  open: boolean; toggle: () => void; busy: boolean; changes?: DnsChange[]; onSetup: () => void
}) {
  const hosted = !!d
  const [report, setReport] = useState<DnsReport | undefined>(d?.health)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')

  const check = useCallback(async () => {
    if (!hosted) return
    setChecking(true)
    setError('')
    try { setReport(await api.checkDomain(name)) } catch (e) { setError(errorText(e)) } finally { setChecking(false) }
  }, [name, hosted])

  useEffect(() => { if (open) check() }, [open, check, changes])

  const status = !hosted ? 'none' : !report ? 'unknown' : report.ok ? 'ready' : report.receivingHere ? 'attention' : 'setup'
  const label = {
    none: zone?.status === 'active' || !zone ? 'Not set up' : `Cloudflare: ${zone.status}`,
    unknown: 'Not checked', ready: 'Live here', attention: 'Needs attention',
    setup: report?.currentProvider === 'none' ? 'Ready · no mail yet' : `Ready · mail still at ${report?.currentProvider ?? '…'}`,
  }[status]
  const canAct = cfConnected && !!zone

  return (
    <li className={`domain ${open ? 'open' : ''}`}>
      <div className="domain-head">
        <button className="domain-toggle" onClick={toggle} aria-expanded={open}>
          <Icon name="globe" /> <b>{name}</b>
          <span className={`chip ${status}`}>{label}</span>
        </button>
        {canAct && !hosted && <button className="btn primary" disabled={busy} onClick={onSetup}>{busy ? 'Setting up…' : 'Set up'}</button>}
        {canAct && hosted && (
          <button className="btn ghost" disabled={busy} onClick={onSetup} title="Publish any missing or outdated records">
            {busy ? 'Updating…' : report && !report.ok && !changes ? 'Fix DNS' : 'Update DNS'}
          </button>
        )}
      </div>
      {(open || changes) && (
        <div className="domain-body">
          {error && <Notice kind="error" onDismiss={() => setError('')}>{error}</Notice>}
          {changes && <ChangeList changes={changes} />}
          {open && !hosted && (
            <p className="muted small">
              {canAct
                ? 'Set up adds this domain to the mail server and publishes the DNS records it needs for mail. It does not change where mail is delivered.'
                : 'Add this domain with the form below, then copy its records into your DNS host.'}
            </p>
          )}
          {open && hosted && (
            <>
              {canAct && <MxPanel name={name} onChanged={check} />}
              <h4>DNS records</h4>
              <p className="muted small">
                {canAct ? 'What the internet sees right now. Changes made in Cloudflare can take a few minutes to show here.'
                  : 'Add or update these records at your DNS host (Cloudflare: “DNS only”, grey cloud). The SPF value keeps every sender you already use and adds this server.'}
              </p>
              <table className="grid dns">
                <thead><tr><th /><th>Record</th><th>Name</th><th>Value to publish</th><th>Currently</th></tr></thead>
                <tbody>
                  {report?.checks.map((c, i) => (
                    <tr key={i} className={c.status}>
                      <td><span className={`dot ${c.status}`} title={c.status} /></td>
                      <td>{c.kind === 'OTHER' ? c.type : c.kind}</td>
                      <td className="mono small">{c.name}</td>
                      <td className="mono small value">
                        <span>{c.expected}</span>
                        <button className="icon-btn" title="Copy" onClick={() => navigator.clipboard.writeText(c.expected)}><Icon name="copy" size={14} /></button>
                        {c.note && <div className="note">{c.note}</div>}
                      </td>
                      <td className="mono small">{c.found?.join('\n') || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button className="btn ghost" disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check again'}</button>
            </>
          )}
        </div>
      )}
    </li>
  )
}

const ACTION_LABEL: Record<DnsChange['action'], string> = {
  create: 'Added', update: 'Updated', delete: 'Removed', keep: 'Already correct', skip: 'Needs you', failed: 'Failed',
}

function ChangeList({ changes }: { changes: DnsChange[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? changes : changes.filter((c) => c.action !== 'keep')
  const kept = changes.length - changes.filter((c) => c.action !== 'keep').length
  return (
    <div className="changes">
      {shown.length === 0 && <Notice kind="ok">Everything was already correct. Nothing changed.</Notice>}
      {shown.length > 0 && (
        <table className="grid">
          <tbody>
            {shown.map((c, i) => (
              <tr key={i}>
                <td><span className={`badge ${c.action}`}>{ACTION_LABEL[c.action]}</span></td>
                <td className="small">{c.kind}</td>
                <td className="mono small">{c.name}</td>
                <td className="mono small value">{c.content}{c.note && <div className="note">{c.note}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {kept > 0 && <button className="link small" onClick={() => setAll(!all)}>{all ? 'Hide' : 'Show'} {kept} unchanged record{kept === 1 ? '' : 's'}</button>}
    </div>
  )
}

function MxPanel({ name, onChanged }: { name: string; onChanged: () => void }) {
  const [confirm, confirmDialog] = useConfirm()
  const [p, setP] = useState<MxPreview>()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const load = useCallback(() => { api.mxPreview(name).then(setP, (e) => setError(errorText(e))) }, [name])
  useEffect(load, [load])

  async function run(fn: () => Promise<unknown>, message: string) {
    setBusy(true)
    setError('')
    try {
      await fn()
      setDone(message)
      setConfirming(false)
      load()
      onChanged()
    } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  if (!p) return error ? <Notice kind="error">{error}</Notice> : null
  const where = p.currentProvider === 'none' ? 'nowhere yet (no MX record)' : p.currentProvider
  return (
    <div className="mx-panel card">
      {confirmDialog}
      <h4>Where mail is delivered</h4>
      {done && <Notice kind="ok" onDismiss={() => setDone('')}>{done}</Notice>}
      {error && <Notice kind="error" onDismiss={() => setError('')}>{error}</Notice>}
      {p.live ? (
        <p>Mail for <b>{name}</b> is delivered to this server.</p>
      ) : (
        <p>Mail for <b>{name}</b> currently goes to <b>{where}</b>{p.current.length > 0 && <span className="mono small"> ({p.current.join(', ')})</span>}.</p>
      )}
      {!p.live && !confirming && <button className="btn" onClick={() => { setDone(''); setConfirming(true) }}>Switch mail here…</button>}
      {!p.live && confirming && (
        <div className="confirm">
          <p>
            The MX records <span className="mono small">{p.current.join(', ') || '(none)'}</span> will be replaced by{' '}
            <span className="mono small">{p.target}</span>. The old records are saved, so you can undo this.
          </p>
          {p.warnings.length > 0 && (
            <Notice kind="warn">
              <ul>{p.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </Notice>
          )}
          <button className="btn primary" disabled={busy} onClick={() => run(() => api.switchMx(name), `Mail for ${name} now comes to this server. Other mail servers notice within minutes to a few hours.`)}>
            {busy ? 'Switching…' : p.warnings.length ? 'Switch anyway' : 'Switch now'}
          </button>{' '}
          <button className="btn ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      )}
      {p.canUndo && (
        <button className="btn ghost danger" disabled={busy}
          onClick={async () => {
            const ok = await confirm({
              title: 'Undo the switch?', icon: 'globe', destructive: true, confirmLabel: 'Put back old records',
              body: <p>The previous MX records for <b>{name}</b> come back, and mail goes to the old provider again.</p>,
            })
            if (ok) run(() => api.undoMx(name), `The previous MX records for ${name} are back.`)
          }}>
          Undo switch
        </button>
      )}
    </div>
  )
}

// -------------------------------------------------------------------- system

const loadSystem = () => Promise.all([api.system(), api.audit()])

const AUDIT_LABEL: Record<string, string> = {
  'user.create': 'Created account', 'user.update': 'Changed account', 'user.delete': 'Deleted account',
  'user.2fa.reset': 'Reset two-step sign-in',
  'group.create': 'Created group address', 'group.update': 'Changed group members', 'group.delete': 'Deleted group address',
  'domain.create': 'Added domain', 'domain.setup': 'Set up domain',
  'domain.mx.switch': 'Switched mail here', 'domain.mx.undo': 'Undid mail switch',
}

function System() {
  const { data, error } = useLoad(loadSystem)
  const [sys, audit] = data ?? [undefined, [] as AuditEntry[]]
  return (
    <>
      <div className="admin-head"><h2>System</h2></div>
      {error && <Notice kind="error">{error}</Notice>}
      {sys && (
        <div className="stats">
          <div><b>{sys.activeSessions}</b><span>active sign-ins</span></div>
          {sys.jobs.failed > 0 && <div className="bad"><b>{sys.jobs.failed}</b><span>background tasks failed</span></div>}
        </div>
      )}
      <h3>Audit log</h3>
      <table className="grid">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>IP</th></tr></thead>
        <tbody>
          {audit.map((a, i) => (
            <tr key={i}>
              <td className="small">{new Date(a.createdAt).toLocaleString()}</td>
              <td className="small">{a.actor}</td>
              <td>{AUDIT_LABEL[a.action] ?? a.action}</td>
              <td className="small">{a.target}</td>
              <td className="small muted">{a.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
