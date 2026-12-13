import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  assess, displayName, formatAddressList, type Email, type EmailBodyPart, type Mailbox, type Me,
} from '@tbi/jmap'
import { mail } from '../../lib/api'
import { threadActions } from '../../lib/actions'
import { COMPANY_NAMES, errorText } from '../../lib/errors'
import { openAttachment } from '../../lib/files'
import { bodyText, fmtSize, forward, hasOthers, replyTo, splitQuote, visibleAttachments } from '../../lib/message'
import { useSession } from '../../lib/session'
import { useThemedStyles, type Colors } from '../../lib/theme'
import { ActionSheet, type SheetOption } from '../../components/ActionSheet'
import { Icon } from '../../components/Icon'
import { Avatar, Button, EmptyState, IconButton, Notice } from '../../components/ui'
import { alert } from '../../components/Dialog'

/** An SF Symbol name, as the native header accepts. */
type SFSymbol = Extract<NonNullable<ComponentProps<typeof Stack.Toolbar.MenuAction>['icon']>, string>

export default function ThreadScreen() {
  const { c, s } = useThemedStyles(makeStyles)
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { id, box } = useLocalSearchParams<{ id: string; box?: string }>()
  const { me, tick, compose, perform, notify, refresh } = useSession()
  const [emails, setEmails] = useState<Email[]>()
  const [mailbox, setMailbox] = useState<Mailbox>()
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [menu, setMenu] = useState<SheetOption[] | null>(null)

  useEffect(() => {
    if (box) mail.mailboxes().then((all) => setMailbox(all.find((m) => m.id === box))).catch(() => {})
  }, [box])

  const load = useCallback(async () => {
    try {
      const list = await mail.thread(id)
      if (!list.length) return setError('This conversation is no longer here.')
      setEmails(list)
      setError('')
      // Open the newest message and any unread ones; keep what the person opened.
      setExpanded((prev) => (prev.size ? prev : new Set([list[list.length - 1].id, ...list.filter((e) => !e.keywords.$seen).map((e) => e.id)])))
      const unread = list.filter((e) => !e.keywords.$seen).map((e) => e.id)
      if (unread.length) {
        await mail.setSeen(unread, true)
        refresh()
      }
    } catch (e) {
      setError(errorText(e))
    }
  }, [id, refresh])

  // load() sets state only after awaiting the server.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load() }, [load, tick])

  const role = mailbox?.role
  const t = [id]
  const flagged = !!emails?.some((e) => e.keywords.$flagged)

  /** Back to the list. Opened from a link there may be no screen below, so go to the inbox. */
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'))

  /** Leaves the conversation and lets the list run the change with an undo window. */
  function act(label: string, run: () => Promise<void>) {
    perform(label, t, run)
    leave()
  }

  function confirmDestroy() {
    alert('Delete forever?', 'This conversation cannot be recovered.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => act('Deleted forever', () => threadActions.destroy(t)) },
    ])
  }

  async function toggleStar() {
    if (!emails) return
    const last = emails[emails.length - 1]
    try {
      // Unstar every starred message; star the newest one (as the web app does).
      await mail.setFlagged(flagged ? emails.filter((e) => e.keywords.$flagged).map((e) => e.id) : [last.id], !flagged)
      notify(flagged ? 'Star removed' : 'Starred')
      await load()
      refresh()
    } catch (e) {
      notify(errorText(e), true)
    }
  }

  // Each action has the app's icon (Android sheet) and an SF Symbol (native iOS header).
  type Action = SheetOption & { sf: SFSymbol }
  const primary: Action | null = role === 'archive' && mailbox
    ? { label: 'Move to Inbox', icon: 'inbox', sf: 'tray.and.arrow.down', onPress: () => act('Moved to Inbox', () => threadActions.moveToInbox(t, mailbox)) }
    : role !== 'trash' && role !== 'junk' && role !== 'sent' && role !== 'drafts'
      ? { label: 'Archive', icon: 'archive', sf: 'archivebox', onPress: () => act('Archived', () => threadActions.archive(t, mailbox)) }
      : null
  const trash: Action | null = role === 'trash' ? null
    : { label: 'Delete', icon: 'trash', sf: 'trash', onPress: () => act('Moved to Trash', () => threadActions.trash(t)) }
  const more: Action[] = [
    { label: 'Mark as unread', icon: 'mail', sf: 'envelope.badge', onPress: () => { void threadActions.setSeen(t, false).then(refresh, (e) => notify(errorText(e), true)); leave() } },
    { label: flagged ? 'Unstar' : 'Star', icon: 'star', sf: flagged ? 'star.slash' : 'star', onPress: () => { void toggleStar() } },
    role === 'junk'
      ? { label: 'Not spam', icon: 'inbox', sf: 'tray', onPress: () => act('Moved to Inbox', () => threadActions.notSpam(t)) }
      : { label: 'Report spam', icon: 'spam', sf: 'xmark.bin', onPress: () => act('Reported as spam', () => threadActions.reportSpam(t)) },
    ...(role === 'trash' ? [{ label: 'Delete forever', icon: 'trash' as const, sf: 'trash.slash' as SFSymbol, danger: true, onPress: confirmDestroy }] : []),
  ]

  // iOS 26 wraps header items in Liquid Glass: use native bar buttons and a native menu there.
  const header = Platform.OS === 'ios' ? (
    <Stack.Toolbar placement="right">
      <Stack.Toolbar.Button hidden={!primary} icon={primary?.sf ?? 'archivebox'} tintColor={c.link}
        accessibilityLabel={primary?.label ?? ''} onPress={() => primary?.onPress()} />
      <Stack.Toolbar.Button hidden={!trash} icon="trash" tintColor={c.link} accessibilityLabel="Delete" onPress={() => trash?.onPress()} />
      <Stack.Toolbar.Menu icon="ellipsis" tintColor={c.link} accessibilityLabel="More actions">
        {more.map((m) => (
          <Stack.Toolbar.MenuAction key={m.label} icon={m.sf} destructive={m.danger} onPress={m.onPress}>{m.label}</Stack.Toolbar.MenuAction>
        ))}
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  ) : (
    <Stack.Screen options={{
      headerRight: () => (
        <View style={s.headerActions}>
          {primary && <IconButton name={primary.icon} label={primary.label} color={c.link} onPress={primary.onPress} />}
          {trash && <IconButton name="trash" label="Delete" color={c.link} onPress={trash.onPress} />}
          <IconButton name="more" label="More actions" color={c.link} onPress={() => setMenu(more)} />
        </View>
      ),
    }} />
  )

  const subject = emails?.[emails.length - 1]?.subject || '(no subject)'

  return (
    <View style={s.fill}>
      {header}
      {error && !emails ? (
        <EmptyState icon="mail" title="Couldn’t open this conversation" body={error}
          action={<Button small title="Try again" onPress={() => { setError(''); void load() }} />} />
      ) : !emails ? (
        <ActivityIndicator style={{ marginTop: 60 }} color={c.coral} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
          <View style={s.subjectRow}>
            <Text style={s.subject} selectable accessibilityRole="header">{subject}</Text>
            <Pressable onPress={toggleStar} hitSlop={10} accessibilityRole="button" accessibilityLabel={flagged ? 'Unstar' : 'Star'}>
              <Icon name="star" size={24} color={flagged ? c.gold : c.muted} fill={flagged ? c.gold : 'none'} />
            </Pressable>
          </View>
          {!!mailbox && !!role && role !== 'inbox' && (
            <View style={s.boxTag}><Text style={s.boxTagText}>{mailbox.name}</Text></View>
          )}
          {!!error && <View style={{ paddingHorizontal: 16 }}><Notice kind="error">{error}</Notice></View>}
          {emails.map((e, i) => (
            <MessageCard key={e.id} email={e} me={me} last={i === emails.length - 1} open={expanded.has(e.id)}
              toggle={() => setExpanded((cur) => { const n = new Set(cur); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); return n })}
              onReply={(all) => compose(replyTo(e, me, all))} onForward={() => compose(forward(e, me))} />
          ))}
        </ScrollView>
      )}
      <ActionSheet options={menu} onClose={() => setMenu(null)} title={subject} />
    </View>
  )
}

