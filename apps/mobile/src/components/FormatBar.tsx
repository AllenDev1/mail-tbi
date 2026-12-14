import { useState, type RefObject } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { EnrichedTextInputInstance, OnChangeSelectionEvent, OnChangeStateEvent, OnLinkDetected } from 'react-native-enriched-html'
import { normalizeHref } from '../lib/richtext'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'

type StyleKey = 'bold' | 'italic' | 'underline' | 'strikeThrough' | 'unorderedList' | 'orderedList' | 'blockQuote'
type Tool = { key: StyleKey; icon: IconName; label: string; run: (e: EnrichedTextInputInstance) => void }

const TOOLS: (Tool | 'sep')[] = [
  { key: 'bold', icon: 'bold', label: 'Bold', run: (e) => e.toggleBold() },
  { key: 'italic', icon: 'italic', label: 'Italic', run: (e) => e.toggleItalic() },
  { key: 'underline', icon: 'underline', label: 'Underline', run: (e) => e.toggleUnderline() },
  { key: 'strikeThrough', icon: 'strike', label: 'Strikethrough', run: (e) => e.toggleStrikeThrough() },
  'sep',
  { key: 'unorderedList', icon: 'listBullet', label: 'Bulleted list', run: (e) => e.toggleUnorderedList() },
  { key: 'orderedList', icon: 'listNumber', label: 'Numbered list', run: (e) => e.toggleOrderedList() },
  { key: 'blockQuote', icon: 'quote', label: 'Quote', run: (e) => e.toggleBlockQuote() },
]

/**
 * The compose editor's formatting buttons, on top of the keyboard while the body has focus.
 * Native buttons do not take focus from the editor, so its selection and the keyboard stay.
 */
export function FormatBar({ editor, visible, state, selection, link }: {
  editor: RefObject<EnrichedTextInputInstance | null>
  /** The body has focus. The bar also stays while its link box is open. */
  visible: boolean
  state: OnChangeStateEvent | null
  selection: OnChangeSelectionEvent | null
  /** The last link the editor reported under the caret. */
  link: OnLinkDetected | null
}) {
  const { c, s } = useThemedStyles(makeStyles)
  // The range the link box will change, kept from when it opened: typing in the box moves focus away.
  const [box, setBox] = useState<{ href: string; start: number; end: number; text: string; existing: boolean } | null>(null)
  if (!visible && !box) return null

  const onLink = !!state?.link.isActive && !!link && !!selection && selection.start >= link.start && selection.end <= link.end

  function openLink() {
    if (!selection) return
    setBox(onLink && link
      ? { href: link.url, start: link.start, end: link.end, text: link.text, existing: true }
      : { href: '', start: selection.start, end: selection.end, text: selection.text, existing: false })
  }

  function closeLink(apply: 'set' | 'remove' | 'cancel') {
    const e = editor.current, b = box
    setBox(null)
    if (!e || !b) return
    if (apply === 'remove' || (apply === 'set' && !b.href.trim() && b.existing)) e.removeLink(b.start, b.end)
    else if (apply === 'set') {
      const href = normalizeHref(b.href)
      // No text selected: the address itself becomes the link's text.
      if (href) e.setLink(b.start, b.end, b.text || b.href.trim(), href)
    }
    e.focus()
  }

  return (
    <View style={s.bar}>
      {box ? (
        <View style={s.linkRow}>
          <TextInput autoFocus value={box.href} onChangeText={(href) => setBox({ ...box, href })} placeholder="Web address or email"
            placeholderTextColor={c.muted} style={s.linkInput} autoCapitalize="none" autoCorrect={false} keyboardType="url"
            returnKeyType="done" onSubmitEditing={() => closeLink('set')} accessibilityLabel="Link to" />
          {box.existing && <TextButton label="Remove" onPress={() => closeLink('remove')} />}
          <TextButton label="Cancel" onPress={() => closeLink('cancel')} />
          <TextButton label="Done" strong onPress={() => closeLink('set')} />
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={s.tools}
          accessibilityRole="toolbar" accessibilityLabel="Formatting">
          {TOOLS.map((t, i) => {
            if (t === 'sep') return <View key={i} style={s.sep} />
            const st = state?.[t.key]
            return (
              <Pressable key={t.key} onPress={() => editor.current && t.run(editor.current)} disabled={st?.isBlocking}
                accessibilityRole="button" accessibilityLabel={t.label} accessibilityState={{ selected: !!st?.isActive, disabled: !!st?.isBlocking }}
                style={({ pressed }) => [s.tool, st?.isActive && s.toolOn, pressed && s.toolPressed, st?.isBlocking && s.toolOff]}>
                <Icon name={t.icon} size={20} color={st?.isActive ? c.activeInk : c.ink} />
              </Pressable>
            )
          })}
          <View style={s.sep} />
          <Pressable onPress={openLink} accessibilityRole="button" accessibilityLabel={onLink ? 'Edit link' : 'Link'}
            accessibilityState={{ selected: onLink }} disabled={!!state?.link.isBlocking}
            style={({ pressed }) => [s.tool, onLink && s.toolOn, pressed && s.toolPressed]}>
            <Icon name="link" size={20} color={onLink ? c.activeInk : c.ink} />
          </Pressable>
        </ScrollView>
      )}
    </View>
  )
}

function TextButton({ label, strong, onPress }: { label: string; strong?: boolean; onPress: () => void }) {
  const { s } = useThemedStyles(makeStyles)
  return (
    <Pressable onPress={onPress} hitSlop={6} accessibilityRole="button" style={s.textBtn}>
      <Text style={[s.textBtnLabel, strong && s.textBtnStrong]}>{label}</Text>
    </Pressable>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  bar: { backgroundColor: c.surface, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line, minHeight: 52, justifyContent: 'center' },
  tools: { alignItems: 'center', gap: 2, paddingHorizontal: 8, paddingVertical: 6 },
  tool: { width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  toolOn: { backgroundColor: c.activeBg },
  toolPressed: { backgroundColor: c.sand },
  toolOff: { opacity: 0.35 },
  sep: { width: StyleSheet.hairlineWidth, height: 22, backgroundColor: c.line, marginHorizontal: 6 },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 6 },
  linkInput: {
    flex: 1, minWidth: 0, height: 40, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1.5, borderColor: c.focus,
    color: c.ink, fontSize: 16, backgroundColor: c.surface,
  },
  textBtn: { paddingHorizontal: 8, height: 40, justifyContent: 'center' },
  textBtnLabel: { color: c.link, fontSize: 15, fontWeight: '600' },
  textBtnStrong: { fontWeight: '800' },
})
