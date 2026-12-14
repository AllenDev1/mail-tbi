import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { renderSVG } from 'uqr'
import type { AppPassword, MailServerSettings, Me, NewAppPassword } from '@tbi/jmap'
import { api, errorText, href } from '../lib'
import { Icon, type IconName } from './Icons'
import { useConfirm } from '../useConfirm'
import { Notice } from './Notice'
import { PasswordInput } from './PasswordInput'

const TABS: { key: string; icon: IconName; label: string }[] = [
  { key: 'two-step', icon: 'shield', label: 'Two-step sign-in' },
  { key: 'mail-apps', icon: 'mail', label: 'Mail apps' },
  { key: 'password', icon: 'key', label: 'Password' },
  { key: 'devices', icon: 'devices', label: 'Devices' },
]

/** Account security: one section at a time, picked from the menu on the left. */
export function Account({ tab, me, onChanged, onSignedOutEverywhere }: {
  tab?: string
  me: Me
  onChanged: () => void
  onSignedOutEverywhere: () => void
}) {
  const current = TABS.some((t) => t.key === tab) ? tab! : 'two-step'
  const hint: Record<string, string> = {
    'two-step': me.twoFactor ? 'On' : 'Off',
    'mail-apps': 'Outlook, Apple Mail, phones',
    password: 'Change your password',
    devices: 'Sign out everywhere',
  }

  return (
    <section className="account">
      <div className="account-body">
        <header className="account-head">
          <span className="account-head-icon"><Icon name="shield" size={24} /></span>
          <h2>Account security</h2>
        </header>
        {me.twoFactorRequired && (
          <Notice kind="warn">
            <b>The admin console needs two-step sign-in.</b>{' '}
            {current === 'two-step' ? 'Turn it on below.' : <a href={href({ view: 'account', tab: 'two-step' })}>Turn it on</a>}{' '}
            If it is already on, sign out and sign in again with your code.
          </Notice>
        )}
        <div className="account-layout">
          <nav className="account-nav" aria-label="Account security sections">
            {TABS.map((t) => (
              <a key={t.key} href={href({ view: 'account', tab: t.key })}
                className={current === t.key ? 'active' : ''} aria-current={current === t.key ? 'page' : undefined}>
                <Icon name={t.icon} />
                <span>
                  <b>{t.label}</b>
                  <small className={t.key === 'two-step' && !me.twoFactor && me.twoFactorRequired ? 'attention' : ''}>{hint[t.key]}</small>
                </span>
              </a>
            ))}
          </nav>
          <div className="account-panel">
            {current === 'two-step' && <TwoFactor onChanged={onChanged} />}
            {current === 'mail-apps' && <MailApps login={me.login} twoFactor={!!me.twoFactor} />}
            {current === 'password' && <ChangePassword />}
            {current === 'devices' && <Sessions onDone={onSignedOutEverywhere} />}
          </div>
        </div>
      </div>
    </section>
  )
}

/** One section: a card with icon, title and status chip, and beside it notes that help with it. */
function Section({ icon, title, status, aside, children }: {
  icon: IconName
  title: string
  status?: ReactNode
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="sec-wrap">
      <section className="card sec">
        <header className="sec-head">
          <span className="sec-icon"><Icon name={icon} /></span>
          <h3>{title}</h3>
          {status && <span className="sec-status">{status}</span>}
        </header>
        <div className="sec-body">{children}</div>
      </section>
      {aside && <aside className="sec-aside">{aside}</aside>}
    </div>
  )
}

/** A box in the side column: a heading and a few short notes. */
function AsideBox({ icon = 'info', title, children }: { icon?: IconName; title: string; children: ReactNode }) {
  return (
    <div className="aside-box">
      <h4><Icon name={icon} size={16} /> {title}</h4>
      {children}
    </div>
  )
}

/** A secondary note, set apart from the main description. */
function Hint({ children }: { children: ReactNode }) {
  return <p className="hint"><Icon name="info" size={15} /><span>{children}</span></p>
}


