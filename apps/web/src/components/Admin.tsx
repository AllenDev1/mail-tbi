import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AdminDomain, AdminGroup, AdminUser, AuditEntry, DnsReport, Me } from '@tbi/jmap'
import { api, errorText, generatePassword, href } from '../lib'
import { Icon, type IconName } from './Icons'

const TABS: { key: string; label: string; icon: IconName }[] = [
  { key: 'users', label: 'People', icon: 'users' },
  { key: 'groups', label: 'Group addresses', icon: 'group' },
  { key: 'domains', label: 'Domains', icon: 'globe' },
  { key: 'system', label: 'System & audit', icon: 'shield' },
]

export function Admin({ tab, me }: { tab: string; me: Me }) {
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

function Notice({ children, kind = 'info' }: { children: ReactNode; kind?: 'info' | 'error' | 'ok' }) {
  return <div className={`notice ${kind}`}>{children}</div>
}

// ---------------------------------------------------------------------- people

const listUsers = () => api.users()

function Users({ me }: { me: Me }) {
  const { data: users, error, setError, reload } = useLoad(listUsers)
  const [creating, setCreating] = useState(false)
  const [secret, setSecret] = useState<{ who: string; password: string } | null>(null)
  const [filter, setFilter] = useState('')

  async function resetPassword(u: AdminUser) {
    if (!confirm(`Reset the password for ${u.email}? They will be signed out everywhere.`)) return
    const password = generatePassword()
    try {
      await api.updateUser(u.id, { password })
      setSecret({ who: u.email, password })
    } catch (e) { setError(errorText(e)) }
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
      <div className="admin-head">
        <h2>People <span className="muted">{users?.length ?? ''}</span></h2>
        <input className="filter" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="btn primary" onClick={() => setCreating(true)}>New account</button>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {secret && (
        <Notice kind="ok">
          New password for <b>{secret.who}</b>: <code className="secret">{secret.password}</code>{' '}
          <button className="link" onClick={() => navigator.clipboard.writeText(secret.password)}>Copy</button>
          {' '}· Share it privately. It won't be shown again.{' '}
          <button className="link" onClick={() => setSecret(null)}>Dismiss</button>
        </Notice>
      )}
      {creating && <NewUser me={me} onDone={(pw) => { setCreating(false); if (pw) setSecret(pw); reload() }} />}
      <table className="grid">
        <thead><tr><th>Name</th><th>Addresses</th><th>Storage</th><th>Role</th><th /></tr></thead>
        <tbody>
          {shown.map((u) => (
            <tr key={u.id}>
              <td><b>{u.displayName || '—'}</b><div className="muted small">{u.email}</div></td>
              <td>{u.emails.map((e) => <div key={e} className="small">{e}</div>)}</td>
              <td className="small">{u.usedMB} MB{u.quotaMB ? ` / ${u.quotaMB} MB` : ''}</td>
              <td>{u.isAdmin ? <span className="chip">Admin</span> : <span className="muted small">Member</span>}</td>
              <td className="actions">
                <button className="link" onClick={() => editAliases(u)}>Addresses</button>
                <button className="link" onClick={() => resetPassword(u)}>Reset password</button>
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
      {error && <Notice kind="error">{error}</Notice>}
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
      <div className="admin-head"><h2>Group addresses</h2></div>
      <p className="muted">Shared addresses such as <code>info@</code> or <code>support@</code> on any company domain, delivered to several people.</p>
      {error && <Notice kind="error">{error}</Notice>}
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
                  if (confirm(`Delete ${g.email}? Mail sent to it will bounce.`)) { await api.deleteGroup(g.id).catch((e) => setError(errorText(e))); reload() }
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

const listDomains = () => api.domains()

function Domains() {
  const { data: domains, error, setError, reload } = useLoad(listDomains)
  const [name, setName] = useState('')
  const [open, setOpen] = useState<string | null>(null)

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
      <div className="admin-head"><h2>Domains</h2></div>
      <p className="muted">
        Every domain is served by the same server. Adding a domain is safe while its mail still goes to Zoho:
        nothing changes for it until you update its MX record at cut-over.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      <form className="card form inline" onSubmit={add}>
        <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="example.com" />
        <button className="btn primary">Add domain</button>
      </form>
      <ul className="domains">
        {(domains ?? []).map((d) => (
          <DomainRow key={d.name} d={d} open={open === d.name} toggle={() => setOpen(open === d.name ? null : d.name)} />
        ))}
      </ul>
    </>
  )
}

function DomainRow({ d, open, toggle }: { d: AdminDomain; open: boolean; toggle: () => void }) {
  const [report, setReport] = useState<DnsReport | undefined>(d.health)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const check = useCallback(async () => {
    setBusy(true)
    setError('')
    try { setReport(await api.checkDomain(d.name)) } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }, [d.name])

  useEffect(() => { if (open) check() }, [open, check])

  const status = !report ? 'unknown' : report.ok ? 'ready' : report.receivingHere ? 'attention' : 'setup'
  const label = { unknown: 'Not checked', ready: 'Live here', attention: 'Needs attention', setup: report?.currentProvider === 'none' ? 'No mail yet' : `Receiving at ${report?.currentProvider ?? '…'}` }[status]

  return (
    <li className={`domain ${open ? 'open' : ''}`}>
      <button className="domain-head" onClick={toggle}>
        <Icon name="globe" /> <b>{d.name}</b>
        <span className={`chip ${status}`}>{label}</span>
        <span className="spacer" />
        {report && <span className="muted small">checked {new Date(report.checkedAt).toLocaleString()}</span>}
      </button>
      {open && (
        <div className="domain-body">
          {error && <Notice kind="error">{error}</Notice>}
          <p className="muted small">
            Add or update these records at your DNS host (Cloudflare: “DNS only”, grey cloud).
            The SPF value keeps every sender you already use, such as Zoho SMTP, and adds this server.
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
          <button className="btn ghost" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check again'}</button>
        </div>
      )}
    </li>
  )
}

// -------------------------------------------------------------------- system

const loadSystem = () => Promise.all([api.system(), api.audit()])

function System() {
  const { data, error } = useLoad(loadSystem)
  const [sys, audit] = data ?? [undefined, [] as AuditEntry[]]
  return (
    <>
      <div className="admin-head"><h2>System</h2></div>
      {error && <Notice kind="error">{error}</Notice>}
      {sys && (
        <div className="stats">
          <div><b>{sys.activeSessions}</b><span>active sessions</span></div>
          <div><b>{sys.jobs.queued}</b><span>jobs queued</span></div>
          <div><b>{sys.jobs.done24h}</b><span>jobs done (24 h)</span></div>
          <div className={sys.jobs.failed ? 'bad' : ''}><b>{sys.jobs.failed}</b><span>jobs failed</span></div>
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
              <td><code>{a.action}</code></td>
              <td className="small">{a.target}</td>
              <td className="small muted">{a.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}
