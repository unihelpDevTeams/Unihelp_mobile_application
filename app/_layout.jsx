import { Stack, usePathname, useRootNavigationState, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BlurTargetView } from 'expo-blur';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  BackHandler,
  Pressable,
  Platform,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Accelerometer } from 'expo-sensors';
import * as Haptics from 'expo-haptics';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFonts, Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold } from '@expo-google-fonts/manrope';
import { useFonts as useSoraFonts, Sora_400Regular, Sora_500Medium, Sora_600SemiBold, Sora_700Bold, Sora_800ExtraBold } from '@expo-google-fonts/sora';
import * as Linking from 'expo-linking';
import '@/global.css';
import { AuthProvider, hasRequiredProfileDetails, useAuth } from '../context/AuthContext';
import { parseDeepLink, readPendingDeepLink, clearPendingDeepLink, savePendingDeepLink } from '../utils/deepLink';
import { captureInstallReferral, captureReferralLink, submitPendingReferralAttribution } from '../src/shared/services/referrals';
import { AIProvider } from '../src/shared/context/AIContext';
import RoleGuard from '../components/RoleGuard';
import { PushNotificationBootstrap } from '../hooks/usePushNotifications';
import { ThemeProvider, useTheme, ThemeGate } from '../src/shared/theme/ThemeContext';
import PromoSpotlight from '../src/shared/components/PromoSpotlight/PromoSpotlight';
import { usePromoSpotlight } from '../src/shared/hooks/usePromoSpotlight';
import { FullScreenLoader } from '../src/shared/components/AILoaders';
import { NetworkProvider, useNetwork } from '../context/NetworkContext';
import OfflineBanner from '../components/OfflineBanner';
import { isPremiumActive } from '../src/shared/services/premium';
import { submitReport } from '../src/shared/services/support';
import { useAppUpdates } from '../hooks/useAppUpdates';

export const unstable_settings = {
  anchor: '(tabs)',
};

const PROFILE_REMINDER_KEY = '@unihelp_profile_completion_reminder_v1';
const PROFILE_REMINDER_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function ProfileCompletionMarquee({ colors, onAction, onDismiss }) {
  const [translateY] = useState(() => new Animated.Value(-18));

  useEffect(() => {
    Animated.spring(translateY, { toValue: 0, damping: 18, stiffness: 180, mass: 0.8, useNativeDriver: true }).start();
  }, [translateY]);

  return (
    <Animated.View style={{ transform: [{ translateY }], backgroundColor: colors.brandLight, borderBottomWidth: 1, borderBottomColor: colors.brandBorder, paddingHorizontal: 16, paddingVertical: 10 }} accessibilityRole="alert">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand }}>
          <Text style={{ color: colors.onBrand, fontSize: 16, fontWeight: '900' }}>!</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.textPrimary, fontSize: 13, fontWeight: '900' }}>Finish setting up your profile</Text>
          <Text style={{ color: colors.textSecondary, fontSize: 11.5, lineHeight: 16, marginTop: 2 }}>Add your school, department and level for the complete UniHelp experience.</Text>
        </View>
        <Pressable onPress={onAction} hitSlop={8} style={({ pressed }) => ({ backgroundColor: colors.brand, borderRadius: 9, paddingHorizontal: 10, paddingVertical: 8, opacity: pressed ? 0.75 : 1 })} accessibilityRole="button" accessibilityLabel="Complete your profile">
          <Text style={{ color: colors.onBrand, fontSize: 11.5, fontWeight: '900' }}>Complete</Text>
        </Pressable>
        <Pressable onPress={onDismiss} hitSlop={8} accessibilityRole="button" accessibilityLabel="Dismiss profile completion reminder">
          <Text style={{ color: colors.textSecondary, fontSize: 22, lineHeight: 22 }}>×</Text>
        </Pressable>
      </View>
    </Animated.View>
  );
}