function ChangePassword() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (next !== again) return setMsg({ kind: 'error', text: 'The new passwords do not match.' })
    setBusy(true)
    setMsg(null)
    try {
      // Changing the password removes app passwords: only worth saying if there were any.
      const hadAppPasswords = await api.appPasswords().then((r) => r.appPasswords.length > 0, () => false)
      await api.changePassword(current, next)
      setCurrent(''); setNext(''); setAgain('')
      setMsg({
        kind: 'ok',
        text: 'Password changed. Other devices have been signed out.' +
          (hadAppPasswords ? ' Your app passwords were removed: create new ones for your mail apps.' : ''),
      })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section icon="key" title="Password" aside={
      <AsideBox title="Good to know">
        <ul>
          <li>Use at least 12 characters. A short sentence is easier to remember than symbols.</li>
          <li>Don't reuse a password from another site.</li>
          <li>Changing it signs out your other devices and removes your app passwords.</li>
        </ul>
      </AsideBox>
    }>
      <form className="form" onSubmit={submit}>
        <label>Current password
          <PasswordInput autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <div className="form-pair">
          <label>New password
            <PasswordInput autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
          <label>New password again
            <PasswordInput autoComplete="new-password" required minLength={12} value={again} onChange={(e) => setAgain(e.target.value)} />
          </label>
        </div>
        {msg && (msg.kind === 'error'
          ? <Notice kind="error" onDismiss={() => setMsg(null)}>{msg.text}</Notice>
          : <Notice kind="ok" onDismiss={() => setMsg(null)}>{msg.text}</Notice>)}
        <div className="sec-actions"><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button></div>
      </form>
    </Section>
  )
}

type Step =
  | { s: 'loading' }
  | { s: 'off' }
  | { s: 'password' }
  | { s: 'scan'; secret: string; uri: string }
  | { s: 'codes'; codes: string[] }
  | { s: 'on'; left: number }
  | { s: 'disable'; left: number }

function TwoFactor({ onChanged }: { onChanged: () => void }) {
  const [step, setStep] = useState<Step>({ s: 'loading' })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = () => {
    setError('')
    return api.twoFactorStatus().then(
      (st) => setStep(st.enabled ? { s: 'on', left: st.recoveryCodesLeft } : { s: 'off' }),
      (e) => setError(errorText(e)),
    )
  }
  useEffect(() => { load() }, [])

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await fn() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  const begin = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      const r = await api.twoFactorSetup(password)
      setPassword('')
      setStep({ s: 'scan', ...r })
    })
  }
  const confirmCode = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      const r = await api.twoFactorEnable(code)
      setCode('')
      setStep({ s: 'codes', codes: r.recoveryCodes })
      onChanged()
    })
  }
  const disable = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      await api.twoFactorDisable(password, code)
      setPassword(''); setCode('')
      setStep({ s: 'off' })
      onChanged()
    })
  }

  const on = step.s === 'on' || step.s === 'disable' || step.s === 'codes'
  const status = step.s === 'loading' ? null
    : on ? <span className="chip ready"><Icon name="check" size={12} /> On</span>
    : <span className="chip none">Off</span>

  return (
    <Section icon="shield" title="Two-step sign-in" status={status} aside={
      <AsideBox title="Good to know">
        <ul>
          <li>
            Once it is on, your password stops working in other mail apps (Outlook, Apple Mail, phone mail apps):
            give each of them an app password under <a href={href({ view: 'account', tab: 'mail-apps' })}>Mail apps</a>.
          </li>
          <li>Keep your recovery codes somewhere safe. Each one signs you in once if you lose your phone.</li>
        </ul>
      </AsideBox>
    }>
      {error && (step.s === 'loading'
        ? <Notice kind="error" onRetry={load}>{error}</Notice>
        : <Notice kind="error" onDismiss={() => setError('')}>{error}</Notice>)}

      {step.s === 'loading' && !error && <p className="muted">Loading…</p>}

      {step.s === 'off' && (
        <>
          <p className="lead">
            Ask for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator,
            1Password…) when you sign in, so a stolen password alone is not enough.
          </p>
          <div className="sec-actions">
            <button className="btn primary" onClick={() => setStep({ s: 'password' })}>Set up</button>
          </div>
        </>
      )}

      {step.s === 'password' && (
        <form className="form" onSubmit={begin}>
          <label>Confirm your password
            <PasswordInput autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="sec-actions">
            <button className="btn primary" disabled={busy}>Continue</button>
            <button type="button" className="btn ghost" onClick={() => setStep({ s: 'off' })}>Cancel</button>
          </div>
        </form>
      )}

      {step.s === 'scan' && (
        <form className="form" onSubmit={confirmCode}>
          <ol className="steps">
            <li>
              <b>In your authenticator app, add an account and scan this code.</b>
              <div className="scan">
                <img className="qr" alt="QR code for your authenticator app" width={168} height={168}
                  src={'data:image/svg+xml;utf8,' + encodeURIComponent(renderSVG(step.uri, { border: 2 }))} />
                <p className="muted small">
                  Can't scan? Enter this key instead:
                  <code className="secret" data-testid="totp-secret">{step.secret.match(/.{1,4}/g)?.join(' ')}</code>
                </p>
              </div>
            </li>
            <li>
              <label>Type the 6-digit code it shows
                <input className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus
                  value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" />
              </label>
            </li>
          </ol>
          <div className="sec-actions">
            <button className="btn primary" disabled={busy}>Turn on</button>
            <button type="button" className="btn ghost" onClick={() => setStep({ s: 'off' })}>Cancel</button>
          </div>
        </form>
      )}

      {step.s === 'codes' && (
        <>
          <Notice kind="ok">Two-step sign-in is on. Your other devices have been signed out.</Notice>
          <p>
            <b>Save these recovery codes</b> somewhere safe (a password manager, or printed). Each one works once
            if you lose your phone. They will not be shown again.
          </p>
          <ul className="recovery-codes" data-testid="recovery-codes">
            {step.codes.map((c) => <li key={c}><code>{c}</code></li>)}
          </ul>
          <div className="sec-actions">
            <button className="btn primary" onClick={() => load()}>I've saved them</button>
            <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(step.codes.join('\n'))}><Icon name="copy" size={16} /> Copy</button>
            <button className="btn ghost" onClick={() => download('tbi-mail-recovery-codes.txt', step.codes.join('\n') + '\n')}>Download</button>
          </div>
        </>
      )}

      {step.s === 'on' && (
        <>
          <p className="lead">You'll be asked for a code from your authenticator app at each sign-in.</p>
          {step.left <= 3
            ? <Notice kind="warn">{`${step.left} recovery code${step.left === 1 ? '' : 's'} left. Turn two-step sign-in off and on again to get new ones.`}</Notice>
            : <Hint>{step.left} recovery codes left.</Hint>}
          <div className="sec-actions">
            <button className="btn ghost" onClick={() => setStep({ s: 'disable', left: step.left })}>Turn off</button>
          </div>
        </>
      )}

      {step.s === 'disable' && (
        <form className="form" onSubmit={disable}>
          <label>Password
            <PasswordInput autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label>Code from your app (or a recovery code)
            <input autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <div className="sec-actions">
            <button className="btn ghost danger" disabled={busy}>Turn off two-step sign-in</button>
            <button type="button" className="btn ghost" onClick={() => setStep({ s: 'on', left: step.left })}>Cancel</button>
          </div>
        </form>
      )}
    </Section>
  )
}

