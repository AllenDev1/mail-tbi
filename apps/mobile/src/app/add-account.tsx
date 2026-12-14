import { useRouter } from 'expo-router'
import { LoginScreen } from '../components/Login'
import { useSession } from '../lib/session'

/** Signs in to another account without leaving the ones already on this phone. */
export default function AddAccountScreen() {
  const router = useRouter()
  const { addSignedIn } = useSession()
  // Adding opens the new account, which starts the app afresh on its inbox and closes this sheet.
  // Signing in again to the account on screen keeps it, so the sheet closes itself.
  return <LoginScreen onSignedIn={async (r) => { await addSignedIn(r); if (router.canGoBack()) router.back() }} onCancel={() => router.back()} />
}
