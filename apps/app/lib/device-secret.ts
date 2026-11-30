/**
 * A random 256-bit secret that identifies this phone to the sign-in server, so
 * a correct email code can trust the phone for the rest of the Kampala day
 * (see apps/web/src/lib/mobile-trusted-device.ts). Kept in SecureStore and not
 * removed on sign-out: on a shared till phone each person's trust is separate,
 * because the server keys it by person, facility and this secret together.
 */
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import { encodeKey } from '../../../packages/db/src/offline-crypto'

const DEVICE_SECRET_KEY = 'synapse_login_device_secret_v1'

export async function getLoginDeviceSecret(): Promise<string | undefined> {
  try {
    const existing = await SecureStore.getItemAsync(DEVICE_SECRET_KEY)
    if (existing && existing.length >= 43) return existing
    const created = encodeKey(Crypto.getRandomBytes(32))
    await SecureStore.setItemAsync(DEVICE_SECRET_KEY, created)
    return created
  } catch {
    // Without a secret the server simply asks for the code, as before.
    return undefined
  }
}
