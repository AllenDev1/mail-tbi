import { useRef, useState } from 'react'
import { Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, type TextInputInstance } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import type { Me } from '@tbi/jmap'
import { signIn, verifySignIn } from '../lib/api'
import { errorText } from '../lib/errors'
import { useThemedStyles, type Colors } from '../lib/theme'
import { Button, Field, Input, Notice, PasswordInput } from './ui'

export function LoginScreen({ onSignedIn }: { onSignedIn: (me: Me) => void }) {
  const { s } = useThemedStyles(makeStyles)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Set after a correct password when the account uses two-step sign-in.
  const [challenge, setChallenge] = useState('')
  const [code, setCode] = useState('')
  const passwordRef = useRef<TextInputInstance>(null)

  async function submit() {
    if (!challenge && (!email.trim() || !password)) return setError('Enter your email address and password.')
    if (challenge && !code.trim()) return setError('Enter the code from your authenticator app.')
    setBusy(true)
    setError('')
    try {
      if (challenge) return onSignedIn(await verifySignIn(challenge, code.replace(/\s/g, '')))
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
    <SafeAreaView style={s.fill}>
      <KeyboardAvoidingView style={s.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {/* Scrolls when the keyboard leaves too little room, instead of squeezing the form. */}
        <ScrollView contentContainerStyle={s.login} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
          <Image source={require('../../assets/logo-mark.png')} style={s.logo} resizeMode="contain" accessibilityIgnoresInvertColors />
          <View style={s.head}>
            <Text style={s.h1} accessibilityRole="header">{challenge ? 'Two-step sign-in' : 'Sign in to Mail'}</Text>
            <Text style={s.lead}>
              {challenge
                ? 'Enter the 6-digit code from your authenticator app, or one of your recovery codes.'
                : 'Use your company email address and password.'}
            </Text>
          </View>
          {challenge ? (
            <Field label="Code">
              <Input placeholder="123456" autoFocus keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode"
                accessibilityLabel="Code" value={code} onChangeText={setCode} onSubmitEditing={submit} returnKeyType="go" />
            </Field>
          ) : (
            <View style={{ gap: 16 }}>
              <Field label="Work email">
                <Input placeholder="you@thebrilliantideas.com" autoCapitalize="none" autoCorrect={false} autoComplete="email"
                  keyboardType="email-address" textContentType="username" accessibilityLabel="Work email" value={email}
                  onChangeText={setEmail} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordRef.current?.focus()} />
              </Field>
              <Field label="Password">
                <PasswordInput ref={passwordRef} placeholder="Password" textContentType="password" autoComplete="current-password"
                  accessibilityLabel="Password" value={password} onChangeText={setPassword} onSubmitEditing={submit} returnKeyType="go" />
              </Field>
            </View>
          )}
          {!!error && <Notice kind="error">{error}</Notice>}
          <Button variant="primary" title={busy ? 'Signing in…' : challenge ? 'Verify' : 'Sign in'} busy={busy} onPress={submit} />
          {!!challenge && (
            <Pressable onPress={() => { setChallenge(''); setCode(''); setError('') }} hitSlop={10} accessibilityRole="button">
              <Text style={s.link}>Start over</Text>
            </Pressable>
          )}
          <Text style={s.fine}>Private company system. Your mail stays on company servers.</Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const makeStyles = (c: Colors) => StyleSheet.create({
  fill: { flex: 1, backgroundColor: c.paper },
  login: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 28, paddingVertical: 32, gap: 24 },
  logo: { width: 60, height: 72 },
  head: { gap: 8 },
  h1: { fontSize: 30, lineHeight: 36, fontWeight: '700', color: c.ink, letterSpacing: -0.4 },
  lead: { fontSize: 15, lineHeight: 21, color: c.muted },
  link: { color: c.link, textAlign: 'center', fontWeight: '600' },
  fine: { color: c.muted, fontSize: 12, textAlign: 'center' },
})
