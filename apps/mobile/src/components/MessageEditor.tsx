import { useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, TextInput, type TextInputInstance } from 'react-native'
import Constants, { ExecutionEnvironment } from 'expo-constants'
import type * as EnrichedModule from 'react-native-enriched-html'
import { editorHtmlForSending, editorHtmlToText, textToEditorHtml } from '../lib/richtext'
import { useThemedStyles, type Colors } from '../lib/theme'
import { FormatBar } from './FormatBar'

// The rich text editor is native code, which Expo Go does not have: there the composer keeps
// the plain text box, so the app still runs. Loaded only when present, as rendering it without
// its native side is a red screen.
const Enriched: typeof EnrichedModule | null = Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  ? null
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  : require('react-native-enriched-html')

export type MessageBody = { text: string; html?: string }

/**
 * The composer's message body. `input` goes in the scrolling form, `bar` (the format bar,
 * none in Expo Go) below it, on top of the keyboard.
 */
export function useMessageEditor({ initialText, placeholder }: { initialText: string; placeholder: string }) {
  const { c, s } = useThemedStyles(makeStyles)
  const rich = useRef<EnrichedModule.EnrichedTextInputInstance>(null)
  const plain = useRef<TextInputInstance>(null)
  const [edited, setEdited] = useState(false)
  // Set while the signature goes in, so that change is not counted as typing.
  const setting = useRef(false)
  const typed = useRef(false)

  // Rich: uncontrolled, starting from this HTML; its HTML is read when sending.
  const [startHtml] = useState(() => (initialText ? textToEditorHtml(initialText) : undefined))
  const [focused, setFocused] = useState(false)
  const [format, setFormat] = useState<EnrichedModule.OnChangeStateEvent | null>(null)
  const [selection, setSelection] = useState<EnrichedModule.OnChangeSelectionEvent | null>(null)
  const [link, setLink] = useState<EnrichedModule.OnLinkDetected | null>(null)
  // Plain (Expo Go): a controlled text box.
  const [text, setText] = useState(initialText)

  const htmlStyle = useMemo<EnrichedModule.HtmlStyle>(() => ({
    blockquote: { borderColor: c.line, borderWidth: 2, gapWidth: 12, color: c.muted },
    a: { color: c.link, textDecorationLine: 'underline' },
    ul: { bulletColor: c.ink, bulletSize: 6, marginLeft: 8, gapWidth: 12 },
    ol: { markerColor: c.ink, marginLeft: 8, gapWidth: 12 },
  }), [c])

  function changed() {
    if (setting.current) return
    typed.current = true
    setEdited(true)
  }

  let input: ReactNode
  let bar: ReactNode = null
  if (Enriched) {
    // Grows with its text (no scrolling of its own), so the whole message scrolls as one.
    input = (
      <Enriched.EnrichedTextInput ref={rich} defaultValue={startHtml} placeholder={placeholder} placeholderTextColor={c.muted}
        style={s.body} scrollEnabled={false} selectionColor={c.coral} cursorColor={c.coral} htmlStyle={htmlStyle}
        onChangeText={changed} onChangeState={(e) => setFormat(e.nativeEvent)} onChangeSelection={(e) => setSelection(e.nativeEvent)}
        onLinkDetected={setLink} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        accessibilityLabel={placeholder} testID="body" />
    )
    bar = <FormatBar editor={rich} visible={focused} state={format} selection={selection} link={link} />
  } else {
    input = (
      <TextInput ref={plain} placeholderTextColor={c.muted} style={s.body} multiline scrollEnabled={false} placeholder={placeholder}
        value={text} onChangeText={(t) => { setText(t); changed() }} textAlignVertical="top" accessibilityLabel={placeholder} testID="body" />
    )
  }

  return {
    input,
    bar,
    /** Something was typed in the body. */
    edited,
    /** Puts the caret at the start of the body, above a quoted reply. */
    focusStart() {
      if (rich.current) { rich.current.focus(); rich.current.setSelection(0, 0) }
      else { plain.current?.focus(); plain.current?.setSelection(0, 0) }
    },
    /** Starts a new message with the signature, unless something was typed already. */
    addSignature(sig: string) {
      if (initialText || typed.current) return
      const body = `\n\n-- \n${sig}`
      setting.current = true
      setTimeout(() => { setting.current = false }, 300)
      if (rich.current) rich.current.setValue(textToEditorHtml(body))
      else setText(body)
    },
    /** The message's text part, and its HTML part when there is a rich editor. */
    async getBody(): Promise<MessageBody> {
      if (!rich.current) return { text }
      const raw = await rich.current.getHTML()
      return { text: editorHtmlToText(raw), html: editorHtmlForSending(raw) }
    },
  }
}

const makeStyles = (c: Colors) => StyleSheet.create({
  body: { flex: 1, minHeight: 240, color: c.ink, fontSize: 16, lineHeight: 23, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 40 },
})
