import { useState, type FormEvent } from 'react'
import type { Me } from '@tbi/jmap'
import { api, errorText } from '../lib'
import { PasswordInput } from './PasswordInput'

export function Login({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Set after a correct password when the account uses two-step sign-in.
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (challenge) {
        const { user } = await api.loginVerify(challenge, code)
        onSignedIn(user)
        return
      }
      const r = await api.login(email, password)
      if (r.twoFactorRequired) {
        setChallenge(r.challenge)
        setPassword('')
        setBusy(false)
        return
      }
      onSignedIn(r.user)
    } catch (err) {
      setError(errorText(err))
      setCode('')
      setBusy(false)
    }
  }

  function restart() {
    setChallenge('')
    setCode('')
    setError('')
  }

  return (
    <div className="login">
      <div className="login-art" aria-hidden="true">
        <img src="/logo-mark.webp" alt="" width={60} height={72} />
        <p className="login-tagline">Brilliant ideas,<br />quietly crafted.</p>
      </div>
      <form className="login-card" onSubmit={submit}>
        <img src="/logo-mark.webp" alt="" width={36} height={43} />
        <h1>Sign in to Mail</h1>
        {challenge ? (
          <>
            <p className="muted">Enter the 6-digit code from your authenticator app for <b>{email}</b>.</p>
            <label>
              Code
              <input key="code" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code}
                onChange={(e) => setCode(e.target.value)} placeholder="123456" />
            </label>
            <p className="fine">Lost your phone? Type one of your recovery codes instead, or ask an administrator.</p>
          </>
        ) : (
          <>
            <p className="muted">Use your company email address and password.</p>
            <label>
              Email
              <input type="email" autoComplete="username" required autoFocus value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@thebrilliantideas.com" />
            </label>
            <label>
              Password
              <PasswordInput autoComplete="current-password" required value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </label>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide" disabled={busy}>
          {busy ? 'Signing in…' : challenge ? 'Verify' : 'Sign in'}
        </button>
        {challenge && <button type="button" className="link" onClick={restart}>Start over</button>}
        <p className="fine">Private company system. Your mail stays on company servers.</p>
      </form>
    </div>
  )
}
