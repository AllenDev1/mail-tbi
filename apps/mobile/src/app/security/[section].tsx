import { useCallback } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from 'react-native'
import { Stack, useLocalSearchParams } from 'expo-router'
import { useHeaderHeight } from 'expo-router/react-navigation'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { api } from '../../lib/api'
import { useSession } from '../../lib/session'
import { Addresses, ChangePassword, Devices, MailApps, NotificationSettings, SECTION_TITLES, TwoFactor, type SectionKey } from '../../components/AccountSections'
import { EmptyState } from '../../components/ui'

/** One page of account settings, opened from the Account list. */
export default function SecuritySection() {
  const { section } = useLocalSearchParams<{ section: string }>()
  const insets = useSafeAreaInsets()
  const headerHeight = useHeaderHeight()
  const { me, setMe, signOut } = useSession()
  const reloadMe = useCallback(() => { api.me().then(setMe).catch(() => {}) }, [setMe])

  const key = section as SectionKey
  const title = SECTION_TITLES[key]
  let body
  switch (key) {
    case 'two-step': body = <TwoFactor onChanged={reloadMe} />; break
    case 'password': body = <ChangePassword />; break
    case 'mail-apps': body = <MailApps login={me.login} twoFactor={!!me.twoFactor} />; break
    case 'devices': body = <Devices onDone={() => signOut(false)} />; break
    case 'addresses': body = <Addresses addresses={me.addresses} />; break
    case 'notifications': body = <NotificationSettings />; break
    default: body = <EmptyState icon="shield" title="Not found" body="This setting does not exist." />
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ title: title ?? '' }} />
      <ScrollView contentContainerStyle={[s.page, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive" contentInsetAdjustmentBehavior="automatic">
        {body}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const s = StyleSheet.create({
  page: { padding: 16, gap: 16 },
})