type AppStep =
  | { s: 'list' }
  | { s: 'create' }
  | { s: 'created'; created: NewAppPassword }

/** App passwords for mail apps (Outlook, Apple Mail, Thunderbird, phone mail apps). */
function MailApps({ login, twoFactor }: { login: string; twoFactor: boolean }) {
  const [confirm, confirmDialog] = useConfirm()
  const [list, setList] = useState<AppPassword[] | null>(null)
  const [server, setServer] = useState<MailServerSettings | null>(null)
  const [step, setStep] = useState<AppStep>({ s: 'list' })
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = () => {
    setError('')
    return api.appPasswords().then(
      (r) => { setList(r.appPasswords); setServer(r.server) },
      (e) => setError(loadError(e)),
    )
  }
  useEffect(() => { load() }, [])

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await fn() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  const create = (e: FormEvent) => {
    e.preventDefault()
    run(async () => {
      const created = await api.createAppPassword(name, password)
      setName(''); setPassword('')
      setStep({ s: 'created', created })
      await load()
    })
  }
  const remove = async (a: AppPassword) => {
    const ok = await confirm({
      title: `Remove "${a.name}"?`, icon: 'key', destructive: true, confirmLabel: 'Remove',
      body: <p>The app using this password stops getting mail until you give it a new one.</p>,
    })
    if (!ok) return
    run(async () => {
      await api.deleteAppPassword(a.id)
      await load()
    })
  }

  const status = list && list.length > 0
    ? <span className="chip">{list.length} app password{list.length === 1 ? '' : 's'}</span>
    : null

  return (
    <Section icon="mail" title="Mail apps" status={status} aside={<>
      {server && (
        <details className="aside-box server-settings">
          <summary><Icon name="settings" size={16} /> Server settings <span className="muted small">only if an app asks</span></summary>
          <dl className="mail-settings">
            <dt>User name</dt><dd>{login}</dd>
            <dt>Incoming mail (IMAP)</dt><dd>{server.host}<br />Port {server.imapPort}, SSL/TLS</dd>
            <dt>Outgoing mail (SMTP)</dt><dd>{server.host}<br />Port {server.smtpPort}, SSL/TLS<br /><span className="muted">or port {server.submissionPort}, STARTTLS</span></dd>
          </dl>
        </details>
      )}
      <AsideBox title="Good to know">
        <ul>
          <li>App passwords do not work for signing in here or in the TBI Mail app.</li>
          <li>Changing your password removes them all.</li>
          <li>Lost a phone? Remove its app password; your other apps keep working.</li>
        </ul>
      </AsideBox>
    </>}>
      {twoFactor ? (
        <p className="lead">
          With two-step sign-in on, your password does not work in Outlook, Apple Mail, Thunderbird or your
          phone's mail app. Create an app password for each of them and enter it there instead of your password.
        </p>
      ) : (
        <p className="lead">
          Outlook, Apple Mail, Thunderbird and phone mail apps can use your password, but an app password for
          each is safer: you can remove one (say, for a lost phone) without changing your password.
        </p>
      )}
      {error && (list === null
        ? <Notice kind="error" onRetry={load}>{error}</Notice>
        : <Notice kind="error" onDismiss={() => setError('')}>{error}</Notice>)}

      {list === null && !error && <p className="muted">Loading…</p>}

      {list && step.s !== 'created' && (
        list.length === 0 ? (
          <div className="empty-box">
            <Icon name="key" size={20} />
            <span>No app passwords yet.</span>
          </div>
        ) : (
          <ul className="app-passwords">
            {list.map((a) => (
              <li key={a.id}>
                <span className="app-icon"><Icon name="key" size={16} /></span>
                <div className="app-name">
                  <b>{a.name}</b>
                  <span className="muted small">Created {new Date(a.createdAt).toLocaleDateString()}</span>
                </div>
                <button className="btn ghost danger small-btn" disabled={busy} onClick={() => remove(a)}>Remove</button>
              </li>
            ))}
          </ul>
        )
      )}

      {step.s === 'list' && list && (
        <div className="sec-actions"><button className="btn primary" onClick={() => setStep({ s: 'create' })}>Create app password</button></div>
      )}

      {step.s === 'create' && (
        <form className="form inset" onSubmit={create}>
          <label>Name, to recognise it later
            <input required maxLength={64} autoFocus placeholder="Outlook on my laptop" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>Confirm your password
            <PasswordInput autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="sec-actions">
            <button className="btn primary" disabled={busy}>{busy ? 'Creating…' : 'Create'}</button>
            <button type="button" className="btn ghost" onClick={() => { setStep({ s: 'list' }); setPassword('') }}>Cancel</button>
          </div>
        </form>
      )}

      {step.s === 'created' && (
        <>
          <Notice kind="ok">
            App password for "{step.created.name}" created. Enter it in the app now: it will not be shown again.
          </Notice>
          <div className="app-password">
            <code className="secret" data-testid="app-password">{step.created.password}</code>
            <button className="btn ghost" onClick={() => navigator.clipboard?.writeText(step.created.password)}><Icon name="copy" size={16} /> Copy</button>
          </div>
          <p className="muted small">
            In the app, add an account with your address and this app password. If it asks for server
            settings, open Server settings.
          </p>
          <div className="sec-actions"><button className="btn primary" onClick={() => setStep({ s: 'list' })}>Done</button></div>
        </>
      )}
      {confirmDialog}
    </Section>
  )
}

