import { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator, Alert, FlatList, Image, KeyboardAvoidingView, Platform, Pressable, RefreshControl,
  ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native'
import {
  assess, displayName, formatAddressList, parseAddressList, quote, replySubject, shortDate, textOf,
  type Email, type EmailSummary, type Mailbox, type Me,
} from '@tbi/jmap'
import { mail, signIn, verifySignIn } from './api'
import { useThemedStyles, type Colors } from './theme'

const COMPANY_NAMES = ['The Brilliant Ideas', 'Brilliant Ideas']
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

// ------------------------------------------------------------------- login

export function LoginScreen({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const { c, s } = useThemedStyles(makeStyles)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Set after a correct password when the account uses two-step sign-in.
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')

  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (challenge) return onSignedIn(await verifySignIn(challenge, code))
      const r = await signIn(email.trim(), password)
      if ('challenge' in r) {
        setChallenge(r.challenge)
        setPassword('')
        setBusy(false)
        return
      }
      onSignedIn(r.user)
    } catch (e) {
      setError(errorText(e))
      setCode('')
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView style={s.login} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Image source={require('../assets/brand-icon.png')} style={s.logo} />
      <Text style={s.h1}>Sign in to Mail</Text>
      {challenge ? (
        <>
          <Text style={s.muted}>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</Text>
          <TextInput placeholderTextColor={c.muted} style={s.input} placeholder="123456" autoFocus keyboardType="number-pad" autoComplete="one-time-code"
            textContentType="oneTimeCode" value={code} onChangeText={setCode} onSubmitEditing={submit} />
        </>
      ) : (
        <>
          <Text style={s.muted}>Use your company email address and password.</Text>
          <TextInput placeholderTextColor={c.muted} style={s.input} placeholder="you@thebrilliantideas.com" autoCapitalize="none" autoComplete="email"
            keyboardType="email-address" textContentType="username" value={email} onChangeText={setEmail} />
          <TextInput placeholderTextColor={c.muted} style={s.input} placeholder="Password" secureTextEntry textContentType="password"
            value={password} onChangeText={setPassword} onSubmitEditing={submit} />
        </>
      )}
      {!!error && <Text style={s.error}>{error}</Text>}
      <Pressable style={[s.btn, busy && { opacity: 0.6 }]} disabled={busy} onPress={submit}>
        <Text style={s.btnText}>{busy ? 'Signing in…' : challenge ? 'Verify' : 'Sign in'}</Text>
      </Pressable>
      {!!challenge && (
        <Pressable onPress={() => { setChallenge(''); setCode(''); setError('') }} hitSlop={10}>
          <Text style={[s.muted, { textAlign: 'center', marginTop: 14 }]}>Start over</Text>
        </Pressable>
      )}
      <Text style={[s.muted, { textAlign: 'center', marginTop: 16, fontSize: 12 }]}>
        Private company system. Your mail stays on company servers.
      </Text>
    </KeyboardAvoidingView>
  )
}

// ------------------------------------------------------------------ list

const ROLE_ORDER = ['inbox', 'sent', 'drafts', 'archive', 'junk', 'trash']
const ROLE_LABEL: Record<string, string> = { inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', archive: 'Archive', junk: 'Spam', trash: 'Trash' }

export function ListScreen({ me, tick, onOpen, onCompose, onSignOut }: {
  me: Me; tick: number; onOpen: (threadId: string, mailbox?: Mailbox) => void; onCompose: () => void; onSignOut: () => void
}) {
  const { c, s } = useThemedStyles(makeStyles)
  const [boxes, setBoxes] = useState<Mailbox[]>([])
  const [current, setCurrent] = useState<Mailbox>()
  const [emails, setEmails] = useState<EmailSummary[]>([])
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const all = await mail.mailboxes(true)
      const sorted = [...all].sort((a, b) => rank(a) - rank(b))
      setBoxes(sorted)
      const box = current ? all.find((m) => m.id === current.id) : all.find((m) => m.role === 'inbox')
      setCurrent(box)
      const r = await mail.query({ mailboxId: query ? undefined : box?.id, text: query || undefined, limit: 50 })
      setEmails(r.emails)
      setError('')
    } catch (e) {
      setError(errorText(e))
    }
  }, [current, query])

  // load() sets state only after awaiting the server, not synchronously.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [load, tick])

  return (
    <View style={s.fill}>
      <View style={s.header}>
        <Image source={require('../assets/brand-icon.png')} style={s.smallLogo} />
        <TextInput placeholderTextColor={c.muted} style={s.search} placeholder="Search mail" value={query} onChangeText={setQuery}
          returnKeyType="search" onSubmitEditing={load} clearButtonMode="while-editing" />
        <Pressable onPress={() => Alert.alert(me.displayName || me.login, me.login, [
          { text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: onSignOut },
        ])}>
          <View style={s.avatar}><Text style={s.avatarText}>{(me.displayName || me.login)[0].toUpperCase()}</Text></View>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chips} contentContainerStyle={{ paddingHorizontal: 12, gap: 8 }}>
        {boxes.map((b) => {
          const active = b.id === current?.id && !query
          return (
            <Pressable key={b.id} onPress={() => { setQuery(''); setCurrent(b) }} style={[s.chip, active && s.chipActive]}>
              <Text style={[s.chipText, active && s.chipTextActive]}>
                {b.role ? ROLE_LABEL[b.role] ?? b.name : b.name}{b.unreadThreads && b.role !== 'sent' ? ` ${b.unreadThreads}` : ''}
              </Text>
            </Pressable>
          )
        })}
      </ScrollView>
      {!!error && <Text style={[s.error, { padding: 12 }]}>{error}</Text>}
      <FlatList
        data={emails}
        keyExtractor={(e) => e.id}
        refreshControl={<RefreshControl tintColor={c.muted} refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false) }} />}
        ListEmptyComponent={<Text style={[s.muted, { textAlign: 'center', marginTop: 60 }]}>No messages</Text>}
        renderItem={({ item: e }) => {
          const unread = !e.keywords.$seen
          const outgoing = current?.role === 'sent' || current?.role === 'drafts'
          return (
            <Pressable style={s.row} onPress={() => onOpen(e.threadId, current)}>
              <View style={[s.avatar, { backgroundColor: unread ? c.blue : c.line }]}>
                <Text style={s.avatarText}>{displayName((outgoing ? e.to : e.from)?.[0])[0]?.toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <View style={s.rowTop}>
                  <Text numberOfLines={1} style={[s.who, unread && s.bold]}>
                    {outgoing ? `To: ${displayName(e.to?.[0])}` : displayName(e.from?.[0])}
                  </Text>
                  <Text style={[s.date, unread && s.bold]}>{shortDate(e.receivedAt)}</Text>
                </View>
                <Text numberOfLines={1} style={[s.subject, unread && s.bold]}>{e.subject || '(no subject)'}</Text>
                <Text numberOfLines={1} style={s.muted}>{e.preview}</Text>
              </View>
              {!!e.keywords.$flagged && <Text style={{ color: c.gold, fontSize: 18 }}>★</Text>}
            </Pressable>
          )
        }}
      />
      <Pressable style={s.fab} onPress={onCompose}><Text style={s.fabText}>✎  Compose</Text></Pressable>
    </View>
  )
}

