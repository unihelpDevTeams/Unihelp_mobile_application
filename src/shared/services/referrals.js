import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Crypto from 'expo-crypto'
import * as Application from 'expo-application'
import { getApiUrl, postJson } from './backend'

const PENDING_REFERRAL_KEY = '@unihelp_pending_referral_v1'
const VISITOR_ID_KEY = '@unihelp_referral_visitor_v1'
const INSTALL_REFERRER_PROCESSED_KEY = '@unihelp_install_referrer_processed_v1'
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

async function savePendingCode(code) {
  await AsyncStorage.setItem(PENDING_REFERRAL_KEY, JSON.stringify({ code: code.toUpperCase(), capturedAt: Date.now() }))
}

export async function savePendingReferralCode(code) {
  const normalized = String(code || '').trim().toUpperCase()
  if (!isReferralCode(normalized)) {
    await AsyncStorage.removeItem(PENDING_REFERRAL_KEY)
    return null
  }
  await savePendingCode(normalized)
  return normalized
}

async function recordClick(code, source, suppliedVisitorId) {
  const visitorId = suppliedVisitorId || await getVisitorId()
  try {
    await fetch(`${getApiUrl()}/api/partners/referrals/click`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ referralCode: code, visitorId, source }),
    })
  } catch (error) {
    console.warn('[Referral] Could not record referral click:', error?.message || error)
  }
}

export async function captureReferralLink(rawUrl, { source = 'android_app_link', persist = true } = {}) {
  try {
    const parsedUrl = new URL(String(rawUrl))
    const code = parsedUrl.searchParams.get('ref')?.trim()
    if (!isReferralCode(code)) return null

    if (persist) await savePendingCode(code)
    const visitorId = parsedUrl.searchParams.get('vid') || undefined
    void recordClick(code.toUpperCase(), source, visitorId)
    return code.toUpperCase()
  } catch (error) {
    console.warn('[Referral] Could not capture referral link:', error?.message || error)
    return null
  }
}

export async function captureInstallReferral() {
  if (Application.applicationId !== 'com.zenithdev.unihelp') return null
  try {
    if (await AsyncStorage.getItem(INSTALL_REFERRER_PROCESSED_KEY)) return null
    const rawReferrer = await Application.getInstallReferrerAsync()
    const params = new URLSearchParams(String(rawReferrer || '').replace(/^\?/, ''))
    const code = params.get('ref')?.trim()
    if (!isReferralCode(code)) return null
    await savePendingCode(code)
    const visitorId = params.get('vid') || undefined
    if (!visitorId) await recordClick(code.toUpperCase(), 'android_install_referrer')
    await AsyncStorage.setItem(INSTALL_REFERRER_PROCESSED_KEY, '1')
    return code.toUpperCase()
  } catch (error) {
    if (!String(error?.code || '').includes('INSTALL_REFERRER_UNAVAILABLE')) {
      console.warn('[Referral] Play install referrer unavailable:', error?.message || error)
    }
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

export async function resolveReferralCode(referralCode) {
  if (!isReferralCode(referralCode)) return null
  try {
    const response = await fetch(`${getApiUrl()}/api/partners/referrals/resolve?code=${encodeURIComponent(referralCode)}`)
    if (!response.ok) return null
    return await response.json()
  } catch (error) {
    console.warn('[Referral] Could not resolve partner name:', error?.message || error)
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
    if (error?.responseData?.code === 'REFERRAL_NOT_NEW_USER') {
      await AsyncStorage.removeItem(PENDING_REFERRAL_KEY)
    }
    throw error
  }
}
