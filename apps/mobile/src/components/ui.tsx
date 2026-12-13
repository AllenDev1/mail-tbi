import { useState, type ReactNode, type Ref } from 'react'
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type PressableProps, type StyleProp,
  type TextInputInstance, type TextInputProps, type ViewStyle,
} from 'react-native'
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { initials } from '../lib/message'
import { useSession } from '../lib/session'
import { avatarColor, useThemedStyles, type Colors } from '../lib/theme'
import { Icon, type IconName } from './Icon'

// ----------------------------------------------------------------- buttons

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function Button({ title, onPress, variant = 'secondary', icon, busy, disabled, style, small, testID }: {
  title: string; onPress: () => void; variant?: Variant; icon?: IconName; busy?: boolean; disabled?: boolean
  style?: StyleProp<ViewStyle>; small?: boolean; testID?: string
}) {
  const { c, s } = useThemedStyles(makeStyles)
  const ink = variant === 'primary' ? c.onCoral : variant === 'danger' ? c.dangerInk : c.ink
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy} onPress={onPress}
      style={({ pressed }) => [s.btn, small && s.btnSmall, s[variant], pressed && s.pressed, (disabled || busy) && s.disabled, style]}>
      {busy ? <ActivityIndicator color={ink} /> : icon && <Icon name={icon} size={small ? 17 : 19} color={ink} />}
      <Text style={[s.btnText, small && s.btnTextSmall, { color: ink }]}>{title}</Text>
    </Pressable>
  )
}

/** A 44-point round touch target holding one icon. */
export function IconButton({ name, label, onPress, color, size = 22, disabled, active, testID, ...rest }: {
  name: IconName; label: string; onPress: () => void; color?: string; size?: number; disabled?: boolean
  active?: boolean; testID?: string
} & Pick<PressableProps, 'hitSlop' | 'onLongPress'>) {
  const { c, s } = useThemedStyles(makeStyles)
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [s.iconBtn, pressed && { backgroundColor: c.sand }, disabled && s.disabled]} {...rest}>
      <Icon name={name} size={size} color={color ?? c.ink} fill={active ? (color ?? c.ink) : 'none'} />
    </Pressable>
  )
}

// ------------------------------------------------------------------ avatar

export function Avatar({ name, seed, size = 40 }: { name: string; seed?: string; size?: number }) {
  const { c } = useThemedStyles(makeStyles)
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: avatarColor(c, (seed ?? name).toLowerCase()), alignItems: 'center', justifyContent: 'center' }}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text style={{ color: c.avatarInk, fontWeight: '700', fontSize: size * 0.38 }}>{initials(name)}</Text>
    </View>
  )
}

// ----------------------------------------------------------------- notices

export function Notice({ kind, children, icon }: { kind: 'error' | 'warn' | 'ok' | 'info'; children: ReactNode; icon?: IconName }) {
  const { c, s } = useThemedStyles(makeStyles)
  const [bg, ink] = kind === 'error' ? [c.dangerBg, c.dangerInk] : kind === 'warn' ? [c.warnBg, c.warnText] : kind === 'ok' ? [c.okBg, c.okInk] : [c.sand, c.ink2]
  return (
    <View style={[s.notice, { backgroundColor: bg }]} accessibilityRole={kind === 'error' ? 'alert' : undefined}>
      {icon && <Icon name={icon} size={18} color={ink} />}
      <Text style={[s.noticeText, { color: ink }]}>{children}</Text>
    </View>
  )
}

/** A full-screen message for empty and failed states, with an optional action. */
export function EmptyState({ icon, title, body, action }: { icon: IconName; title: string; body?: string; action?: ReactNode }) {
  const { c, s } = useThemedStyles(makeStyles)
  return (
    <View style={s.empty}>
      <View style={s.emptyIcon}><Icon name={icon} size={30} color={c.muted} /></View>
      <Text style={s.emptyTitle}>{title}</Text>
      {!!body && <Text style={s.emptyBody}>{body}</Text>}
      {action}
    </View>
  )
}

// ------------------------------------------------------------------ fields

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const { s } = useThemedStyles(makeStyles)
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      {children}
      {!!hint && <Text style={s.hint}>{hint}</Text>}
    </View>
  )
}

export function Input({ ref, style, ...props }: TextInputProps & { ref?: Ref<TextInputInstance> }) {
  const { c, s } = useThemedStyles(makeStyles)
  const [focused, setFocused] = useState(false)
  return (
    <TextInput ref={ref} placeholderTextColor={c.muted} {...props}
      onFocus={(e) => { setFocused(true); props.onFocus?.(e) }}
      onBlur={(e) => { setFocused(false); props.onBlur?.(e) }}
      style={[s.input, focused && s.inputFocused, style]} />
  )
}

