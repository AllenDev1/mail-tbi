import { useState, type FormEvent } from 'react'
import type { Me } from '@tbi/jmap'
import { api, errorText } from '../lib'

export function Login({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const { user } = await api.login(email, password)
      onSignedIn(user)
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <div className="login-art" aria-hidden="true">
        <img src="/white-logo.webp" alt="" width={44} height={53} />
        <p className="login-tagline">Brilliant ideas,<br />quietly crafted.</p>
      </div>
      <form className="login-card" onSubmit={submit}>
        <img src="/logo-mark.webp" alt="" width={36} height={43} />
        <h1>Sign in to Mail</h1>
        <p className="muted">Use your company email address and password.</p>
        <label>
          Email
          <input type="email" autoComplete="username" required autoFocus value={email}
            onChange={(e) => setEmail(e.target.value)} placeholder="you@thebrilliantideas.com" />
        </label>
        <label>
          Password
          <input type="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="fine">Private company system. Your mail stays on company servers.</p>
      </form>
    </div>
  )
}
