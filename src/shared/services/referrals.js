import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Crypto from 'expo-crypto'
import { getApiUrl, postJson } from './backend'

const PENDING_REFERRAL_KEY = '@unihelp_pending_referral_v1'
const VISITOR_ID_KEY = '@unihelp_referral_visitor_v1'
const REFERRAL_TTL_MS = 30 * 24 * 60 * 60 * 1000

const isReferralCode = (value) => /^[A-Za-z0-9_-]{4,32}$/.test(String(value || ''))

async function getVisitorId() {
  const existing = await AsyncStorage.getItem(VISITOR_ID_KEY)
  if (existing) return existing
  const bytes = await Crypto.getRandomBytesAsync(16)
  const visitorId = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  await AsyncStorage.setItem(VISITOR_ID_KEY, visitorId)
  return visitorId
}

export async function captureReferralLink(rawUrl, { source = 'android_app_link', persist = true } = {}) {
  try {
    const parsedUrl = new URL(String(rawUrl))
    const code = parsedUrl.searchParams.get('ref')?.trim()
    if (!isReferralCode(code)) return null

    if (persist) {
      await AsyncStorage.setItem(PENDING_REFERRAL_KEY, JSON.stringify({ code: code.toUpperCase(), capturedAt: Date.now() }))
    }

    const visitorId = await getVisitorId()
    await fetch(`${getApiUrl()}/api/partners/referrals/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ referralCode: code, visitorId, source }),
    })
    return code.toUpperCase()
  } catch (error) {
    console.warn('[Referral] Could not capture referral link:', error?.message || error)
    return null
  }
}

export async function getPendingReferralCode() {
  try {
    const raw = await AsyncStorage.getItem(PENDING_REFERRAL_KEY)
    if (!raw) return null
    const pending = JSON.parse(raw)
    if (!isReferralCode(pending?.code) || Date.now() - Number(pending.capturedAt) > REFERRAL_TTL_MS) {
      await AsyncStorage.removeItem(PENDING_REFERRAL_KEY)
      return null
    }
    return pending.code
  } catch {
    return null
  }
}

export async function submitPendingReferralAttribution() {
  const referralCode = await getPendingReferralCode()
  if (!referralCode) return null

  try {
    const result = await postJson('/api/partners/referrals/attribute', { referralCode })
    if (result?.success) await AsyncStorage.removeItem(PENDING_REFERRAL_KEY)
    return result
  } catch (error) {
    if (error?.status === 404 || error?.status === 409) {
      await AsyncStorage.removeItem(PENDING_REFERRAL_KEY)
    }
    throw error
  }
}