/** A password input with a show/hide button, like the web app's. */
export function PasswordInput({ ref, ...props }: Omit<TextInputProps, 'secureTextEntry'> & { ref?: Ref<TextInputInstance> }) {
  const { c, s } = useThemedStyles(makeStyles)
  const [shown, setShown] = useState(false)
  const [focused, setFocused] = useState(false)
  return (
    <View style={[s.input, s.passwordWrap, focused && s.inputFocused]}>
      <TextInput ref={ref} placeholderTextColor={c.muted} autoCapitalize="none" autoCorrect={false} spellCheck={false}
        {...props} secureTextEntry={!shown}
        onFocus={(e) => { setFocused(true); props.onFocus?.(e) }}
        onBlur={(e) => { setFocused(false); props.onBlur?.(e) }}
        style={s.passwordInput} />
      <Pressable onPress={() => setShown(!shown)} hitSlop={8} style={s.eye} accessibilityRole="button"
        accessibilityLabel={shown ? 'Hide password' : 'Show password'}>
        <Icon name={shown ? 'eyeOff' : 'eye'} size={21} color={c.muted} />
      </Pressable>
    </View>
  )
}

// ---------------------------------------------------------------- snackbar

/** The undo bar and short confirmations, above the home indicator. */
export function Snackbar() {
  const { c, s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const { snack, undo, dismissSnack } = useSession()
  if (!snack) return null
  return (
    <Animated.View key={snack.id} entering={FadeInDown.duration(180)} exiting={FadeOutDown.duration(150)}
      style={[s.snack, { bottom: insets.bottom + 12, backgroundColor: snack.error ? c.dangerInk : c.scrim }]}
      accessibilityLiveRegion="polite" accessibilityRole={snack.error ? 'alert' : undefined}>
      <Text style={[s.snackText, { color: snack.error ? c.white : c.onScrim }]} numberOfLines={3}>{snack.text}</Text>
      {snack.undo
        ? <Pressable onPress={undo} hitSlop={10} accessibilityRole="button"><Text style={[s.snackAction, { color: c.scrimAction }]}>Undo</Text></Pressable>
        : <Pressable onPress={dismissSnack} hitSlop={10} accessibilityRole="button" accessibilityLabel="Dismiss">
            <Icon name="close" size={18} color={snack.error ? c.white : c.onScrim} />
          </Pressable>}
    </Animated.View>
  )
}

/** The height the snackbar takes, so floating buttons can move out of its way. */
export const SNACK_SPACE = 64

// ------------------------------------------------------------------ styles

const makeStyles = (c: Colors) => StyleSheet.create({
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 50, paddingHorizontal: 20, borderRadius: 14 },
  btnSmall: { minHeight: 40, paddingHorizontal: 14, borderRadius: 999 },
  primary: { backgroundColor: c.coral },
  secondary: { backgroundColor: c.sand },
  ghost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: c.line },
  danger: { backgroundColor: c.dangerBg },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
  disabled: { opacity: 0.5 },
  btnText: { fontSize: 16, fontWeight: '700' },
  btnTextSmall: { fontSize: 14, fontWeight: '600' },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  notice: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12, alignItems: 'flex-start' },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10, minHeight: 360 },
  emptyIcon: { width: 64, height: 64, borderRadius: 32, backgroundColor: c.sand, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: c.ink, textAlign: 'center' },
  emptyBody: { fontSize: 15, lineHeight: 21, color: c.muted, textAlign: 'center', maxWidth: 300 },
  field: { gap: 8 },
  label: { fontSize: 13, fontWeight: '600', color: c.muted },
  hint: { fontSize: 13, color: c.muted, lineHeight: 18 },
  input: { backgroundColor: c.surface, color: c.ink, borderWidth: 1, borderColor: c.line, borderRadius: 12, paddingHorizontal: 16, minHeight: 52, fontSize: 16 },
  inputFocused: { borderColor: c.focus, borderWidth: 1.5 },
  passwordWrap: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 0 },
  passwordInput: { flex: 1, color: c.ink, fontSize: 16, paddingHorizontal: 16, minHeight: 50 },
  eye: { paddingHorizontal: 14, height: 50, justifyContent: 'center' },
  snack: {
    position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 18, paddingVertical: 14,
    borderRadius: 14, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6,
  },
  snackText: { flex: 1, fontSize: 15, fontWeight: '500' },
  snackAction: { fontSize: 15, fontWeight: '800' },
})
