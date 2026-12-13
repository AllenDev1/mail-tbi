import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { domainOf, parseAddressList, type EmailAddress } from '@tbi/jmap'
import { matchPeople, type Person } from '../lib/people'
import { useThemedStyles, type Colors } from '../lib/theme'
import { ActionSheet, type SheetOption } from './ActionSheet'
import { Icon } from './Icon'
import { Avatar } from './ui'

/** A recipient line: the addresses already turned into chips, and the text still being typed. */
export type Recipients = { items: string[]; draft: string }

export const recipientsFrom = (text?: string): Recipients =>
  ({ items: (text ?? '').split(/[,;\n]/).map((p) => p.trim()).filter(Boolean), draft: '' })

/** "Ann <ann@x.com>, bob@y.com", with what is still being typed, for parseAddressList. */
export const recipientsText = (r: Recipients) => [...r.items, r.draft.trim()].filter(Boolean).join(', ')

const parse = (item: string): EmailAddress | null => parseAddressList(item).valid[0] ?? null
const looksLikeEmail = (t: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)

type Props = {
  label: string
  value: Recipients
  onChange: (r: Recipients) => void
  people: Person[]
  /** Company domains: anyone else gets a globe on their chip. */
  domains: string[]
  autoFocus?: boolean
  /** Shown at the end of the line: the Cc / Bcc buttons, or the button that closes the line. */
  accessory?: ReactNode
  /** Other lines a chip can be moved to, from its menu. */
  moveTo?: { label: string; onMove: (item: string) => void }[]
  onNotify?: (text: string) => void
  testID?: string
}

/**
 * To, Cc or Bcc. A finished address becomes a chip (after a comma, a space, Return or leaving
 * the field); people from recent mail are suggested as you type. Tap a chip for its menu,
 * Backspace on an empty field selects the last chip and a second Backspace removes it.
 */
