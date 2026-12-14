import { useRef, useState, type Ref } from 'react'
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type ScrollViewInstance, type TextInputInstance, type TextInputProps,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { SignedIn } from '@tbi/jmap'
import { signIn, verifySignIn } from '../lib/api'
import { errorText } from '../lib/errors'
import { dark, useThemedStyles, type Colors } from '../lib/theme'
import { CORAL_GLASS, Glass, hasGlass } from './Glass'
import { Icon, type IconName } from './Icon'
import { Notice } from './ui'

// The page follows the phone's appearance like the rest of the app. The card is Liquid Glass
// on iOS 26 and later, and the theme's solid surface elsewhere.

/**
 * Signs in to an account. With onCancel it adds another account to the phone,
 * opened from the sidebar, and can be closed.
 */
export function LoginScreen({ onSignedIn, onCancel }: { onSignedIn: (r: SignedIn) => Promise<void> | void; onCancel?: () => void }) {
  const { c, s } = useThemedStyles(makeStyles)
  const insets = useSafeAreaInsets()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Set after a correct password when the account uses two-step sign-in.
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')
  const passwordRef = useRef<TextInputInstance>(null)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const scrollHeight = useRef(0)

  async function submit() {
    if (!challenge && (!email.trim() || !password)) return setError('Enter your email and password.')
    if (challenge && !code.trim()) return setError('Enter your code.')
    setBusy(true)
    setError('')
    try {
      if (challenge) return await onSignedIn(await verifySignIn(challenge, code.replace(/\s/g, '')))
      const r = await signIn(email.trim(), password)
      if ('challenge' in r) {
        setChallenge(r.challenge)
        setPassword('')
        setBusy(false)
        return
      }
      await onSignedIn(r.signedIn)
    } catch (e) {
      setError(errorText(e))
      setCode('')
      setBusy(false)
    }
  }

  const label = busy ? 'Signing in…' : challenge ? 'Verify' : 'Sign in'

  return (
    <View style={s.fill}>
      {/* Padding on Android too: edge to edge, the keyboard covers the window instead of resizing it. */}
      <KeyboardAvoidingView style={s.flex} behavior="padding">
        {/* Scrolls when the keyboard leaves too little room, instead of squeezing the form. When the keyboard
            makes it shorter, it scrolls to the end so the button stays in sight under the field. */}
        <ScrollView ref={scrollRef} style={s.flex} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height
            if (h < scrollHeight.current) scrollRef.current?.scrollToEnd({ animated: true })
            scrollHeight.current = h
          }}
          contentContainerStyle={[s.scroll, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
          <Image source={require('../../assets/logo-mark.png')} style={s.logo} resizeMode="contain" accessibilityIgnoresInvertColors />
          {!!onCancel && (
            <View style={s.adding}>
              <Text style={s.addingTitle} accessibilityRole="header">Add an account</Text>
              <Text style={s.addingBody}>You stay signed in to your other accounts. Switch between them from the menu.</Text>
            </View>
          )}

          <Glass style={s.card} fallback={c.surface}>
            {challenge ? (
              <LoginField label="Authenticator code" icon="key" autoFocus keyboardType="number-pad" autoComplete="one-time-code"
                textContentType="oneTimeCode" value={code} onChangeText={setCode} onSubmitEditing={submit} returnKeyType="go" />
            ) : (
              <View style={s.fields}>
                <LoginField label="Email" icon="mail" autoCapitalize="none" autoCorrect={false}
                  autoComplete="email" keyboardType="email-address" textContentType="username" value={email} onChangeText={setEmail}
                  returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordRef.current?.focus()} />
                <LoginField ref={passwordRef} label="Password" icon="lock" secret textContentType="password"
                  autoComplete="current-password" value={password} onChangeText={setPassword} onSubmitEditing={submit} returnKeyType="go" />
              </View>
            )}

            {!!error && <Notice kind="error">{error}</Notice>}

            {/* iOS 26: coral-tinted glass that responds to touch, white label. Elsewhere the solid coral button. */}
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy, busy }} disabled={busy} onPress={submit}
              style={({ pressed }) => [hasGlass ? s.buttonHit : [s.button, s.buttonSolid, pressed && s.pressed], busy && s.busy]}>
              {hasGlass ? (
                <Glass style={s.button} tint={c === dark ? CORAL_GLASS.dark : CORAL_GLASS.light} interactive>
                  {busy && <ActivityIndicator color={c.white} />}
                  <Text style={[s.buttonText, { color: c.white }]}>{label}</Text>
                </Glass>
              ) : (
                <>
                  {busy && <ActivityIndicator color={c.onCoral} />}
                  <Text style={[s.buttonText, { color: c.onCoral }]}>{label}</Text>
                </>
              )}
            </Pressable>

            {!!challenge && (
              <Pressable onPress={() => { setChallenge(''); setCode(''); setError('') }} hitSlop={10} accessibilityRole="button">
                <Text style={s.link}>Back</Text>
              </Pressable>
            )}
          </Glass>
        </ScrollView>
      </KeyboardAvoidingView>
      {!!onCancel && (
        <Pressable onPress={onCancel} hitSlop={12} accessibilityRole="button" accessibilityLabel="Cancel"
          style={({ pressed }) => [s.close, { top: (Platform.OS === 'ios' ? 0 : insets.top) + 14 }, pressed && { opacity: 0.6 }]}>
          <Icon name="close" size={22} color={c.ink2} />
        </Pressable>
      )}
    </View>
  )
}

