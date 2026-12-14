import { useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Constants from 'expo-constants'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSession } from '../lib/session'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from '../components/Icon'
import { Avatar, Notice } from '../components/ui'
import { SECTION_TITLES, type SectionKey } from '../components/AccountSections'
import { alert } from '../components/Dialog'

/** Account and security: who you are, then a short settings list. Each row opens its own page. */
export default function AccountScreen() {
  const { s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { me, accounts, signOut } = useSession()
  const [signingOut, setSigningOut] = useState(false)
  const name = me.displayName || me.login
  const open = (section: SectionKey) => router.push({ pathname: '/security/[section]', params: { section } })

  function confirmSignOut() {
    const others = accounts.length > 1 ? ' Your other accounts on this phone stay signed in.' : ''
    alert('Sign out?', `You'll need your password to sign in to ${me.login} again.${others}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: async () => { setSigningOut(true); await signOut() } },
    ])
  }

  return (
    <ScrollView contentContainerStyle={[s.page, { paddingBottom: insets.bottom + 32 }]} contentInsetAdjustmentBehavior="automatic">
      <View style={[s.group, s.profile]}>
        <Avatar name={name} seed={me.login} size={56} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.name} numberOfLines={1}>{name}</Text>
          <Text style={s.login} numberOfLines={1} selectable>{me.login}</Text>
        </View>
      </View>

      {me.twoFactorRequired && (
        <Notice kind="error">The admin console needs two-step sign-in. Turn it on, then sign in again with your code.</Notice>
      )}

      <Group>
        <Row icon="bell" title={SECTION_TITLES.notifications} onPress={() => open('notifications')} />
      </Group>

      <Group>
        <Row icon="shield" title={SECTION_TITLES['two-step']} value={me.twoFactor ? 'On' : 'Off'} onPress={() => open('two-step')} />
        <Row icon="lock" title={SECTION_TITLES.password} onPress={() => open('password')} />
        <Row icon="apps" title={SECTION_TITLES['mail-apps']} onPress={() => open('mail-apps')} />
        <Row icon="devices" title={SECTION_TITLES.devices} onPress={() => open('devices')} />
        {me.addresses.length > 1 && (
          <Row icon="mail" title={SECTION_TITLES.addresses} value={String(me.addresses.length)} onPress={() => open('addresses')} />
        )}
      </Group>

      <Group>
        <Row icon="logout" title={signingOut ? 'Signing out…' : 'Sign out'} danger onPress={confirmSignOut} testID="signout" />
      </Group>

      <Text style={s.version}>TBI Mail {Constants.expoConfig?.version ?? ''}</Text>
    </ScrollView>
  )
}

function Group({ children }: { children: ReactNode }) {
  const { s } = useThemedStyles(makeStyles)
  return <View style={s.group}>{children}</View>
}

function Row({ icon, title, value, danger, onPress, testID }: {
  icon: IconName; title: string; value?: string; danger?: boolean; onPress: () => void; testID?: string
}) {
  const { c, s } = useThemedStyles(makeStyles)
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={value ? `${title}, ${value}` : title} testID={testID}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: c.sand }]}>
      <Icon name={icon} size={20} color={danger ? c.dangerInk : c.link} />
      <Text style={[s.rowTitle, danger && { color: c.dangerInk }]} numberOfLines={1}>{title}</Text>
      {!!value && <Text style={s.rowValue}>{value}</Text>}
      {!danger && <Icon name="chevronR" size={18} color={c.muted} />}
    </Pressable>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  page: { padding: 16, gap: 20 },
  // A card like the settings below it: avatar on the left, name and address beside it.
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16 },
  name: { fontSize: 18, fontWeight: '700', color: c.ink },
  login: { fontSize: 15, color: c.muted },
  group: { backgroundColor: c.surface, borderRadius: 16, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54, paddingHorizontal: 16 },
  rowTitle: { flex: 1, fontSize: 16, color: c.ink },
  rowValue: { fontSize: 15, color: c.muted },
  version: { textAlign: 'center', color: c.muted, fontSize: 12 },
})