// ------------------------------------------------------------------ message

function MessageCard({ email: e, me, open, last, toggle, onReply, onForward }: {
  email: Email; me: Me; open: boolean; last: boolean; toggle: () => void; onReply: (all: boolean) => void; onForward: () => void
}) {
  const { c, s } = useThemedStyles(makeStyles)
  const { notify } = useSession()
  const sec = useMemo(() => assess(e, me.domains, COMPANY_NAMES), [e, me.domains])
  const [details, setDetails] = useState(false)
  const [showQuote, setShowQuote] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)
  const from = e.from?.[0]
  const name = displayName(from)
  const text = useMemo(() => bodyText(e), [e])
  const { main, quoted } = useMemo(() => splitQuote(text), [text])
  const files = visibleAttachments(e)
  const when = new Date(e.receivedAt)

  async function openFile(a: EmailBodyPart) {
    if (sec.authFailed || sec.spoofsInternalName) {
      const go = await new Promise<boolean>((resolve) => alert('Open this attachment?',
        'This message may not be from who it claims. Attachments from unknown senders can be harmful.',
        [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: 'Open', onPress: () => resolve(true) }],
        { cancelable: true, onDismiss: () => resolve(false) }))
      if (!go) return
    }
    setOpening(a.blobId)
    try {
      await openAttachment(a)
    } catch (err) {
      notify(errorText(err), true)
    } finally {
      setOpening(null)
    }
  }

  return (
    <View style={[s.card, !last && s.cardDivider]}>
      <Pressable onPress={toggle} style={s.cardHead} accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityLabel={`${name}, ${when.toLocaleString()}${open ? '' : `. ${e.preview}`}`}>
        <Avatar name={name} seed={from?.email ?? name} size={40} />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={s.line}>
            <Text style={[s.from, !e.keywords.$seen && { fontWeight: '800' }]} numberOfLines={1}>{name}</Text>
            {sec.external && <Text style={s.external}>External</Text>}
            <Text style={s.when}>{shortWhen(when)}</Text>
          </View>
          {open ? (
            <Pressable onPress={() => setDetails(!details)} hitSlop={6} style={s.line} accessibilityRole="button" accessibilityLabel={details ? 'Hide details' : 'Show details'}>
              <Text style={s.to} numberOfLines={1}>to {recipients(e, me)}</Text>
              <Icon name="chevronD" size={14} color={c.muted} />
            </Pressable>
          ) : (
            <Text style={s.to} numberOfLines={1}>{e.preview}</Text>
          )}
        </View>
      </Pressable>

      {open && (
        <View style={s.cardBody}>
          {details && (
            <View style={s.details}>
              <Detail label="From" value={formatAddressList(e.from)} />
              {!!e.replyTo?.length && <Detail label="Reply to" value={formatAddressList(e.replyTo)} />}
              <Detail label="To" value={formatAddressList(e.to)} />
              {!!e.cc?.length && <Detail label="Cc" value={formatAddressList(e.cc)} />}
              {!!e.bcc?.length && <Detail label="Bcc" value={formatAddressList(e.bcc)} />}
              <Detail label="Date" value={when.toLocaleString()} />
            </View>
          )}
          {(sec.authFailed || sec.spoofsInternalName) && (
            <Notice kind="error" icon="shield">
              <Text style={{ fontWeight: '700' }}>Be careful with this message. </Text>
              {sec.authFailed && 'It failed sender verification and may not be from who it claims. '}
              {sec.spoofsInternalName && 'The sender uses a company name but writes from an outside address. '}
              Don&apos;t open links or attachments, or reply with passwords or payment details.
            </Notice>
          )}
          {sec.spam && !sec.authFailed && <Notice kind="warn" icon="spam">The spam filter flagged this message.</Notice>}

          <LinkedText text={main} careful={sec.external} style={s.body} />
          {!!quoted && (
            showQuote
              ? <LinkedText text={quoted} careful={sec.external} style={[s.body, s.quote]} />
              : <Pressable onPress={() => setShowQuote(true)} style={s.dots} hitSlop={8} accessibilityRole="button" accessibilityLabel="Show quoted text">
                  <Icon name="more" size={18} color={c.muted} />
                </Pressable>
          )}

          {files.length > 0 && (
            <View style={s.files}>
              {files.map((a) => (
                <Pressable key={a.blobId} onPress={() => openFile(a)} disabled={!!opening} accessibilityRole="button"
                  accessibilityLabel={`Open attachment ${a.name ?? 'attachment'}, ${fmtSize(a.size)}`}
                  style={({ pressed }) => [s.file, pressed && { backgroundColor: c.sand }]}>
                  <View style={s.fileIcon}>
                    {opening === a.blobId ? <ActivityIndicator color={c.coral} /> : <Icon name="clip" size={20} color={c.ink2} />}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.fileName} numberOfLines={1}>{a.name ?? 'attachment'}</Text>
                    <Text style={s.fileMeta}>{fmtSize(a.size)} · {(a.type.split('/')[1] ?? a.type).toUpperCase()}</Text>
                  </View>
                </Pressable>
              ))}
            </View>
          )}

          <View style={s.actions}>
            <Button small variant="ghost" icon="reply" title="Reply" onPress={() => onReply(false)} testID="reply" />
            {hasOthers(e, me) && <Button small variant="ghost" icon="replyAll" title="Reply all" onPress={() => onReply(true)} />}
            <Button small variant="ghost" icon="forward" title="Forward" onPress={onForward} />
          </View>
        </View>
      )}
    </View>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  const { s } = useThemedStyles(makeStyles)
  return (
    <View style={s.detailRow}>
      <Text style={s.detailLabel}>{label}</Text>
      <Text style={s.detailValue} selectable>{value}</Text>
    </View>
  )
}

