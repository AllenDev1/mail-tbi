import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ActivityIndicator, Alert, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Constants from 'expo-constants'
import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { AppPassword, MailServerSettings, NewAppPassword } from '@tbi/jmap'
import { api } from '../lib/api'
import { errorText } from '../lib/errors'
import { useSession } from '../lib/session'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from '../components/Icon'
import { Avatar, Button, Field, Input, Notice, PasswordInput } from '../components/ui'

/** Account and security: the same settings as the web app's Account page. */
export default function AccountScreen() {
  const { s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const { me, setMe, signOut } = useSession()
  const [signingOut, setSigningOut] = useState(false)

  const reloadMe = useCallback(() => { api.me().then(setMe).catch(() => {}) }, [setMe])

  function confirmSignOut() {
    Alert.alert('Sign out?', `You'll need your password to sign in to ${me.login} again.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: async () => { setSigningOut(true); await signOut() } },
    ])
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={100}>
      <ScrollView contentContainerStyle={[s.page, { paddingBottom: insets.bottom + 32 }]} keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive" contentInsetAdjustmentBehavior="automatic">
        <View style={s.profile}>
          <Avatar name={me.displayName || me.login} seed={me.login} size={64} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.name} numberOfLines={1}>{me.displayName || me.login}</Text>
            <Text style={s.muted} numberOfLines={1} selectable>{me.login}</Text>
          </View>
        </View>
        {me.addresses.length > 1 && (
          <Section icon="mail" title="Your addresses">
            <Text style={s.p}>Mail sent to any of these reaches you, and you can send from each of them.</Text>
            {me.addresses.map((a) => <Text key={a} style={s.address} selectable>{a}</Text>)}
          </Section>
        )}
        {me.twoFactorRequired && (
          <Notice kind="error">The admin console needs two-step sign-in. Turn it on below, then sign in again with your code.</Notice>
        )}
        <TwoFactor onChanged={reloadMe} />
        <MailApps login={me.login} twoFactor={!!me.twoFactor} />
        <ChangePassword />
        <Devices onDone={() => signOut(false)} />
        <Button title={signingOut ? 'Signing out…' : 'Sign out'} icon="logout" variant="danger" busy={signingOut} onPress={confirmSignOut} testID="signout" />
        <Text style={s.version}>TBI Mail {Constants.expoConfig?.version ?? ''}</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

function Section({ icon, title, badge, badgeOn, children }: { icon: IconName; title: string; badge?: string; badgeOn?: boolean; children: ReactNode }) {
  const { c, s } = useThemedStyles(makeStyles)
  return (
    <View style={s.card}>
      <View style={s.cardHead}>
        <View style={s.cardIcon}><Icon name={icon} size={18} color={c.ink2} /></View>
        <Text style={s.cardTitle} accessibilityRole="header">{title}</Text>
        {!!badge && <Text style={[s.badge, !badgeOn && s.badgeOff]}>{badge}</Text>}
      </View>
      {children}
    </View>
  )
}

function useRunner() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await fn() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }, [])
  return { busy, error, setError, run }
}

async function copy(text: string, notify: (t: string) => void, what = 'Copied') {
  await Clipboard.setStringAsync(text)
  Haptics.selectionAsync().catch(() => {})
  notify(what)
}

// ------------------------------------------------------------ password

function ChangePassword() {
  const { s } = useThemedStyles(makeStyles)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [done, setDone] = useState(false)
  const { busy, error, setError, run } = useRunner()

  function submit() {
    setDone(false)
    if (!current || !next) return setError('Fill in your current and new password.')
    if (next.length < 12) return setError('The new password needs at least 12 characters.')
    if (next !== again) return setError('The new passwords do not match.')
    void run(async () => {
      await api.changePassword(current, next)
      setCurrent(''); setNext(''); setAgain('')
      setDone(true)
    })
  }

  return (
    <Section icon="lock" title="Password">
      <Field label="Current password">
        <PasswordInput value={current} onChangeText={setCurrent} textContentType="password" autoComplete="current-password" />
      </Field>
      <Field label="New password" hint="At least 12 characters. A short sentence is easier to remember than symbols.">
        <PasswordInput value={next} onChangeText={setNext} textContentType="newPassword" autoComplete="new-password" />
      </Field>
      <Field label="New password again">
        <PasswordInput value={again} onChangeText={setAgain} textContentType="newPassword" autoComplete="new-password" onSubmitEditing={submit} />
      </Field>
      {!!error && <Notice kind="error">{error}</Notice>}
      {done && (
        <Notice kind="ok">
          Password changed. Your other devices have been signed out and your app passwords removed: sign in again with
          the new password, and give your mail apps new app passwords.
        </Notice>
      )}
      <Button variant="primary" title={busy ? 'Saving…' : 'Change password'} busy={busy} onPress={submit} style={s.alignStart} />
    </Section>
  )
}

// ----------------------------------------------------------- two-step

type Step =
  | { s: 'loading' }
  | { s: 'off' }
  | { s: 'password' }
  | { s: 'scan'; secret: string; uri: string }
  | { s: 'codes'; codes: string[] }
  | { s: 'on'; left: number }
  | { s: 'disable'; left: number }

function TwoFactor({ onChanged }: { onChanged: () => void }) {
  const { c, s } = useThemedStyles(makeStyles)
  const { notify } = useSession()
  const [step, setStep] = useState<Step>({ s: 'loading' })
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const { busy, error, setError, run } = useRunner()

  const load = useCallback(() => api.twoFactorStatus().then(
    (st) => setStep(st.enabled ? { s: 'on', left: st.recoveryCodesLeft } : { s: 'off' }),
    (e) => setError(errorText(e)),
  ), [setError])
  useEffect(() => { void load() }, [load])

  const begin = () => run(async () => {
    const r = await api.twoFactorSetup(password)
    setPassword('')
    setStep({ s: 'scan', ...r })
  })
  const confirmCode = () => run(async () => {
    const r = await api.twoFactorEnable(code.replace(/\s/g, ''))
    setCode('')
    setStep({ s: 'codes', codes: r.recoveryCodes })
    onChanged()
  })
  const disable = () => run(async () => {
    await api.twoFactorDisable(password, code.replace(/\s/g, ''))
    setPassword(''); setCode('')
    setStep({ s: 'off' })
    onChanged()
  })
  const cancel = (to: Step) => { setPassword(''); setCode(''); setError(''); setStep(to) }

  async function openAuthenticator(uri: string) {
    try {
      await Linking.openURL(uri)
    } catch {
      setError('No authenticator app on this phone opened the key. Copy the key and add it in the app by hand.')
    }
  }

  const on = step.s === 'on' || step.s === 'disable'
  return (
    <Section icon="shield" title="Two-step sign-in" badge={on ? 'On' : step.s === 'off' ? 'Off' : undefined} badgeOn={on}>
      {!!error && <Notice kind="error">{error}</Notice>}
      {step.s === 'loading' && !error && <ActivityIndicator color={c.coral} />}

      {step.s === 'off' && (
        <>
          <Text style={s.p}>
            Ask for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator,
            1Password…) when you sign in, so a stolen password alone is not enough.
          </Text>
          <Text style={s.small}>
            Once it is on, your password stops working in other mail apps (Outlook, Apple Mail): give each of them an
            app password instead (see Mail apps below).
          </Text>
          <Button variant="primary" title="Set up" onPress={() => setStep({ s: 'password' })} style={s.alignStart} />
        </>
      )}

      {step.s === 'password' && (
        <>
          <Field label="Confirm your password">
            <PasswordInput autoFocus value={password} onChangeText={setPassword} onSubmitEditing={begin} textContentType="password" />
          </Field>
          <View style={s.buttons}>
            <Button variant="primary" title="Continue" busy={busy} onPress={begin} />
            <Button title="Cancel" onPress={() => cancel({ s: 'off' })} />
          </View>
        </>
      )}

      {step.s === 'scan' && (
        <>
          <Text style={s.p}>1. Add this account to your authenticator app.</Text>
          <Button title="Open in authenticator app" icon="link" onPress={() => openAuthenticator(step.uri)} style={s.alignStart} />
          <Text style={s.small}>Or add it by hand with this key:</Text>
          <Pressable onPress={() => copy(step.secret, notify, 'Key copied')} style={s.secret} accessibilityRole="button" accessibilityLabel="Copy key">
            <Text style={s.secretText} selectable>{step.secret.match(/.{1,4}/g)?.join(' ')}</Text>
            <Icon name="copy" size={18} color={c.muted} />
          </Pressable>
          <Field label="2. Type the 6-digit code it shows">
            <Input keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" placeholder="123456"
              value={code} onChangeText={setCode} onSubmitEditing={confirmCode} />
          </Field>
          <View style={s.buttons}>
            <Button variant="primary" title="Turn on" busy={busy} onPress={confirmCode} />
            <Button title="Cancel" onPress={() => cancel({ s: 'off' })} />
          </View>
        </>
      )}

      {step.s === 'codes' && (
        <>
          <Notice kind="ok">Two-step sign-in is on. Your other devices have been signed out.</Notice>
          <Text style={s.p}>
            <Text style={{ fontWeight: '700' }}>Save these recovery codes</Text> somewhere safe, like a password manager.
            Each one works once if you lose your phone. They will not be shown again.
          </Text>
          <View style={s.codes}>
            {step.codes.map((cd) => <Text key={cd} style={s.code} selectable>{cd}</Text>)}
          </View>
          <View style={s.buttons}>
            <Button title="Copy codes" icon="copy" onPress={() => copy(step.codes.join('\n'), notify, 'Recovery codes copied')} />
            <Button variant="primary" title="I've saved them" onPress={() => void load()} />
          </View>
        </>
      )}

      {step.s === 'on' && (
        <>
          <Text style={s.p}>You&apos;ll be asked for a code from your authenticator app at each sign-in.</Text>
          {step.left <= 3
            ? <Notice kind="warn">{step.left} recovery code{step.left === 1 ? '' : 's'} left. Turn two-step sign-in off and on again to get new ones.</Notice>
            : <Text style={s.small}>{step.left} recovery codes left.</Text>}
          <Button title="Turn off" onPress={() => setStep({ s: 'disable', left: step.left })} style={s.alignStart} />
        </>
      )}

      {step.s === 'disable' && (
        <>
          <Field label="Password">
            <PasswordInput autoFocus value={password} onChangeText={setPassword} textContentType="password" />
          </Field>
          <Field label="Code from your app (or a recovery code)">
            <Input autoComplete="one-time-code" textContentType="oneTimeCode" autoCapitalize="none" value={code} onChangeText={setCode} onSubmitEditing={disable} />
          </Field>
          <View style={s.buttons}>
            <Button variant="danger" title="Turn off" busy={busy} onPress={disable} />
            <Button title="Cancel" onPress={() => cancel({ s: 'on', left: step.left })} />
          </View>
        </>
      )}
    </Section>
  )
}

// ----------------------------------------------------------- mail apps

type AppStep = { s: 'list' } | { s: 'create' } | { s: 'created'; created: NewAppPassword }

function MailApps({ login, twoFactor }: { login: string; twoFactor: boolean }) {
  const { c, s } = useThemedStyles(makeStyles)
  const { notify } = useSession()
  const [list, setList] = useState<AppPassword[] | null>(null)
  const [server, setServer] = useState<MailServerSettings | null>(null)
  const [step, setStep] = useState<AppStep>({ s: 'list' })
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const { busy, error, setError, run } = useRunner()

  const load = useCallback(() => api.appPasswords().then(
    (r) => { setList(r.appPasswords); setServer(r.server) },
    (e) => setError(errorText(e)),
  ), [setError])
  useEffect(() => { void load() }, [load])

  const create = () => {
    if (!name.trim()) return setError('Give it a name, like "Outlook on my laptop".')
    void run(async () => {
      const created = await api.createAppPassword(name.trim(), password)
      setName(''); setPassword('')
      setStep({ s: 'created', created })
      await load()
    })
  }

  const remove = (a: AppPassword) => Alert.alert(`Remove "${a.name}"?`, 'The app using it stops getting mail until you give it a new one.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => void run(async () => { await api.deleteAppPassword(a.id); await load() }) },
  ])

  return (
    <Section icon="apps" title="Mail apps">
      <Text style={s.p}>
        {twoFactor
          ? 'With two-step sign-in on, your password does not work in Outlook, Apple Mail or Thunderbird. Create an app password for each and enter it there instead.'
          : 'Outlook, Apple Mail and Thunderbird can use your password, but an app password for each is safer: you can remove one (say, for a lost laptop) without changing your password.'}
      </Text>
      <Text style={s.small}>App passwords do not work for signing in to this app. Changing your password removes them all.</Text>
      {!!error && <Notice kind="error">{error}</Notice>}
      {list === null && !error && <ActivityIndicator color={c.coral} />}

      {list && step.s !== 'created' && list.length > 0 && (
        <View style={s.list}>
          {list.map((a) => (
            <View key={a.id} style={s.listRow}>
              <View style={{ flex: 1 }}>
                <Text style={s.listTitle}>{a.name}</Text>
                <Text style={s.small}>Created {new Date(a.createdAt).toLocaleDateString()}</Text>
              </View>
              <Button small variant="danger" title="Remove" disabled={busy} onPress={() => remove(a)} />
            </View>
          ))}
        </View>
      )}
      {list && step.s === 'list' && list.length === 0 && <Text style={s.small}>No app passwords yet.</Text>}

      {step.s === 'list' && list && (
        <Button title="Create app password" icon="plus" onPress={() => setStep({ s: 'create' })} style={s.alignStart} />
      )}

      {step.s === 'create' && (
        <>
          <Field label="Name, to recognise it later">
            <Input autoFocus maxLength={64} placeholder="Outlook on my laptop" value={name} onChangeText={setName} />
          </Field>
          <Field label="Confirm your password">
            <PasswordInput value={password} onChangeText={setPassword} textContentType="password" onSubmitEditing={create} />
          </Field>
          <View style={s.buttons}>
            <Button variant="primary" title={busy ? 'Creating…' : 'Create'} busy={busy} onPress={create} />
            <Button title="Cancel" onPress={() => { setStep({ s: 'list' }); setPassword(''); setError('') }} />
          </View>
        </>
      )}

      {step.s === 'created' && (
        <>
          <Notice kind="ok">App password for &quot;{step.created.name}&quot; created. Enter it in the app now: it will not be shown again.</Notice>
          <Pressable onPress={() => copy(step.created.password, notify, 'App password copied')} style={s.secret} accessibilityRole="button" accessibilityLabel="Copy app password">
            <Text style={s.secretText} selectable>{step.created.password}</Text>
            <Icon name="copy" size={18} color={c.muted} />
          </Pressable>
          <Text style={s.small}>Most apps find the server settings by themselves. If one asks, use these:</Text>
          {server && (
            <View style={s.list}>
              <Setting label="User name" value={login} />
              <Setting label="Incoming (IMAP)" value={`${server.host}, port ${server.imapPort}, SSL/TLS`} />
              <Setting label="Outgoing (SMTP)" value={`${server.host}, port ${server.smtpPort}, SSL/TLS (or ${server.submissionPort}, STARTTLS)`} />
            </View>
          )}
          <Button variant="primary" title="Done" onPress={() => setStep({ s: 'list' })} style={s.alignStart} />
        </>
      )}
    </Section>
  )
}

function Setting({ label, value }: { label: string; value: string }) {
  const { s } = useThemedStyles(makeStyles)
  return (
    <View style={s.listRow}>
      <Text style={[s.small, { width: 110 }]}>{label}</Text>
      <Text style={[s.p, { flex: 1 }]} selectable>{value}</Text>
    </View>
  )
}

// -------------------------------------------------------------- devices

function Devices({ onDone }: { onDone: () => void }) {
  const { s } = useThemedStyles(makeStyles)
  const { busy, error, run } = useRunner()
  const all = () => Alert.alert('Sign out everywhere?', 'This signs you out of TBI Mail on every computer and phone, including this one.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out everywhere', style: 'destructive', onPress: () => void run(async () => { await api.logoutAll(); onDone() }) },
  ])
  return (
    <Section icon="devices" title="Devices">
      <Text style={s.p}>Lost a phone or used a shared computer? Sign out everywhere, then sign in again here.</Text>
      <Text style={s.small}>Mail apps that use an app password stay signed in: remove their app password above. Sessions also end by themselves after a week without use.</Text>
      {!!error && <Notice kind="error">{error}</Notice>}
      <Button title="Sign out everywhere" busy={busy} onPress={all} style={s.alignStart} />
    </Section>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  page: { padding: 16, gap: 16 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 8 },
  name: { fontSize: 22, fontWeight: '700', color: c.ink },
  muted: { color: c.muted, fontSize: 15 },
  card: { backgroundColor: c.surface, borderRadius: 16, padding: 16, gap: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardIcon: { width: 32, height: 32, borderRadius: 8, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { flex: 1, fontSize: 17, fontWeight: '700', color: c.ink },
  badge: { fontSize: 12, fontWeight: '700', color: c.okInk, backgroundColor: c.okBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  p: { fontSize: 15, lineHeight: 21, color: c.ink },
  small: { fontSize: 13, lineHeight: 18, color: c.muted },
  address: { fontSize: 15, color: c.ink, fontWeight: '500' },
  alignStart: { alignSelf: 'flex-start' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  secret: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: c.sand, borderRadius: 12, padding: 14 },
  secretText: { flex: 1, fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 16, color: c.ink, letterSpacing: 0.5 },
  codes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  code: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 15, color: c.ink, backgroundColor: c.sand, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, overflow: 'hidden' },
  list: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  listTitle: { fontSize: 15, fontWeight: '600', color: c.ink },
  badgeOff: { color: c.muted, backgroundColor: c.sand },
  version: { textAlign: 'center', color: c.muted, fontSize: 12 },
})