function AppContent() {
  const { colors, isDark, themeLoaded } = useTheme();
  const { loading: authLoading, profile, profileSyncing, user } = useAuth();
  const {
    promo,
    visible: promoVisible,
    decisionComplete: promoDecisionComplete,
    dismiss: dismissPromo,
    markClicked: markPromoClicked,
  } = usePromoSpotlight();
  const { isOnline } = useNetwork();
  const router = useRouter();
  const pathname = usePathname();
  const rootNavigationState = useRootNavigationState();
  const promoBlurTarget = useRef(null);
  const premiumUnlocked = isPremiumActive(profile);
  const navigationReady = Boolean(rootNavigationState?.key);
  const { updateApplied } = useAppUpdates();

  const [reportModalVisible, setReportModalVisible] = useState(false);
  const [reportProblem, setReportProblem] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const [reportError, setReportError] = useState('');
  const lastShakeRef = useRef(0);
  const shakeMagnitudeRef = useRef(0);
  const [profileReminderDismissed, setProfileReminderDismissed] = useState(false);
  const [profileReminderLoadedForUid, setProfileReminderLoadedForUid] = useState(null);
  const seenDeepLinksRef = useRef(new Map());
  const pendingNavigationRef = useRef(null);
  const deepLinkStateRef = useRef(null);

  useEffect(() => {
    deepLinkStateRef.current = { authLoading, navigationReady, profile, profileSyncing, user };
  }, [authLoading, navigationReady, profile, profileSyncing, user]);

  useEffect(() => {
    let active = true;
    if (!user?.uid) {
      return () => { active = false; };
    }

    const key = `${PROFILE_REMINDER_KEY}:${user.uid}`;
    AsyncStorage.getItem(key).then((value) => {
      if (!active) return;
      const dismissedAt = Number(value || 0);
      if (dismissedAt && Date.now() - dismissedAt < PROFILE_REMINDER_SNOOZE_MS) {
        setProfileReminderDismissed(true);
      } else {
        setProfileReminderDismissed(false);
        if (value) AsyncStorage.removeItem(key).catch(() => {});
      }
      setProfileReminderLoadedForUid(user.uid);
    }).catch(() => {
      if (active) {
        setProfileReminderDismissed(false);
        setProfileReminderLoadedForUid(user.uid);
      }
    });

    return () => { active = false; };
  }, [user?.uid]);

  const profileNeedsCompletion = Boolean(
    user?.uid && user.emailVerified && profileReminderLoadedForUid === user.uid && !profileSyncing && profile && !profile?._offline && !hasRequiredProfileDetails(profile)
  );

  const dismissProfileReminder = useCallback(() => {
    setProfileReminderDismissed(true);
    if (user?.uid) AsyncStorage.setItem(`${PROFILE_REMINDER_KEY}:${user.uid}`, String(Date.now())).catch(() => {});
  }, [user]);

  const openProfileCompletion = useCallback(() => {
    dismissProfileReminder();
    router.navigate({ pathname: '/profile', params: { edit: '1' } });
  }, [dismissProfileReminder, router]);

  useEffect(() => {
    captureInstallReferral().catch(() => {});
  }, []);

  // Referral attribution normally runs immediately after signup. Retry once
  // the authenticated profile is available so a temporary sync/network issue
  // cannot prevent a valid new user from receiving the referral reward.
  useEffect(() => {
    if (!user?.uid || authLoading || profileSyncing || profile?._offline) return;
    submitPendingReferralAttribution().catch((error) => {
      console.warn('[Referral] Pending mobile attribution will remain available for retry:', error?.message || error);
    });
  }, [authLoading, profile?._offline, profileSyncing, user?.uid]);

  useEffect(() => {
    const handleUrl = async (url) => {
      const state = deepLinkStateRef.current;
      await captureReferralLink(url, {
        persist: !state.user,
        source: Platform.OS === 'ios' ? 'ios_app_link' : Platform.OS === 'web' ? 'web' : 'android_app_link',
      });
      const match = parseDeepLink(url);
      if (!match) return;

      const key = JSON.stringify(match);
      const now = Date.now();
      const lastSeen = seenDeepLinksRef.current.get(key) || 0;
      if (now - lastSeen < 2500) return;
      seenDeepLinksRef.current.set(key, now);

      const profileIncomplete = state.user?.emailVerified && !state.profile?._offline && !hasRequiredProfileDetails(state.profile);
      if (!state.user || state.authLoading || state.profileSyncing || !state.navigationReady || !state.user.emailVerified || profileIncomplete) {
        await savePendingDeepLink(url);
        if (!state.user && !state.authLoading && state.navigationReady) router.replace('/(auth)/onboarding');
        return;
      }

      await clearPendingDeepLink();
      router.replace({ pathname: match.pathname, params: match.params || {} });
    };

    const subscription = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    Linking.getInitialURL().then((url) => {
      if (url) handleUrl(url);
    }).catch(() => {});

    return () => subscription?.remove?.();
  }, [router]);

  useEffect(() => {
    const resumePendingDeepLink = async () => {
      const profileIncomplete = user?.emailVerified && !profile?._offline && !hasRequiredProfileDetails(profile);
      if (!user || authLoading || profileSyncing || !navigationReady || !user.emailVerified || profileIncomplete) return;

      const pending = await readPendingDeepLink();
      if (!pending) return;
      const key = JSON.stringify(pending);
      if (pendingNavigationRef.current === key) return;
      pendingNavigationRef.current = key;
      await clearPendingDeepLink();
      router.replace({ pathname: pending.pathname, params: pending.params || {} });
      pendingNavigationRef.current = null;
    };

    resumePendingDeepLink().catch(() => {
      pendingNavigationRef.current = null;
    });
  }, [authLoading, navigationReady, profile, profileSyncing, router, user]);

  useEffect(() => {
    if (user || authLoading || !navigationReady) return;
    readPendingDeepLink().then((pending) => {
      if (pending) router.replace('/(auth)/onboarding');
    }).catch(() => {});
  }, [authLoading, navigationReady, router, user]);

  // Route-level handlers may decline a hardware-back press once their own
  // overlays are closed. Do not let that fall through to Android and close the
  // app: return through Expo Router's stack, then use the main feed as a safe
  // destination when a screen was opened without history (e.g. deep links).
  useEffect(() => {
    if (!navigationReady) return undefined;

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (router.canGoBack()) {
        router.back();
        return true;
      }

      if (pathname !== '/' && pathname !== '/(tabs)') {
        router.navigate('/(tabs)');
        return true;
      }
      return false;
    });

    return () => subscription.remove();
  }, [navigationReady, pathname, router]);

  useEffect(() => {
    if (isOnline === false && premiumUnlocked && router.pathname !== '/offline-center' && router.pathname !== '/premium') {
      router.navigate('/offline-center');
    }
  }, [isOnline, premiumUnlocked, router]);

  useEffect(() => {
    let subscription = null;
    try {
      if (typeof Accelerometer?.addListener === 'function') {
        subscription = Accelerometer.addListener(({ x, y, z }) => {
          const magnitude = Math.sqrt(x * x + y * y + z * z);
          const now = Date.now();
          const delta = Math.abs(magnitude - shakeMagnitudeRef.current);
          const shakeThreshold = 1.6;
          const cooldownMs = 5000;

          if (delta > shakeThreshold && now - lastShakeRef.current > cooldownMs) {
            lastShakeRef.current = now;
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
            setReportModalVisible(true);
          }

          shakeMagnitudeRef.current = magnitude;
        });
      }
    } catch (_err) {
      // Sensor native module unavailable on web or certain preview clients
    }

    return () => {
      try {
        subscription?.remove?.();
      } catch (_err) {}
    };
  }, []);

  const handleSubmitReport = async () => {
    const trimmed = reportProblem.trim();
    if (!trimmed) {
      setReportError('Please describe the problem before sending your report.');
      return;
    }

    if (!user) {
      setReportError('You must be signed in to submit a report.');
      return;
    }

    setReportSubmitting(true);
    setReportError('');

    try {
      await submitReport({
        reportType: 'bug',
        title: 'Device shake report',
        description: trimmed,
        attachments: [],
      });
      setReportProblem('');
      setReportModalVisible(false);
    } catch (error) {
      setReportError(error?.message || 'Could not submit the bug report right now.');
    } finally {
      setReportSubmitting(false);
    }
  };

  // Prevent flash - don't render until theme is loaded
  if (!themeLoaded) {
    return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;
  }

  return (
    <ThemeGate>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <BlurTargetView ref={promoBlurTarget} style={{ flex: 1, backgroundColor: colors.canvas }}>
        <View style={{ flex: 1 }}>
          {profileNeedsCompletion && !profileReminderDismissed ? (
            <ProfileCompletionMarquee colors={colors} onAction={openProfileCompletion} onDismiss={dismissProfileReminder} />
          ) : null}
          <View style={{ flex: 1 }}>
            <RoleGuard>
              <Stack
                initialRouteName="(tabs)"
                screenOptions={{
                  headerShown: false,
                  contentStyle: { backgroundColor: colors.canvas },
                }}
              >
                <Stack.Screen name="(auth)" />
                <Stack.Screen name="(tabs)" />
                <Stack.Screen name="premium/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="profile/danger" options={{ presentation: 'card' }} />
                <Stack.Screen name="search/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="saved/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="downloads/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="offline-center" options={{ presentation: 'card' }} />
                <Stack.Screen name="leaderboard/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="achievements/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="rewards/index" options={{ presentation: 'card' }} />
                <Stack.Screen name="payment-success/index" options={{ presentation: 'modal' }} />
                <Stack.Screen name="stickers/create" options={{ presentation: 'card' }} />
              </Stack>
            </RoleGuard>
          </View>
        </View>
      </BlurTargetView>
      <PromoSpotlight
        promo={promo}
        visible={promoVisible && Boolean(user?.emailVerified)}
        onDismiss={dismissPromo}
        onAction={markPromoClicked}
        blurTarget={promoBlurTarget}
      />
      <OfflineBanner />
      {updateApplied ? (
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: 16,
            right: 16,
            bottom: 20,
            paddingHorizontal: 16,
            paddingVertical: 12,
            borderRadius: 14,
            backgroundColor: colors.surfacePrimary,
            borderWidth: 1,
            borderColor: colors.borderDefault,
            shadowColor: '#000',
            shadowOpacity: 0.12,
            shadowRadius: 8,
            elevation: 3,
          }}
        >
          <Text style={{ color: colors.textPrimary, fontSize: 13, fontWeight: '700' }}>
            UniHelp has been updated. Enjoy the latest improvements!
          </Text>
        </View>
      ) : null}
      <Modal
        visible={reportModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => {
          setReportModalVisible(false);
          setReportError('');
        }}
      >
        <Pressable
          style={{ flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'flex-end' }}
          onPress={() => {
            setReportModalVisible(false);
            setReportError('');
          }}
        >
          <Pressable
            style={{
              backgroundColor: colors.surfacePrimary,
              borderTopLeftRadius: 24,
              borderTopRightRadius: 24,
              paddingHorizontal: 18,
              paddingTop: 16,
              paddingBottom: 28,
            }}
            onPress={(event) => event.stopPropagation()}
          >
            <Text style={{ fontSize: 20, fontWeight: '800', color: colors.textPrimary, marginBottom: 8 }}>
              Report a bug
            </Text>
            <Text style={{ fontSize: 13, color: colors.textSecondary, marginBottom: 16 }}>
              Describe what happened and send it to the UniHelp team.
            </Text>
            <TextInput
              value={reportProblem}
              onChangeText={setReportProblem}
              placeholder="What went wrong?"
              placeholderTextColor={colors.textTertiary}
              multiline
              numberOfLines={6}
              style={{
                minHeight: 128,
                backgroundColor: colors.surfaceSecondary,
                borderWidth: 1,
                borderColor: colors.borderDefault,
                borderRadius: 16,
                paddingHorizontal: 14,
                paddingVertical: 12,
                color: colors.textPrimary,
                textAlignVertical: 'top',
                marginBottom: 12,
              }}
            />
            {reportError ? (
              <Text style={{ color: colors.error, fontSize: 12.5, marginBottom: 12 }}>{reportError}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable
                onPress={() => {
                  setReportModalVisible(false);
                  setReportProblem('');
                  setReportError('');
                }}
                style={{
                  flex: 1,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors.borderDefault,
                  paddingVertical: 12,
                  alignItems: 'center',
                }}
              >
                <Text style={{ fontWeight: '700', color: colors.textSecondary }}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handleSubmitReport}
                disabled={reportSubmitting || !reportProblem.trim()}
                style={{
                  flex: 1,
                  borderRadius: 12,
                  backgroundColor: colors.brand,
                  paddingVertical: 12,
                  alignItems: 'center',
                  opacity: reportSubmitting || !reportProblem.trim() ? 0.6 : 1,
                }}
              >
                <Text style={{ fontWeight: '800', color: colors.onBrand }}>
                  {reportSubmitting ? 'Sending...' : 'Submit'}
                </Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </ThemeGate>
  );
}

export default function RootLayout() {
  const [manropeLoaded] = useFonts({
    Manrope_400Regular,
    Manrope_500Medium,
    Manrope_600SemiBold,
    Manrope_700Bold,
    Manrope_800ExtraBold,
  });

  const [soraLoaded] = useSoraFonts({
    Sora_400Regular,
    Sora_500Medium,
    Sora_600SemiBold,
    Sora_700Bold,
    Sora_800ExtraBold,
  });

  const fontsReady = manropeLoaded && soraLoaded;

  if (!fontsReady) {
    return <FullScreenLoader label="Loading fonts..." />;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <NetworkProvider>
          <ThemeProvider>
            <AuthProvider>
              <AIProvider>
                <PushNotificationBootstrap />
                <AppContent />
              </AIProvider>
            </AuthProvider>
          </ThemeProvider>
        </NetworkProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