function rank(m: Mailbox) {
  const i = m.role ? ROLE_ORDER.indexOf(m.role) : -1
  return i === -1 ? 100 : i
}

// ---------------------------------------------------------------- thread

export function ThreadScreen({ threadId, mailbox, me, onBack, onReply }: {
  threadId: string; mailbox?: Mailbox; me: Me; onBack: () => void; onReply: (e: Email) => void
}) {
  const { c, s } = useThemedStyles(makeStyles)
  const [emails, setEmails] = useState<Email[]>()
  const [error, setError] = useState('')

  useEffect(() => {
    mail.thread(threadId).then(async (list) => {
      setEmails(list)
      const unread = list.filter((e) => !e.keywords.$seen).map((e) => e.id)
      if (unread.length) await mail.setSeen(unread, true)
    }, (e) => setError(errorText(e)))
  }, [threadId])

  async function act(fn: (ids: string[]) => Promise<void>) {
    try {
      await fn((emails ?? []).map((e) => e.id))
      onBack()
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <View style={s.fill}>
      <View style={s.toolbar}>
        <Pressable onPress={onBack} hitSlop={12}><Text style={s.toolText}>‹ Back</Text></Pressable>
        <View style={{ flex: 1 }} />
        {mailbox?.role !== 'archive' && <Pressable onPress={() => act((ids) => mail.archive(ids))} hitSlop={8}><Text style={s.toolText}>Archive</Text></Pressable>}
        {mailbox?.role === 'junk'
          ? <Pressable onPress={() => act((ids) => mail.notSpam(ids))} hitSlop={8}><Text style={s.toolText}>Not spam</Text></Pressable>
          : <Pressable onPress={() => act((ids) => mail.reportSpam(ids))} hitSlop={8}><Text style={s.toolText}>Spam</Text></Pressable>}
        <Pressable onPress={() => act((ids) => mail.trash(ids))} hitSlop={8}><Text style={[s.toolText, { color: c.dangerInk }]}>Delete</Text></Pressable>
      </View>
      {!!error && <Text style={[s.error, { padding: 12 }]}>{error}</Text>}
      {!emails ? <ActivityIndicator style={{ marginTop: 40 }} color={c.crimson} /> : (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 60 }}>
          <Text style={s.threadSubject}>{emails[emails.length - 1]?.subject || '(no subject)'}</Text>
          {emails.map((e) => {
            const sec = assess(e, me.domains, COMPANY_NAMES)
            return (
              <View key={e.id} style={s.message}>
                <Text style={[s.bold, s.ink]}>{displayName(e.from?.[0])} <Text style={s.muted}>&lt;{e.from?.[0]?.email}&gt;</Text></Text>
                {sec.external && <Text style={s.external}>External sender</Text>}
                <Text style={[s.muted, { fontSize: 12 }]}>to {formatAddressList(e.to)} · {new Date(e.receivedAt).toLocaleString()}</Text>
                {(sec.authFailed || sec.spoofsInternalName) && (
                  <View style={[s.banner, { backgroundColor: c.dangerBg }]}>
                    <Text style={{ color: c.dangerInk }}>
                      <Text style={s.bold}>Be careful. </Text>
                      {sec.spoofsInternalName ? 'The sender uses a company name but writes from an outside address. ' : 'This message failed sender verification. '}
                      {"Don't open links or share passwords."}
                    </Text>
                  </View>
                )}
                {sec.spam && <View style={[s.banner, { backgroundColor: c.warnBg }]}><Text style={{ color: c.warnText }}>The spam filter flagged this message.</Text></View>}
                {/* Text rendering only: no remote content is ever loaded on mobile. */}
                <Text selectable style={s.body}>{textOf(e).trim()}</Text>
                {e.attachments.length > 0 && <Text style={s.muted}>📎 {e.attachments.map((a) => a.name ?? 'attachment').join(', ')} (open on web)</Text>}
                <Pressable style={s.ghostBtn} onPress={() => onReply(e)}><Text style={s.toolText}>↩ Reply</Text></Pressable>
              </View>
            )
          })}
        </ScrollView>
      )}
    </View>
  )
}