export function RecipientField({ label, value, onChange, people, domains, autoFocus, accessory, moveTo, onNotify, testID }: Props) {
  const { c, s } = useThemedStyles(makeStyles)
  const input = useRef<TextInputInstance>(null)
  const [focused, setFocused] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [menuFor, setMenuFor] = useState<number | null>(null)
  const { items, draft } = value

  const taken = useMemo(() => new Set(items.map((i) => parse(i)?.email).filter((e): e is string => !!e)), [items])
  const suggestions = useMemo(() => {
    if (!focused) return []
    if (draft.trim()) return matchPeople(people, draft, taken, 5)
    return items.length ? [] : matchPeople(people, '', taken, 4)
  }, [focused, draft, people, taken, items.length])

  const set = (next: Partial<Recipients>) => onChange({ items, draft, ...next })
  const commit = (parts: string[], rest = '') => {
    const add = parts.map((p) => p.trim()).filter(Boolean)
    onChange({ items: [...items, ...add], draft: rest })
  }

  function onChangeText(t: string) {
    setSelected(null)
    if (/[,;\n]/.test(t)) {
      const parts = t.split(/[,;\n]/)
      const rest = parts.pop() ?? ''
      return commit(parts, rest.trimStart())
    }
    if (t.endsWith(' ') && looksLikeEmail(t.trim())) return commit([t])
    set({ draft: t })
  }

  function onKeyPress(key: string) {
    if (key !== 'Backspace' || draft || !items.length) return void (key !== 'Backspace' && setSelected(null))
    const last = items.length - 1
    if (selected === last) {
      setSelected(null)
      set({ items: items.slice(0, last) })
    } else setSelected(last)
  }

  const pick = (p: Person) => {
    commit([p.name ? `${p.name} <${p.email}>` : p.email])
    input.current?.focus()
  }

  const remove = (i: number) => { setSelected(null); set({ items: items.filter((_, j) => j !== i) }) }

  const menuItem = menuFor === null ? null : items[menuFor]
  const menuAddr = menuItem ? parse(menuItem) : null
  const external = (a: EmailAddress | null) => !!a && !domains.includes(domainOf(a.email))
  // The address under the name, or only "outside the company" when the title is the address.
  const outside = external(menuAddr) ? 'Outside the company' : ''
  const menuSubtitle = !menuAddr ? 'Not a valid address'
    : menuAddr.name ? [menuAddr.email, outside.toLowerCase()].filter(Boolean).join(' · ') : outside || undefined
  const menu: SheetOption[] | null = menuFor === null || !menuItem ? null : [
    ...(menuAddr ? [{ label: 'Copy address', icon: 'copy' as const, onPress: () => {
      void Clipboard.setStringAsync(menuAddr.email).then(() => onNotify?.('Address copied'))
    } }] : []),
    { label: 'Edit', icon: 'pencil', onPress: () => {
      onChange({ items: items.filter((_, j) => j !== menuFor), draft: menuAddr?.email ?? menuItem })
      setTimeout(() => input.current?.focus(), 350)
    } },
    ...(moveTo ?? []).map((m) => ({ label: m.label, icon: 'forward' as const, onPress: () => {
      remove(menuFor)
      m.onMove(menuItem)
    } })),
    { label: 'Remove', icon: 'close', danger: true, onPress: () => remove(menuFor) },
  ]

  return (
    <View>
      <View style={s.row}>
        <Text style={s.label}>{label}</Text>
        <Pressable style={s.field} onPress={() => input.current?.focus()} accessible={false}>
          {items.map((item, i) => {
            const a = parse(item)
            const on = selected === i
            return (
              <Pressable key={`${i}-${item}`} onPress={() => { setSelected(null); setMenuFor(i) }}
                accessibilityRole="button" accessibilityLabel={a ? `${a.name ?? a.email}, ${a.email}` : `${item}, not a valid address`}
                accessibilityHint="Opens options for this recipient"
                style={[s.chip, !a && s.chipBad, on && s.chipOn]}>
                {a ? <Avatar name={a.name || a.email} seed={a.email} size={24} />
                  : <View style={s.badIcon}><Icon name="spam" size={14} color={c.dangerInk} strokeWidth={2} /></View>}
                <Text style={[s.chipText, !a && { color: c.dangerInk }, on && { color: c.activeInk }]} numberOfLines={1}>
                  {a ? a.name || a.email : item}
                </Text>
                {external(a) && <Icon name="globe" size={13} color={on ? c.activeInk : c.muted} />}
              </Pressable>
            )
          })}
          <TextInput ref={input} style={s.input} value={draft} onChangeText={onChangeText}
            onKeyPress={(e) => onKeyPress(e.nativeEvent.key)}
            onSubmitEditing={() => draft.trim() && commit([draft])} submitBehavior="submit" returnKeyType="next"
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); setSelected(null); if (draft.trim()) commit([draft]) }}
            autoFocus={autoFocus} placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false}
            keyboardType="email-address" autoComplete="email" textContentType="emailAddress"
            accessibilityLabel={label} testID={testID} />
        </Pressable>
        {!!accessory && <View style={s.accessory}>{accessory}</View>}
      </View>

      {suggestions.length > 0 && (
        <View style={s.suggest}>
          {!draft.trim() && (
            <View style={s.suggestHead}>
              <Icon name="clock" size={14} color={c.muted} />
              <Text style={s.suggestTitle}>Recent</Text>
            </View>
          )}
          {suggestions.map((p) => (
            <Pressable key={p.email} onPress={() => pick(p)} accessibilityRole="button" accessibilityLabel={`Add ${p.name ?? p.email}, ${p.email}`}
              style={({ pressed }) => [s.person, pressed && { backgroundColor: c.sand }]}>
              <Avatar name={p.name || p.email} seed={p.email} size={36} />
              <View style={s.personText}>
                <Text style={s.personName} numberOfLines={1}>{p.name || p.email}</Text>
                {!!p.name && <Text style={s.personEmail} numberOfLines={1}>{p.email}</Text>}
              </View>
              {!domains.includes(domainOf(p.email)) && <Icon name="globe" size={15} color={c.muted} />}
            </Pressable>
          ))}
        </View>
      )}

      <ActionSheet options={menu} onClose={() => setMenuFor(null)}
        title={menuAddr ? menuAddr.name || menuAddr.email : menuItem ?? undefined}
        subtitle={menuSubtitle} />
    </View>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  // The label and the line's buttons stay on the first line when chips wrap onto more.
  row: { flexDirection: 'row', alignItems: 'flex-start', paddingLeft: 16, paddingRight: 8, minHeight: 52, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  label: { color: c.muted, fontSize: 15, width: 44, lineHeight: 20, paddingTop: 16, marginRight: 10 },
  field: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingVertical: 9 },
  input: { flexGrow: 1, minWidth: 90, color: c.ink, fontSize: 16, paddingVertical: 6, paddingHorizontal: 0 },
  accessory: { flexDirection: 'row', alignItems: 'center', height: 52 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, maxWidth: '100%', borderRadius: 16, paddingLeft: 4, paddingRight: 11, backgroundColor: c.sand },
  chipOn: { backgroundColor: c.activeBg },
  chipBad: { backgroundColor: c.dangerBg },
  badIcon: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  chipText: { flexShrink: 1, color: c.ink, fontSize: 14, fontWeight: '500' },
  suggest: { paddingVertical: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
  suggestHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 2 },
  suggestTitle: { color: c.muted, fontSize: 13, fontWeight: '600' },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 56 },
  personText: { flex: 1, gap: 1 },
  personName: { color: c.ink, fontSize: 15, fontWeight: '600' },
  personEmail: { color: c.muted, fontSize: 13 },
})
