import { useEffect, useState, type FormEvent } from 'react'
import { renderSVG } from 'uqr'
import type { Me } from '@tbi/jmap'
import { api, errorText } from '../lib'

/** Account security: password, two-step sign-in, sessions. */
export function Account({ me, onChanged, onSignedOutEverywhere }: {
  me: Me
  onChanged: () => void
  onSignedOutEverywhere: () => void
}) {
  return (
    <section className="account">
      <div className="account-body">
        <h2>Account security</h2>
        <p className="muted">Signed in as <b>{me.login}</b>.</p>
        {me.twoFactorRequired && (
          <div className="notice error">
            The admin console needs two-step sign-in. Turn it on below. If it is already on, sign out and
            sign in again with your code.
          </div>
        )}
        <TwoFactor onChanged={onChanged} />
        <ChangePassword />
        <Sessions onDone={onSignedOutEverywhere} />
      </div>
    </section>
  )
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
      await api.changePassword(current, next)
      setCurrent(''); setNext(''); setAgain('')
      setMsg({ kind: 'ok', text: 'Password changed. Your other devices have been signed out; sign them in with the new password (mail apps too).' })
    } catch (err) {
      setMsg({ kind: 'error', text: errorText(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="card">
      <h3>Password</h3>
      <form className="form" onSubmit={submit}>
        <label>Current password
          <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label>New password
          <input type="password" autoComplete="new-password" required minLength={12} value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <label>New password again
          <input type="password" autoComplete="new-password" required minLength={12} value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        <p className="muted small">At least 12 characters. A short sentence is easier to remember than symbols.</p>
        {msg && <div className={`notice ${msg.kind}`}>{msg.text}</div>}
        <div><button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button></div>
      </form>
    </div>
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

  const load = () => api.twoFactorStatus().then(
    (st) => setStep(st.enabled ? { s: 'on', left: st.recoveryCodesLeft } : { s: 'off' }),
    (e) => setError(errorText(e)),
  )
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

  return (
    <div className="card">
      <h3>Two-step sign-in {(step.s === 'on' || step.s === 'disable') && <span className="chip ready">On</span>}</h3>
      {error && <div className="notice error">{error}</div>}

      {step.s === 'loading' && <p className="muted">Loading…</p>}

      {step.s === 'off' && (
        <>
          <p>
            Ask for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator,
            1Password…) when you sign in, so a stolen password alone is not enough.
          </p>
          <p className="muted small">
            Once it is on, your password stops working in other mail apps (Outlook, Apple Mail, phone mail
            apps): use the web and TBI Mail apps.
          </p>
          <button className="btn primary" onClick={() => setStep({ s: 'password' })}>Set up</button>
        </>
      )}

      {step.s === 'password' && (
        <form className="form" onSubmit={begin}>
          <label>Confirm your password
            <input type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="row-btns">
            <button className="btn primary" disabled={busy}>Continue</button>
            <button type="button" className="btn" onClick={() => setStep({ s: 'off' })}>Cancel</button>
          </div>
        </form>
      )}

      {step.s === 'scan' && (
        <form className="form" onSubmit={confirmCode}>
          <p>1. In your authenticator app, add an account and scan this code.</p>
          <img className="qr" alt="QR code for your authenticator app" width={196} height={196}
            src={'data:image/svg+xml;utf8,' + encodeURIComponent(renderSVG(step.uri, { border: 2 }))} />
          <p className="muted small">Can't scan? Enter this key instead: <code className="secret" data-testid="totp-secret">{step.secret.match(/.{1,4}/g)?.join(' ')}</code></p>
          <label>2. Type the 6-digit code it shows
            <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" required autoFocus
              value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" />
          </label>
          <div className="row-btns">
            <button className="btn primary" disabled={busy}>Turn on</button>
            <button type="button" className="btn" onClick={() => setStep({ s: 'off' })}>Cancel</button>
          </div>
        </form>
      )}

      {step.s === 'codes' && (
        <>
          <div className="notice ok">Two-step sign-in is on. Your other devices have been signed out.</div>
          <p>
            <b>Save these recovery codes</b> somewhere safe (a password manager, or printed). Each one works once
            if you lose your phone. They will not be shown again.
          </p>
          <ul className="recovery-codes" data-testid="recovery-codes">
            {step.codes.map((c) => <li key={c}><code>{c}</code></li>)}
          </ul>
          <div className="row-btns">
            <button className="btn" onClick={() => navigator.clipboard?.writeText(step.codes.join('\n'))}>Copy</button>
            <button className="btn" onClick={() => download('tbi-mail-recovery-codes.txt', step.codes.join('\n') + '\n')}>Download</button>
            <button className="btn primary" onClick={() => load()}>I've saved them</button>
          </div>
        </>
      )}

      {step.s === 'on' && (
        <>
          <p>You'll be asked for a code from your authenticator app at each sign-in.</p>
          <p className={step.left <= 3 ? 'notice error' : 'muted small'}>
            {step.left} recovery code{step.left === 1 ? '' : 's'} left.
            {step.left <= 3 && ' Turn two-step sign-in off and on again to get new ones.'}
          </p>
          <button className="btn" onClick={() => setStep({ s: 'disable', left: step.left })}>Turn off</button>
        </>
      )}

      {step.s === 'disable' && (
        <form className="form" onSubmit={disable}>
          <label>Password
            <input type="password" autoComplete="current-password" required autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label>Code from your app (or a recovery code)
            <input autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <div className="row-btns">
            <button className="btn ghost danger" disabled={busy}>Turn off two-step sign-in</button>
            <button type="button" className="btn" onClick={() => setStep({ s: 'on', left: step.left })}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  )
}

function Sessions({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function all() {
    if (!confirm('Sign out of TBI Mail on every computer and phone, including this one?')) return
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
    <div className="card">
      <h3>Devices</h3>
      <p>Lost a phone or used a shared computer? Sign out everywhere, then sign in again here.</p>
      <p className="muted small">Sessions also end by themselves after a week without use.</p>
      {error && <div className="notice error">{error}</div>}
      <button className="btn" disabled={busy} onClick={all}>Sign out everywhere</button>
    </div>
  )
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
