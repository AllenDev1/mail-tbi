import { useCallback, useEffect, useState } from 'react'
import type { Me } from '@tbi/jmap'
import { api, mail, setUnauthorizedHandler } from './lib'
import { Login } from './components/Login'
import { MailApp } from './components/MailApp'

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)

  const signOut = useCallback(() => {
    mail.reset()
    setMe(null)
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(signOut)
    api.me().then(setMe, () => setMe(null))
  }, [signOut])

  if (me === undefined) {
    return <div className="splash"><img src="/logo-mark.webp" alt="" width={36} height={43} /></div>
  }
  if (me === null) return <Login onSignedIn={setMe} />
  return (
    <MailApp
      me={me}
      onMeChanged={() => api.me().then(setMe, () => {})}
      onSignedOutEverywhere={signOut}
      onSignOut={async () => {
        await api.logout().catch(() => {})
        signOut()
      }}
    />
  )
}