/** A label over a rounded input with a leading icon. The whole box focuses the input, the icon included. */
function LoginField({ ref, label, icon, secret, ...props }: TextInputProps & {
  ref?: Ref<TextInputInstance>; label: string; icon: IconName; secret?: boolean
}) {
  const { c, s } = useThemedStyles(makeStyles)
  const inner = useRef<TextInputInstance>(null)
  const [focused, setFocused] = useState(false)
  const [shown, setShown] = useState(false)
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable onPress={() => inner.current?.focus()} accessible={false} style={[s.box, focused && s.boxFocused]}>
        <Icon name={icon} size={19} color={focused ? c.link : c.muted} />
        <TextInput placeholderTextColor={c.muted} accessibilityLabel={label} selectionColor={c.coral}
          ref={(el) => {
            inner.current = el
            if (typeof ref === 'function') ref(el)
            else if (ref) ref.current = el
          }}
          {...(secret && { autoCapitalize: 'none', autoCorrect: false, spellCheck: false })}
          {...props} secureTextEntry={secret && !shown}
          onFocus={(e) => { setFocused(true); props.onFocus?.(e) }}
          onBlur={(e) => { setFocused(false); props.onBlur?.(e) }}
          style={s.input} />
        {secret && (
          <Pressable onPress={() => setShown(!shown)} hitSlop={8} style={s.eye} accessibilityRole="button"
            accessibilityLabel={shown ? 'Hide password' : 'Show password'}>
            <Icon name={shown ? 'eyeOff' : 'eye'} size={20} color={c.muted} />
          </Pressable>
        )}
      </Pressable>
    </View>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  fill: { flex: 1, backgroundColor: c.paper },
  flex: { flex: 1 },
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 20, gap: 28 },
  logo: { width: 72, height: 86, alignSelf: 'center' },
  adding: { gap: 6, marginTop: -8 },
  addingTitle: { fontSize: 22, fontWeight: '800', color: c.ink, textAlign: 'center' },
  addingBody: { fontSize: 15, color: c.muted, textAlign: 'center', paddingHorizontal: 12 },
  close: {
    position: 'absolute', left: 14, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center',
    backgroundColor: c.surface,
  },
  card: {
    gap: 26, paddingHorizontal: 24, paddingTop: 30, paddingBottom: 26, borderRadius: 32,
    // Only drawn where there is no glass, which brings its own edge.
    ...(!hasGlass && { borderWidth: StyleSheet.hairlineWidth, borderColor: c.line }),
  },
  fields: { gap: 18 },
  field: { gap: 8 },
  label: { fontSize: 13, fontWeight: '600', color: c.muted, marginLeft: 4 },
  // A faint fill that works on the glass and on the solid card, darker or lighter than what is under it.
  box: {
    flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, paddingHorizontal: 16, borderRadius: 16,
    backgroundColor: c === dark ? 'rgba(255,255,255,0.06)' : 'rgba(29,34,56,0.045)',
    borderWidth: 1.5, borderColor: 'transparent',
  },
  boxFocused: { borderColor: c.focus, backgroundColor: c === dark ? 'rgba(245,131,107,0.08)' : 'rgba(245,131,107,0.06)' },
  input: { flex: 1, minHeight: 50, fontSize: 16, color: c.ink, paddingHorizontal: 0, paddingVertical: 12 },
  eye: { height: 50, justifyContent: 'center' },
  buttonHit: { borderRadius: 26, marginTop: 4 },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 26 },
  buttonSolid: { backgroundColor: c.coral, marginTop: 4 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
  busy: { opacity: 0.7 },
  buttonText: { fontSize: 16, fontWeight: '700' },
  link: { color: c.link, textAlign: 'center', fontWeight: '600' },
})
