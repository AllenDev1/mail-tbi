import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, AppState, View } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import type { Mailbox, Me } from '@tbi/jmap'
import { api, loadToken, setUnauthorizedHandler, signOut } from './src/api'
import { ComposeScreen, ListScreen, LoginScreen, ThreadScreen, composeReply, type ComposeInit } from './src/screens'
import { useColors } from './src/theme'

type Screen =
  | { name: 'list' }
  | { name: 'thread'; threadId: string; mailbox?: Mailbox }
  | { name: 'compose'; init: ComposeInit; back: Screen }

const POLL_MS = 60_000 // refresh while open; push notifications are a later phase

export default function App() {
  const colors = useColors()
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  const [screen, setScreen] = useState<Screen>({ name: 'list' })
  const [tick, setTick] = useState(0)

  const reset = useCallback(() => {
    setMe(null)
    setScreen({ name: 'list' })
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(reset)
    loadToken().then((has) => (has ? api.me().then(setMe, () => setMe(null)) : setMe(null)))
  }, [reset])

  // Refresh on return to the foreground and periodically while open.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') setTick((t) => t + 1) })
    const timer = setInterval(() => { if (AppState.currentState === 'active') setTick((t) => t + 1) }, POLL_MS)
    return () => { sub.remove(); clearInterval(timer) }
  }, [])

  let body
  if (me === undefined) body = <ActivityIndicator style={{ flex: 1 }} color={colors.crimson} />
  else if (me === null) body = <LoginScreen onSignedIn={setMe} />
  else if (screen.name === 'thread') {
    body = <ThreadScreen threadId={screen.threadId} mailbox={screen.mailbox} me={me}
      onBack={() => { setScreen({ name: 'list' }); setTick((t) => t + 1) }}
      onReply={(e) => setScreen({ name: 'compose', init: composeReply(e), back: screen })} />
  } else if (screen.name === 'compose') {
    body = <ComposeScreen init={screen.init} me={me} onClose={(sent) => { setScreen(sent ? { name: 'list' } : screen.back); if (sent) setTick((t) => t + 1) }} />
  } else {
    body = <ListScreen me={me} tick={tick}
      onOpen={(threadId, mailbox) => setScreen({ name: 'thread', threadId, mailbox })}
      onCompose={() => setScreen({ name: 'compose', init: {}, back: { name: 'list' } })}
      onSignOut={async () => { await signOut(); reset() }} />
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.paper }}>
        <StatusBar style="auto" />
        <View style={{ flex: 1 }}>{body}</View>
      </SafeAreaView>
    </SafeAreaProvider>
  )
}