// --------------------------------------------------------------- compose

export interface ComposeInit { to?: string; subject?: string; text?: string; replyTo?: Email }

export function composeReply(e: Email): ComposeInit {
  return { to: formatAddressList(e.replyTo?.length ? e.replyTo : e.from), subject: replySubject(e.subject, 'Re'), text: quote(e), replyTo: e }
}

export function ComposeScreen({ init, me, onClose }: { init: ComposeInit; me: Me; onClose: (sent: boolean) => void }) {
  const { c, s } = useThemedStyles(makeStyles)
  const mine = new Set(me.addresses)
  const repliedTo = init.replyTo ? [...(init.replyTo.to ?? []), ...(init.replyTo.cc ?? [])].find((a) => mine.has(a.email.toLowerCase()))?.email : undefined
  const [from, setFrom] = useState(repliedTo ?? me.login)
  const [to, setTo] = useState(init.to ?? '')
  const [subject, setSubject] = useState(init.subject ?? '')
  const [text, setText] = useState(init.text ?? '')
  const [busy, setBusy] = useState(false)

  async function send() {
    const r = parseAddressList(to)
    if (r.invalid.length) return Alert.alert('Check the recipients', r.invalid.join(', '))
    if (!r.valid.length) return Alert.alert('Add a recipient')
    setBusy(true)
    try {
      const result = await mail.send({
        from: { name: me.displayName || null, email: from }, to: r.valid, subject, text,
        inReplyTo: init.replyTo?.messageId, references: init.replyTo ? [...(init.replyTo.references ?? []), ...(init.replyTo.messageId ?? [])] : undefined,
      })
      if (result.failed.length) {
        Alert.alert('Not delivered', result.failed.map((f) => `${f.email}: ${f.reason}`).join('\n') +
          '\n\nThe message is in Sent. Check the address and send it again.')
      }
      onClose(true)
    } catch (e) {
      setBusy(false)
      Alert.alert('Not sent', errorText(e))
    }
  }

  return (
    <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.toolbar}>
        <Pressable onPress={() => onClose(false)} hitSlop={12}><Text style={s.toolText}>Cancel</Text></Pressable>
        <View style={{ flex: 1 }} />
        <Pressable onPress={send} disabled={busy} style={[s.btn, { paddingVertical: 8, paddingHorizontal: 20, marginTop: 0 }]}>
          <Text style={s.btnText}>{busy ? 'Sending…' : 'Send'}</Text>
        </Pressable>
      </View>
      {me.addresses.length > 1 && (
        <ScrollView horizontal style={{ flexGrow: 0 }} contentContainerStyle={{ padding: 12, gap: 8 }}>
          {me.addresses.map((a) => (
            <Pressable key={a} onPress={() => setFrom(a)} style={[s.chip, from === a && s.chipActive]}>
              <Text style={[s.chipText, from === a && s.chipTextActive]}>{a}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      <TextInput placeholderTextColor={c.muted} style={s.field} placeholder="To" autoCapitalize="none" keyboardType="email-address" value={to} onChangeText={setTo} />
      <TextInput placeholderTextColor={c.muted} style={s.field} placeholder="Subject" value={subject} onChangeText={setSubject} />
      <TextInput placeholderTextColor={c.muted} style={[s.field, { flex: 1, textAlignVertical: 'top' }]} multiline placeholder="Message" value={text} onChangeText={setText} />
    </KeyboardAvoidingView>
  )
}

// ---------------------------------------------------------------- styles

const makeStyles = (c: Colors) => StyleSheet.create({
  fill: { flex: 1, backgroundColor: c.surface },
  login: { flex: 1, justifyContent: 'center', padding: 28, backgroundColor: c.paper, gap: 12 },
  logo: { width: 56, height: 56, borderRadius: 12, marginBottom: 8 },
  smallLogo: { width: 30, height: 30, borderRadius: 7 },
  h1: { fontSize: 28, fontWeight: '700', color: c.ink },
  muted: { color: c.muted },
  error: { color: c.dangerInk },
  ink: { color: c.ink },
  bold: { fontWeight: '700' },
  input: { backgroundColor: c.surface, color: c.ink, borderWidth: 1, borderColor: c.line, borderRadius: 10, padding: 14, fontSize: 16 },
  btn: { backgroundColor: c.crimson, borderRadius: 999, paddingVertical: 14, alignItems: 'center', marginTop: 6 },
  btnText: { color: c.white, fontWeight: '700', fontSize: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: c.paper },
  search: { flex: 1, backgroundColor: c.sand, color: c.ink, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 10, fontSize: 15 },
  avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: c.blue, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: c.white, fontWeight: '700' },
  chips: { flexGrow: 0, backgroundColor: c.paper, paddingBottom: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: c.sand },
  chipActive: { backgroundColor: c.activeBg },
  chipText: { color: c.ink2, fontWeight: '500' },
  chipTextActive: { color: c.dangerInk, fontWeight: '700' },
  row: { flexDirection: 'row', gap: 12, padding: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, alignItems: 'center' },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  who: { flex: 1, fontSize: 15, color: c.ink },
  date: { fontSize: 12, color: c.muted },
  subject: { fontSize: 14, color: c.ink },
  fab: { position: 'absolute', right: 18, bottom: 24, backgroundColor: c.crimson, borderRadius: 18, paddingHorizontal: 20, paddingVertical: 14, elevation: 4, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } },
  fabText: { color: c.white, fontWeight: '700', fontSize: 15 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 18, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  toolText: { color: c.link, fontWeight: '600', fontSize: 15 },
  threadSubject: { fontSize: 22, fontWeight: '700', color: c.ink, marginBottom: 12 },
  message: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, paddingVertical: 14, gap: 6 },
  external: { alignSelf: 'flex-start', backgroundColor: c.warnBg, color: c.warnInk, fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  banner: { padding: 10, borderRadius: 8 },
  body: { fontSize: 15, lineHeight: 22, color: c.ink, marginTop: 6 },
  ghostBtn: { alignSelf: 'flex-start', borderWidth: 1, borderColor: c.line, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8, marginTop: 6 },
  field: { color: c.ink, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line, paddingHorizontal: 16, paddingVertical: 12, fontSize: 16 },
})
