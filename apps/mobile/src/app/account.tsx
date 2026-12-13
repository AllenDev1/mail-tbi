import { useState, type ReactNode } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Constants from 'expo-constants'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSession } from '../lib/session'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from '../components/Icon'
import { Avatar, Notice } from '../components/ui'
import { SECTION_TITLES, type SectionKey } from '../components/AccountSections'

/**
 * Account and security: a short list, like a phone's own settings. Each row opens one
 * section on its own page; together they are the web app's Account page.
 */
export default function AccountScreen() {
  const { c, s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { me, signOut } = useSession()
  const [signingOut, setSigningOut] = useState(false)
  const name = me.displayName || me.login
  const open = (section: SectionKey) => router.push({ pathname: '/security/[section]', params: { section } })

  function confirmSignOut() {
    Alert.alert('Sign out?', `You'll need your password to sign in to ${me.login} again.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: async () => { setSigningOut(true); await signOut() } },
    ])
  }

  return (
    <ScrollView contentContainerStyle={[s.page, { paddingBottom: insets.bottom + 32 }]} contentInsetAdjustmentBehavior="automatic">
      <View style={s.profile}>
        <Avatar name={name} seed={me.login} size={84} />
        <Text style={s.name} numberOfLines={1}>{name}</Text>
        <Text style={s.login} numberOfLines={1} selectable>{me.login}</Text>
      </View>

      {me.twoFactorRequired && (
        <Notice kind="error">The admin console needs two-step sign-in. Turn it on, then sign in again with your code.</Notice>
      )}

      <Group title="Security">
        <Row icon="shield" title={SECTION_TITLES['two-step']} detail="A code at each sign-in"
          badge={me.twoFactor ? 'On' : 'Off'} badgeOn={!!me.twoFactor} onPress={() => open('two-step')} />
        <Row icon="lock" title={SECTION_TITLES.password} detail="Change the password you sign in with" onPress={() => open('password')} />
        <Row icon="apps" title={SECTION_TITLES['mail-apps']} detail="Outlook, Apple Mail, Thunderbird" onPress={() => open('mail-apps')} />
        <Row icon="devices" title={SECTION_TITLES.devices} detail="Sign out on every computer and phone" onPress={() => open('devices')} last />
      </Group>

      {me.addresses.length > 1 && (
        <Group title="Mail">
          <Row icon="mail" title={SECTION_TITLES.addresses} detail={`${me.addresses.length} addresses reach you`} onPress={() => open('addresses')} last />
        </Group>
      )}

      <View style={s.group}>
        <Pressable onPress={confirmSignOut} disabled={signingOut} accessibilityRole="button" testID="signout"
          style={({ pressed }) => [s.signOut, pressed && { backgroundColor: c.sand }]}>
          <Icon name="logout" size={20} color={c.dangerInk} />
          <Text style={s.signOutText}>{signingOut ? 'Signing out…' : 'Sign out'}</Text>
        </Pressable>
      </View>

      <Text style={s.version}>TBI Mail {Constants.expoConfig?.version ?? ''}</Text>
    </ScrollView>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const { s } = useThemedStyles(makeStyles)
  return (
    <View style={{ gap: 8 }}>
      <Text style={s.groupTitle} accessibilityRole="header">{title}</Text>
      <View style={s.group}>{children}</View>
    </View>
  )
}

function Row({ icon, title, detail, badge, badgeOn, onPress, last }: {
  icon: IconName; title: string; detail: string; badge?: string; badgeOn?: boolean; onPress: () => void; last?: boolean
}) {
  const { c, s } = useThemedStyles(makeStyles)
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={badge ? `${title}, ${badge}` : title} accessibilityHint={detail}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: c.sand }]}>
      <View style={s.rowIcon}><Icon name={icon} size={20} color={c.ink2} /></View>
      <View style={[s.rowBody, !last && s.rowLine]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={s.rowTitle} numberOfLines={1}>{title}</Text>
          <Text style={s.rowDetail} numberOfLines={1}>{detail}</Text>
        </View>
        {!!badge && <Text style={[s.badge, !badgeOn && s.badgeOff]}>{badge}</Text>}
        <Icon name="chevronR" size={18} color={c.muted} />
      </View>
    </Pressable>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  page: { padding: 16, gap: 24 },
  profile: { alignItems: 'center', gap: 4, paddingTop: 8 },
  name: { fontSize: 22, fontWeight: '700', color: c.ink, marginTop: 10 },
  login: { fontSize: 15, color: c.muted },
  groupTitle: { fontSize: 13, fontWeight: '600', color: c.muted, textTransform: 'uppercase', letterSpacing: 0.6, paddingHorizontal: 16 },
  group: { backgroundColor: c.surface, borderRadius: 16, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14, minHeight: 64 },
  rowIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center' },
  // The divider starts at the text, not under the icon, as in the phone's own settings.
  rowBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'stretch', marginLeft: 14, paddingRight: 14 },
  rowLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  rowTitle: { fontSize: 16, fontWeight: '600', color: c.ink },
  rowDetail: { fontSize: 13, color: c.muted },
  badge: { fontSize: 12, fontWeight: '700', color: c.okInk, backgroundColor: c.okBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  badgeOff: { color: c.muted, backgroundColor: c.sand },
  signOut: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 54 },
  signOutText: { fontSize: 16, fontWeight: '600', color: c.dangerInk },
  version: { textAlign: 'center', color: c.muted, fontSize: 12 },
})
