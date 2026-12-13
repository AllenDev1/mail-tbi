import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Image, Platform, View } from 'react-native'
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import * as SystemUI from 'expo-system-ui'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import type { Me } from '@tbi/jmap'
import { api, loadToken, setUnauthorizedHandler, signOut as endSession } from '../lib/api'
import { SessionProvider } from '../lib/session'
import { dark, useColors } from '../lib/theme'
import { LoginScreen } from '../components/Login'
import { SidebarHost } from '../components/Sidebar'
import { DialogHost } from '../components/Dialog'
import { Snackbar } from '../components/ui'

export default function RootLayout() {
  const c = useColors()
  // undefined while the stored session is checked, null when signed out.
  const [me, setMe] = useState<Me | null | undefined>(undefined)

  const signOut = useCallback(async (remote = true) => {
    await endSession(remote)
    setMe(null)
  }, [])

  useEffect(() => {
    // The server ended the session (expired, signed out everywhere, password changed).
    setUnauthorizedHandler(() => { void signOut(false) })
    loadToken().then((has) => (has ? api.me().then(setMe, () => setMe(null)) : setMe(null)))
  }, [signOut])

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
  } else if (me === null) {
    body = <LoginScreen onSignedIn={setMe} />
  } else {
    body = (
      <SessionProvider me={me} setMe={setMe} signOut={signOut}>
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
