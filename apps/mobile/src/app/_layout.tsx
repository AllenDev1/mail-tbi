import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Image, Platform, View } from 'react-native'
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import * as SystemUI from 'expo-system-ui'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { ApiError, type Me, type SignedIn } from '@tbi/jmap'
import {
  activate, addAccount, apiFor, listAccounts, loadAccounts, remember, setAccountEndedHandler, signOut as endSession,
  type StoredAccount,
} from '../lib/api'
import { SessionProvider, type AccountActions } from '../lib/session'
import { dark, useColors } from '../lib/theme'
import { LoginScreen } from '../components/Login'
import { SidebarHost } from '../components/Sidebar'
import { DialogHost } from '../components/Dialog'
import { Snackbar } from '../components/ui'

export default function RootLayout() {
  const c = useColors()
  // undefined while the stored session is checked, null when signed out.
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  // The accounts on this phone, and which one is on screen.
  const [accounts, setAccounts] = useState<StoredAccount[]>([])
  const [accountId, setAccountId] = useState<string | null>(null)

  /** Puts an account on screen. A 401 is left to the ended-session handler, which opens the next account. */
  const show = useCallback(async (id: string | null, quiet = false) => {
    if (!id) {
      setAccounts(listAccounts())
      setAccountId(null)
      setMe(null)
      return
    }
    try {
      const user = await activate(id)
      setAccounts(listAccounts())
      setAccountId(id)
      setMe(user)
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return
      if (!quiet) throw e
      setMe(null)
    }
  }, [])

  const actions = useMemo<AccountActions>(() => ({
    signOut: async (remote = true) => show(await endSession(remote), true),
    switchAccount: (id) => show(id),
    addSignedIn: async (r: SignedIn) => {
      const id = await addAccount(r)
      setAccounts(listAccounts())
      setAccountId(id)
      setMe(r.user)
    },
  }), [show])

  useEffect(() => {
    // The server ended a session (expired, signed out everywhere, password changed). Another
    // account on screen just loses it from the list; the one on screen gives way to the next.
    setAccountEndedHandler((_, wasActive) => {
      setAccounts(listAccounts())
      if (wasActive) void show(listAccounts()[0]?.id ?? null, true)
    })
    void loadAccounts().then(async (id) => {
      await show(id, true)
      // Keeps the other accounts' sessions in use, their names current, and drops any that ended.
      for (const a of listAccounts()) {
        if (a.id !== id) apiFor(a.id).me().then((u) => remember(a.id, u)).then(() => setAccounts(listAccounts()), () => {})
      }
    })
  }, [show])

  // The window behind the app: on Android it showed as a white strip under the gesture bar.
  useEffect(() => { SystemUI.setBackgroundColorAsync(c.surface).catch(() => {}) }, [c])

  const navTheme = useMemo(() => {
    const base = c === dark ? DarkTheme : DefaultTheme
    return { ...base, colors: { ...base.colors, primary: c.link, background: c.surface, card: c.surface, text: c.ink, border: c.line } }
  }, [c])

  let body
  if (me === undefined) {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24, backgroundColor: c.paper }}>
        <Image source={require('../../assets/logo-mark.png')} style={{ width: 60, height: 72 }} resizeMode="contain" />
        <ActivityIndicator color={c.coral} />
      </View>
    )
  } else if (me === null || !accountId) {
    body = <LoginScreen onSignedIn={actions.addSignedIn} />
  } else {
    body = (
      // Keyed by account: switching starts the app afresh on the inbox, with nothing left from the last account.
      <SessionProvider key={accountId} me={me} setMe={setMe} accounts={accounts} accountId={accountId} actions={actions}>
        {/* The mailbox sidebar sits behind the app; opening it moves the whole app aside. */}
        <SidebarHost>
        {/* Each header matches its screen's background, so the bar and the page read as one surface. */}
        <Stack screenOptions={{
          headerStyle: { backgroundColor: c.surface },
          headerTintColor: c.link,
          headerTitleStyle: { color: c.ink, fontWeight: '700' },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: c.surface },
        }}>
          <Stack.Screen name="index" options={{ headerShown: Platform.OS === 'ios', title: 'Inbox' }} />
          <Stack.Screen name="thread/[id]" options={{ title: '' }} />
          {/* iOS pushes the composer so it zooms out of the Compose button and back into it: presented as a modal,
              it slid up instead of zooming. Android keeps the slide-up modal. */}
          <Stack.Screen name="compose" options={{ presentation: Platform.OS === 'ios' ? 'card' : 'modal', headerBackVisible: false, title: 'New message' }} />
          <Stack.Screen name="account" options={{ title: 'Account', presentation: 'card', headerStyle: { backgroundColor: c.paper }, contentStyle: { backgroundColor: c.paper } }} />
          <Stack.Screen name="security/[section]" options={{ title: '', headerStyle: { backgroundColor: c.paper }, contentStyle: { backgroundColor: c.paper } }} />
          <Stack.Screen name="add-account" options={{ presentation: 'modal', headerShown: false, contentStyle: { backgroundColor: c.paper } }} />
        </Stack>
        <Snackbar />
        </SidebarHost>
      </SessionProvider>
    )
  }

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.paper }}>
      <SafeAreaProvider>
        <ThemeProvider value={navTheme}>
          <StatusBar style="auto" />
          {body}
          <DialogHost />
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}