function Sessions({ onDone }: { onDone: () => void }) {
  const [confirm, confirmDialog] = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function all() {
    const ok = await confirm({
      title: 'Sign out everywhere?', icon: 'logout', destructive: true, confirmLabel: 'Sign out everywhere',
      body: <p>You'll be signed out of TBI Mail on every computer and phone, including this one.</p>,
    })
    if (!ok) return
    setBusy(true)
    try {
      await api.logoutAll()
      onDone()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Section icon="devices" title="Devices" aside={
      <AsideBox title="Good to know">
        <ul>
          <li>
            Mail apps that use an app password stay signed in: remove their app password
            under <a href={href({ view: 'account', tab: 'mail-apps' })}>Mail apps</a>.
          </li>
        </ul>
      </AsideBox>
    }>
      <p className="lead">Lost a phone or used a shared computer? Sign out everywhere, then sign in again here.</p>
      {error && <Notice kind="error" onDismiss={() => setError('')}>{error}</Notice>}
      <div className="sec-actions">
        <button className="btn ghost danger" disabled={busy} onClick={all}><Icon name="logout" size={16} /> Sign out everywhere</button>
      </div>
      {confirmDialog}
    </Section>
  )
}

/** A load error in words a person can act on: a bare 404 means the API server predates this feature. */
function loadError(e: unknown): string {
  if ((e as { status?: number }).status === 404) {
    return 'App passwords are not available on this server yet. Ask your administrator to update TBI Mail.'
  }
  return errorText(e)
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
