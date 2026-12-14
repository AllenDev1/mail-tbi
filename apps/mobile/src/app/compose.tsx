import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native'
import { Stack, usePreventRemove, useRouter } from 'expo-router'
import { useHeaderHeight } from 'expo-router/react-navigation'
import * as Haptics from 'expo-haptics'
import { parseAddressList, type Identity } from '@tbi/jmap'
import { mail } from '../lib/api'
import { errorText } from '../lib/errors'
import { MAX_ATTACHMENTS_MB, pickFiles, pickPhotos, uploadFile, type Picked } from '../lib/files'
import { fmtSize, type OutgoingAttachment } from '../lib/message'
import { useSession } from '../lib/session'
import { useThemedStyles, type Colors } from '../lib/theme'
import { ActionSheet, type SheetOption } from '../components/ActionSheet'
import { Icon } from '../components/Icon'
import { IconButton, Notice } from '../components/ui'
import { alert } from '../components/Dialog'
import { RecipientField, recipientsFrom, recipientsText, type Recipients } from '../components/RecipientField'
import RichEditor, { type EditorBody, type EditorColors, type RichEditorRef } from '../components/RichEditor'
import { cachedPeople, loadPeople } from '../lib/people'

type Item = OutgoingAttachment & { key: string; uploading?: boolean }