/** "me", or the first recipients' names. */
function recipients(e: Email, me: Me): string {
  const mine = new Set(me.addresses.map((a) => a.toLowerCase()))
  const all = [...(e.to ?? []), ...(e.cc ?? [])]
  const names = all.map((a) => (mine.has(a.email.toLowerCase()) ? 'me' : displayName(a).split(' ')[0]))
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ') || '(no recipients)'
}

function shortWhen(d: Date): string {
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
}

// ------------------------------------------------------------------- links

const LINK = /(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g

/** Message text with tappable web and email addresses. */
function LinkedText({ text, careful, style }: { text: string; careful: boolean; style: object }) {
  const { s } = useThemedStyles(makeStyles)
  const { compose } = useSession()
  const parts = useMemo(() => {
    const out: { text: string; url?: string; email?: string }[] = []
    let last = 0
    for (const m of text.matchAll(LINK)) {
      if (m.index! > last) out.push({ text: text.slice(last, m.index) })
      out.push(m[1] ? { text: m[0], url: m[1] } : { text: m[0], email: m[2] })
      last = m.index! + m[0].length
    }
    if (last < text.length) out.push({ text: text.slice(last) })
    return out
  }, [text])

  function openUrl(url: string) {
    // Links from outside the company show where they really go before opening.
    if (!careful) return void Linking.openURL(url)
    const host = url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0]
    alert('Open this link?', `It goes to ${host}\n\n${url}`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Open', onPress: () => void Linking.openURL(url) },
    ])
  }

  return (
    <Text selectable style={style}>
      {parts.map((p, i) => p.url
        ? <Text key={i} style={s.link} onPress={() => openUrl(p.url!)} accessibilityRole="link">{p.text}</Text>
        : p.email
          ? <Text key={i} style={s.link} onPress={() => compose({ to: p.email })} accessibilityRole="link">{p.text}</Text>
          : p.text)}
    </Text>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  fill: { flex: 1, backgroundColor: c.surface },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  subjectRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingTop: 16, paddingBottom: 6 },
  subject: { flex: 1, fontSize: 22, lineHeight: 28, fontWeight: '700', color: c.ink, letterSpacing: -0.2 },
  boxTag: { alignSelf: 'flex-start', marginLeft: 16, marginBottom: 6, backgroundColor: c.sand, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  boxTagText: { fontSize: 12, fontWeight: '600', color: c.ink2 },
  card: { paddingHorizontal: 16, paddingVertical: 12 },
  cardDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  cardHead: { flexDirection: 'row', gap: 12, alignItems: 'center' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  from: { flexShrink: 1, fontSize: 16, fontWeight: '700', color: c.ink },
  external: { backgroundColor: c.warnBg, color: c.warnInk, fontSize: 11, fontWeight: '700', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  when: { marginLeft: 'auto', fontSize: 13, color: c.muted },
  to: { flexShrink: 1, fontSize: 14, color: c.muted },
  cardBody: { gap: 12, marginTop: 12 },
  details: { backgroundColor: c.sand, borderRadius: 12, padding: 12, gap: 6 },
  detailRow: { flexDirection: 'row', gap: 10 },
  detailLabel: { width: 64, fontSize: 13, color: c.muted },
  detailValue: { flex: 1, fontSize: 13, color: c.ink },
  body: { fontSize: 16, lineHeight: 24, color: c.ink },
  quote: { color: c.muted, fontSize: 14, lineHeight: 21 },
  dots: { alignSelf: 'flex-start', backgroundColor: c.sand, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 2 },
  link: { color: c.link, textDecorationLine: 'underline' },
  files: { gap: 8 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: c.line, borderRadius: 12, padding: 10 },
  fileIcon: { width: 40, height: 40, borderRadius: 8, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center' },
  fileName: { fontSize: 15, fontWeight: '600', color: c.ink },
  fileMeta: { fontSize: 12, color: c.muted, marginTop: 2 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
})