export default function ComposeScreen() {
  const { c, s } = useThemedStyles(makeStyles)
  const router = useRouter()
  const { me, composeInit, notify, refresh } = useSession()
  const [init] = useState(composeInit)
  const [identities, setIdentities] = useState<Identity[]>([])
  const [from, setFrom] = useState(init.from ?? me.login)
  const [to, setTo] = useState(() => recipientsFrom(init.to))
  const [cc, setCc] = useState(() => recipientsFrom(init.cc))
  const [bcc, setBcc] = useState<Recipients>(() => recipientsFrom())
  // People from recent mail, suggested in To, Cc and Bcc. The last list shows at once.
  const [people, setPeople] = useState(() => cachedPeople(me))
  const [showCc, setShowCc] = useState(!!init.cc)
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState(init.subject ?? '')
  // The body's plain-text and HTML parts, from the editor; edited once the person has typed in it.
  const [body, setBody] = useState<EditorBody>({ text: init.text ?? '', html: '', edited: false })
  const [signature, setSignature] = useState<{ html: string; text: string } | null>(null)
  const [files, setFiles] = useState<Item[]>(() => (init.attachments ?? []).map((a) => ({ ...a, key: a.blobId })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const editorRef = useRef<RichEditorRef>(null)
  const editorColors = useMemo<EditorColors>(() => ({
    ink: c.ink, muted: c.muted, line: c.line, link: c.link, surface: c.surface, sand: c.sand, coral: c.coral,
    activeBg: c.activeBg, activeInk: c.activeInk,
  }), [c])
  const onBodyChange = useCallback(async (b: EditorBody) => setBody(b), [])

  // Every address I own can send: identities plus aliases (an identity is made on first use).
  const fromOptions = [...new Set([...me.addresses, ...identities.map((i) => i.email.toLowerCase())])]

  useEffect(() => {
    mail.identities().then((ids) => {
      setIdentities(ids)
      // The editor adds it under a new message.
      if (ids[0]) setSignature({ html: ids[0].htmlSignature ?? '', text: ids[0].textSignature ?? '' })
    }).catch(() => {})
  }, [])

  useEffect(() => { loadPeople(me).then(setPeople).catch(() => {}) }, [me])

  // A reply starts in the message body, above the quote.
  useEffect(() => {
    if (!init.to) return
    const t = setTimeout(() => editorRef.current?.focusStart(), 350)
    return () => clearTimeout(t)
  }, [init.to])

  const [initTo] = useState(() => recipientsText(recipientsFrom(init.to)))
  const [initCc] = useState(() => recipientsText(recipientsFrom(init.cc)))
  // Set by Discard, so the screen can go without asking again.
  const [discarded, setDiscarded] = useState(false)
  const dirty = !sent && !discarded && (recipientsText(to) !== initTo || recipientsText(cc) !== initCc || !!recipientsText(bcc) || subject !== (init.subject ?? '')
    || body.edited || files.length !== (init.attachments?.length ?? 0))

  // Swipe down, Cancel and the Android back button all ask before a draft is lost.
  // Expo Router blocks a re-dispatched action too: Discard lets go of the screen, then repeats it.
  usePreventRemove(dirty, ({ repeat }) => {
    alert('Discard this message?', 'Your changes will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => { setDiscarded(true); repeat() } },
    ])
  })

  /** Leaves the composer. When it was opened directly (from a link) there is no screen to go back to. */
  const headerHeight = useHeaderHeight()
  const close = useCallback(() => {
    if (router.canGoBack()) router.back()
    else router.replace('/')
  }, [router])

  useEffect(() => {
    if (sent) close()
  }, [sent, close])

  // Android: the same Photos / Files choice as the iOS header menu. The photo picker
  // has its own close button; the Files screen is left with the system Back gesture.
  const [attachMenu, setAttachMenu] = useState<SheetOption[] | null>(null)
  const attachOptions: SheetOption[] = [
    { label: 'Photos and videos', icon: 'image', onPress: () => void attach('photos') },
    { label: 'Files', icon: 'folder', onPress: () => void attach('files') },
  ]

  async function attach(from: 'files' | 'photos' = 'files') {
    setError('')
    // The system picker takes a moment to come up: drop the keyboard now so the tap shows.
    Keyboard.dismiss()
    const picked = await (from === 'photos' ? pickPhotos() : pickFiles()).catch((e): Picked[] => { setError(errorText(e)); return [] })
    if (!picked.length) return
    const size = files.reduce((n, a) => n + a.size, 0) + picked.reduce((n, f) => n + f.size, 0)
    if (size > MAX_ATTACHMENTS_MB * 1024 * 1024) return setError(`Attachments are limited to ${MAX_ATTACHMENTS_MB} MB per message.`)
    for (const f of picked) {
      const key = `${f.file.uri}-${Date.now()}`
      setFiles((cur) => [...cur, { key, blobId: '', name: f.name, type: f.type, size: f.size, uploading: true }])
      try {
        const a = await uploadFile(f)
        setFiles((cur) => cur.map((x) => (x.key === key ? { ...a, key } : x)))
      } catch (e) {
        setFiles((cur) => cur.filter((x) => x.key !== key))
        setError(`Could not attach ${f.name}: ${errorText(e)}`)
      }
    }
  }

  async function send() {
    const t = parseAddressList(recipientsText(to)), cP = parseAddressList(recipientsText(cc)), b = parseAddressList(recipientsText(bcc))
    const invalid = [...t.invalid, ...cP.invalid, ...b.invalid]
    if (invalid.length) return setError(`Check these addresses: ${invalid.join(', ')}`)
    if (!t.valid.length && !cP.valid.length && !b.valid.length) return setError('Add at least one recipient.')
    if (files.some((f) => f.uploading)) return setError('Wait for the attachments to finish uploading.')
    if (!subject.trim()) {
      const go = await new Promise<boolean>((resolve) => alert('Send without a subject?', undefined, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Send', onPress: () => resolve(true) },
      ], { cancelable: true, onDismiss: () => resolve(false) }))
      if (!go) return
    }
    setBusy(true)
    setError('')
    try {
      const identity = identities.find((i) => i.email.toLowerCase() === from.toLowerCase())
      const result = await mail.send({
        from: { name: identity?.name || me.displayName || null, email: from },
        to: t.valid, cc: cP.valid, bcc: b.valid, subject, text: body.text, html: body.html || undefined,
        inReplyTo: init.inReplyTo, references: init.references,
        attachments: files.map(({ blobId, type, name, size }) => ({ blobId, type, name, size })),
      })
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      if (result.failed.length) {
        // Plain words only: the server's own reply (f.detail) is for administrators.
        const advice = [...new Set(result.failed.map((f) => f.advice))]
        alert('Not delivered', result.failed.map((f) => `${f.email}: ${f.reason}`).join('\n') +
          '\n\n' + advice.join('\n') + '\n\nThe message is saved in Sent.')
      } else {
        notify('Message sent')
      }
      refresh()
      setSent(true)
    } catch (e) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {})
      setError(errorText(e))
      setBusy(false)
    }
  }

  // A chip moved from one line to another, from its menu; the line it goes to opens.
  const lines = { To: [to, setTo], Cc: [cc, setCc], Bcc: [bcc, setBcc] } as const
  const moveTo = (...names: (keyof typeof lines)[]) => names.map((n) => ({
    label: `Move to ${n}`,
    onMove: (item: string) => {
      const [, setLine] = lines[n]
      setLine((cur) => ({ ...cur, items: [...cur.items, item] }))
      if (n === 'Cc') setShowCc(true)
      if (n === 'Bcc') setShowBcc(true)
    },
  }))
  const recipientProps = { people, domains: me.domains, onNotify: notify }

  return (
    <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'ios' ? headerHeight : 0}>
      {/* iOS 26 wraps header items in Liquid Glass: use native bar buttons there, not React views.
          Send gets coral text, not a tint: a tint fills the glass and puts white text on coral. */}
      {Platform.OS === 'ios' ? (
        <>
          {/* With unsent changes, closing goes through the X and its discard prompt, not a swipe. */}
          <Stack.Screen options={{ title: init.title ?? 'New message', gestureEnabled: !dirty }} />
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.Button icon="xmark" onPress={close} accessibilityLabel="Cancel" />
          </Stack.Toolbar>
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Menu icon="paperclip" accessibilityLabel="Attach">
              <Stack.Toolbar.MenuAction icon="photo.on.rectangle" onPress={() => attach('photos')}>Photos and videos</Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon="folder" onPress={() => attach('files')}>Files</Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
            <Stack.Toolbar.Button style={{ color: c.link, fontWeight: '700' }} disabled={busy} onPress={send} accessibilityLabel="Send">{busy ? 'Sending…' : 'Send'}</Stack.Toolbar.Button>
          </Stack.Toolbar>
        </>
      ) : (
        <Stack.Screen options={{
          title: init.title ?? 'New message',
          headerLeft: () => (
            <Pressable onPress={close} hitSlop={6} accessibilityRole="button" accessibilityLabel="Cancel" style={s.closeBtn}
              android_ripple={{ color: c.line, borderless: true, radius: 22 }}>
              <Icon name="close" size={22} color={c.ink} strokeWidth={2} />
            </Pressable>
          ),
          headerRight: () => (
            <View style={s.headerActions}>
              <IconButton name="clip" label="Attach" onPress={() => setAttachMenu(attachOptions)} color={c.ink} />
              <Pressable onPress={send} disabled={busy} accessibilityRole="button" accessibilityLabel="Send" testID="send"
                style={({ pressed }) => [s.send, (pressed || busy) && { opacity: 0.7 }]}>
                {busy ? <ActivityIndicator color={c.onCoral} /> : <Icon name="send" size={18} color={c.onCoral} strokeWidth={2} />}
                <Text style={s.sendText}>{busy ? 'Sending' : 'Send'}</Text>
              </Pressable>
            </View>
          ),
        }} />
      )}
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ flexGrow: 1 }}>
        {fromOptions.length > 1 && (
          <View style={s.row}>
            <Text style={s.rowLabel}>From</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingRight: 16 }}>
              {fromOptions.map((a) => (
                <Pressable key={a} onPress={() => setFrom(a)} accessibilityRole="radio" accessibilityState={{ selected: from === a }}
                  style={[s.chip, from === a && s.chipActive]}>
                  <Text style={[s.chipText, from === a && s.chipTextActive]}>{a}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}
        <RecipientField {...recipientProps} label="To" value={to} onChange={setTo} autoFocus={!init.to} testID="to"
          moveTo={moveTo('Cc', 'Bcc')} accessory={<>
            {!showCc && <Pressable onPress={() => setShowCc(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Add Cc"><Text style={s.toggle}>Cc</Text></Pressable>}
            {!showBcc && <Pressable onPress={() => setShowBcc(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Add Bcc"><Text style={s.toggle}>Bcc</Text></Pressable>}
          </>} />
        {showCc && (
          <RecipientField {...recipientProps} label="Cc" value={cc} onChange={setCc} autoFocus={!init.cc} moveTo={moveTo('To', 'Bcc')} accessory={
            <Pressable onPress={() => { setCc(recipientsFrom()); setShowCc(false) }} hitSlop={8} style={s.removeRow} accessibilityRole="button" accessibilityLabel="Remove Cc">
              <Icon name="close" size={18} color={c.muted} />
            </Pressable>} />
        )}
        {showBcc && (
          <RecipientField {...recipientProps} label="Bcc" value={bcc} onChange={setBcc} autoFocus={!bcc.items.length} moveTo={moveTo('To', 'Cc')} accessory={
            <Pressable onPress={() => { setBcc(recipientsFrom()); setShowBcc(false) }} hitSlop={8} style={s.removeRow} accessibilityRole="button" accessibilityLabel="Remove Bcc">
              <Icon name="close" size={18} color={c.muted} />
            </Pressable>} />
        )}
        <View style={s.row}>
          <TextInput placeholderTextColor={c.muted} style={[s.input, s.subject]} placeholder="Subject" value={subject}
            onChangeText={setSubject} accessibilityLabel="Subject" testID="subject" />
        </View>

        {!!error && <View style={{ padding: 12 }}><Notice kind="error">{error}</Notice></View>}

        {files.length > 0 && (
          <View style={s.files}>
            {files.map((a) => (
              <View key={a.key} style={s.file}>
                {a.uploading ? <ActivityIndicator color={c.coral} /> : <Icon name="clip" size={16} color={c.ink2} />}
                <Text style={s.fileName} numberOfLines={1}>{a.name}</Text>
                <Text style={s.fileSize}>{a.uploading ? 'Uploading…' : fmtSize(a.size)}</Text>
                <Pressable onPress={() => setFiles((cur) => cur.filter((x) => x.key !== a.key))} hitSlop={10}
                  accessibilityRole="button" accessibilityLabel={`Remove ${a.name}`}>
                  <Icon name="close" size={16} color={c.muted} />
                </Pressable>
              </View>
            ))}
          </View>
        )}

        {/* Rich text: a web view with its own scrolling, filling the rest of the screen. Its format bar
            sits on the keyboard, so the bar iOS puts above web keyboards is hidden. */}
        <View style={s.body} testID="body">
          <RichEditor ref={editorRef} initialText={init.text ?? ''} signature={signature} colors={editorColors}
            placeholder="Message" onChange={onBodyChange}
            dom={{ style: { flex: 1, backgroundColor: c.surface }, containerStyle: { flex: 1 }, hideKeyboardAccessoryView: true }} />
        </View>
      </ScrollView>
      <ActionSheet title="Attach" options={attachMenu} onClose={() => setAttachMenu(null)} />
    </KeyboardAvoidingView>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  fill: { flex: 1, backgroundColor: c.surface },
  // A round button with space before the title, so the X doesn't read as part of "New message".
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  closeBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center', marginRight: 16 },
  send: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.coral, borderRadius: 999, paddingHorizontal: 14, height: 36 },
  sendText: { color: c.onCoral, fontWeight: '700', fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 16, paddingRight: 8, minHeight: 52, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  rowLabel: { color: c.muted, fontSize: 15, width: 44 },
  input: { flex: 1, color: c.ink, fontSize: 16, paddingVertical: 12 },
  subject: { fontWeight: '600' },
  toggle: { color: c.link, fontWeight: '600', fontSize: 15, paddingHorizontal: 6 },
  // Closes a Cc or Bcc row (and empties it); the Cc / Bcc button on the To row brings it back.
  removeRow: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  chip: { paddingHorizontal: 12, height: 32, borderRadius: 999, backgroundColor: c.sand, justifyContent: 'center' },
  chipActive: { backgroundColor: c.activeBg },
  chipText: { color: c.ink2, fontSize: 14 },
  chipTextActive: { color: c.activeInk, fontWeight: '700' },
  files: { padding: 12, gap: 8 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.sand, borderRadius: 10, paddingHorizontal: 12, height: 44 },
  fileName: { flex: 1, color: c.ink, fontSize: 14, fontWeight: '500' },
  fileSize: { color: c.muted, fontSize: 12 },
  body: { flex: 1, minHeight: 240, backgroundColor: c.surface },
})
