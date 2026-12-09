import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, KeyboardAvoidingView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNetInfo } from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FullScreenLoader } from './AILoaders';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, usePathname, useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { layout } from '../theme';
import { useTheme } from '../theme/ThemeContext';
import { useThemeStyles } from '../theme/createStyles';
import { headerMenuSections } from '../navigation/menuConfig';
import ThemeToggle from './ThemeToggle';
import ConfirmDialog from './ConfirmDialog';
import { useAuth } from '../../../context/AuthContext';
import { filterMenuSectionsByRole } from '../navigation/routePermissions';
import { countUserUploads, fetchNotifications } from '../../../services/firestoreSync';
import { getPremiumEntitlementStatus, isPremiumActive } from '../services/premium';
import { COLLECTIONS } from '../firestoreSchema';
import logo from '../../../assets/images/favicon.png';

const ROLE_LABELS = {
  university: 'University Student',
};
const ADMIN_EMAILS = ['iadejuwon77@gmail.com', 'onakomayaokiki@gmail.com'];

const HOME_NAV_ITEMS = [
  { key: 'feed', paths: ['/', '/index', '/(tabs)', '/feed', '/newsfeed'], label: 'Feeds', icon: 'home-outline', route: '/(tabs)' },
  { key: 'marketplace', paths: ['/studentmarketplace'], label: 'Marketplace', icon: 'storefront-outline', route: '/studentmarketplace' },
  { key: 'requests', paths: ['/friends'], label: 'Requests', icon: 'people-outline', route: '/friends?tab=requests' },
  { key: 'notifications', paths: ['/notifications'], label: 'Notifications', icon: 'notifications-outline', route: '/notifications' },
];

// Item counts large enough to need a search box in the drawer.
const MENU_SEARCH_THRESHOLD = 7;

function getInitials(name) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const initials = parts.slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('');
  return initials || '?';
}

function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 5) return 'Still up?';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  if (hour < 21) return 'Good evening';
  return 'Good night';
}

export default function ScreenShell({
  title = 'Unihelp',
  subtitle = '',
  showBack = false,
  scrollable = true,
  contentPadding = true,
  loading = false,
  children,
  actions = null,
  showMenu = true,
  menuSections = headerMenuSections,
  overlayContent = null,
  showFooter = false,
  footerProps = {},
  onProfilePress,
  onBack,
  menuFooterNote,
  showPremiumExpiryWarning = true,
  showHeader = true,
  onSearch,
  showNotifications,
  headerScrollY,
  keyboardAvoiding = true,
}) {
  const router = useRouter();
  const pathname = usePathname();
  const activeHomeNavItem = HOME_NAV_ITEMS.find((item) => item.paths.includes(pathname));
  const { profile, user, logout } = useAuth();
  const { colors } = useTheme();
  const { isConnected } = useNetInfo();
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [hasUnreadNotifications, setHasUnreadNotifications] = useState(false);
  const [uploadCounts, setUploadCounts] = useState({ hostels: 0, listings: 0, stories: 0 });
  const uid = profile?.uid || user?.uid;
  const isAdmin = profile?.admin === true || ADMIN_EMAILS.includes(String(user?.email || profile?.email || '').trim().toLowerCase());
  
  const clampedScrollY = useMemo(() => {
    return headerScrollY ? Animated.diffClamp(headerScrollY, 0, 60) : null;
  }, [headerScrollY]);

  const styles = useThemeStyles((c, s, r) => ({
    screen: { flex: 1, backgroundColor: c.background },
    header: {
      paddingHorizontal: layout.screenPadding, paddingVertical: s.lg,
      backgroundColor: c.headerBackground, borderBottomWidth: 1, borderBottomColor: c.borderDefault,
      shadowColor: c.shadow, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.06, shadowRadius: 8, elevation: 2,
      zIndex: 5,
    },
    homeNav: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 4,
      paddingRight: 8,
      backgroundColor: c.card,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.borderDefault,
      shadowColor: c.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.04,
      shadowRadius: 5,
      elevation: 2,
    },
    homeNavTab: { flex: 1, minWidth: 0, height: 58, alignItems: 'center', justifyContent: 'center', gap: 3, position: 'relative' },
    homeNavIcon: { color: c.textTertiary },
    homeNavIconActive: { color: c.brand },
    homeNavLabel: { color: c.textTertiary, fontSize: 10, fontWeight: '700' },
    homeNavLabelActive: { color: c.brandText, fontWeight: '900' },
    homeNavIndicator: { position: 'absolute', bottom: 0, left: '22%', right: '22%', height: 2, borderRadius: 1, backgroundColor: c.brand },
    homeNavMenu: { width: 42, height: 42, marginLeft: 2, borderRadius: 21, backgroundColor: c.canvasLight, alignItems: 'center', justifyContent: 'center' },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    headerLeft: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: s.md, marginRight: s.md },
    headerRight: { flexDirection: 'row', alignItems: 'center', gap: s.sm },
    notificationButtonWrap: { position: 'relative' },
    offlineBanner: {
      marginHorizontal: layout.screenPadding,
      marginTop: s.md,
      paddingHorizontal: s.lg,
      paddingVertical: s.md,
      borderRadius: r.xl,
      flexDirection: 'row',
      alignItems: 'center',
      gap: s.sm,
      backgroundColor: c.brandLight,
      borderWidth: 1,
      borderColor: c.brandBorder,
    },
    offlineBannerText: { flex: 1 },
    offlineBannerTitle: { fontSize: 13, fontWeight: '800', color: c.brandText },
    offlineBannerSubtitle: { marginTop: 2, fontSize: 12, color: c.textSecondary, lineHeight: 17 },
    premiumExpiryBanner: {
      marginHorizontal: layout.screenPadding,
      marginTop: s.md,
      paddingHorizontal: s.lg,
      paddingVertical: s.md,
      borderRadius: r.xl,
      flexDirection: 'row',
      alignItems: 'center',
      gap: s.sm,
      backgroundColor: c.goldLight || c.warningLight || c.brandLight,
      borderWidth: 1,
      borderColor: c.gold || c.warning || c.brandBorder,
    },
    premiumExpiryText: { flex: 1 },
    premiumExpiryTitle: { fontSize: 13, fontWeight: '900', color: c.textPrimary },
    premiumExpirySubtitle: { marginTop: 2, fontSize: 12, color: c.textSecondary, lineHeight: 17 },
    premiumExpiryAction: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      paddingHorizontal: s.sm,
      paddingVertical: 6,
      borderRadius: r.full,
      backgroundColor: c.card,
      borderWidth: 1,
      borderColor: c.borderDefault,
    },
    premiumExpiryActionText: { color: c.brand, fontSize: 11, fontWeight: '900' },
    notificationDot: {
      position: 'absolute', top: 4, right: 4, width: 10, height: 10, borderRadius: 5,
      backgroundColor: c.red, borderWidth: 2, borderColor: c.surface,
    },

    logo: { width: 40, height: 40, borderRadius: r.lg },
    headingWrap: { flex: 1 },
    title: { fontSize: 20, fontWeight: '800', color: c.headerText, letterSpacing: -0.2 },
    subtitle: { marginTop: s.xs, fontSize: 13, color: c.textSecondary },
    iconButton: {
      width: layout.iconButtonSize, height: layout.iconButtonSize, borderRadius: r.md,
      backgroundColor: c.canvasLight, alignItems: 'center', justifyContent: 'center',
    },
    iconButtonPressed: { backgroundColor: c.borderDefault },
    scrollContent: { paddingHorizontal: layout.screenPadding, paddingTop: s.lg, paddingBottom: s['3xl'] },
    staticContent: { flex: 1, paddingHorizontal: layout.screenPadding, paddingTop: s.lg, paddingBottom: s['3xl'] },
    noContentPadding: { paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0 },
    overlay: { ...StyleSheet.absoluteFillObject },

    // ---- Menu drawer -----------------------------------------------------
    modalRoot: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end' },
    modalScrim: { backgroundColor: c.overlay },
    menuCard: {
      width: '88%', maxWidth: 400, height: '100%', backgroundColor: c.modalBackground,
      borderTopLeftRadius: r['2xl'], borderBottomLeftRadius: r['2xl'],
      shadowColor: c.shadow, shadowOffset: { width: -8, height: 0 }, shadowOpacity: 0.2, shadowRadius: 26, elevation: 16,
    },
    menuCardTouchable: { flex: 1 },
    menuTopRow: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      paddingTop: s.xl, paddingHorizontal: layout.screenPadding, paddingBottom: s.sm,
    },
    menuBrand: { flexDirection: 'row', alignItems: 'center', gap: s.sm },
    menuBrandIcon: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: c.brand },
    menuEyebrow: { fontSize: 11, fontWeight: '800', letterSpacing: 1.2, color: c.textTertiary, textTransform: 'uppercase' },

    menuProfileCard: {
      marginHorizontal: layout.screenPadding,
      marginTop: s.xs,
      backgroundColor: c.brandLight,
      borderWidth: 1,
      borderColor: c.brandBorder,
      borderRadius: r.xl,
      padding: s.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: s.md,
    },
    menuProfileCardPressed: { backgroundColor: c.brandBorder },
    menuAppearanceCard: {
      marginHorizontal: layout.screenPadding,
      marginTop: s.sm,
      backgroundColor: c.surfaceSecondary,
      borderWidth: 1,
      borderColor: c.borderDefault,
      borderRadius: r.xl,
      paddingVertical: s.sm,
      paddingHorizontal: s.md,
    },
    menuAppearanceRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: s.sm,
    },
    menuAppearanceTextWrap: { flex: 1, gap: 2 },
    menuAppearanceTitle: { fontSize: 14, fontWeight: '800', color: c.textPrimary },
    menuAppearanceSubtitle: { fontSize: 11, color: c.textSecondary },
    menuAvatarRing: {
      width: 60, height: 60, borderRadius: 30, padding: 3,
      backgroundColor: c.modalBackground, borderWidth: 1, borderColor: c.brandBorder,
      alignItems: 'center', justifyContent: 'center',
    },
    menuAvatar: {
      width: 50, height: 50, borderRadius: 25, backgroundColor: c.brand,
      alignItems: 'center', justifyContent: 'center',
    },
    menuAvatarImage: { width: 50, height: 50, borderRadius: 25, backgroundColor: c.brand },
    menuAvatarText: { color: c.onBrand, fontSize: 18, fontWeight: '800' },
    menuProfileTextWrap: { flex: 1, gap: 3 },
    menuGreeting: { fontSize: 11, fontWeight: '700', color: c.brandText },
    menuProfileName: { fontSize: 16.5, fontWeight: '800', color: c.textPrimary },
    menuBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
    menuRolePill: {
      alignSelf: 'flex-start', paddingHorizontal: s.sm, paddingVertical: 2,
      borderRadius: 999, backgroundColor: c.modalBackground, borderWidth: 1, borderColor: c.brandBorder,
    },
    menuRolePillText: { fontSize: 10.5, fontWeight: '800', color: c.brandText, letterSpacing: 0.3 },
    menuPremiumPill: {
      flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-start',
      paddingHorizontal: s.sm, paddingVertical: 2, borderRadius: 999, backgroundColor: c.brandDark,
    },
    menuPremiumPillText: { fontSize: 10, fontWeight: '900', color: c.onBrand, letterSpacing: 0.3 },

    menuSearchWrap: {
      marginHorizontal: layout.screenPadding,
      marginTop: s.md,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: c.surfaceSecondary,
      borderWidth: 1,
      borderColor: c.borderDefault,
      borderRadius: r.lg,
      paddingHorizontal: s.sm,
      height: 40,
    },
    menuSearchInput: { flex: 1, fontSize: 13.5, color: c.textPrimary, paddingVertical: 0 },

    menuDivider: { height: 1, backgroundColor: c.borderDefault, marginTop: s.lg, marginHorizontal: layout.screenPadding },
    menuContent: { paddingTop: s.lg, paddingHorizontal: layout.screenPadding, paddingBottom: s.md },
    menuSection: { marginBottom: s['2xl'] },
    menuSectionFirst: { marginTop: 0 },
    menuSectionTitle: {
      fontSize: 11, fontWeight: '800', letterSpacing: 1, color: c.textTertiary,
      textTransform: 'uppercase', marginBottom: s.sm, marginLeft: s.xs,
    },
    menuSectionCard: {
      backgroundColor: c.surfaceSecondary, borderRadius: r.xl, borderWidth: 1, borderColor: c.borderDefault, overflow: 'hidden',
    },
    menuItem: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
      minHeight: 55, paddingVertical: s.sm, paddingHorizontal: s.lg, borderBottomWidth: 1, borderBottomColor: c.borderDefault,
    },
    menuItemLast: { borderBottomWidth: 0 },
    menuItemPressed: { backgroundColor: c.brandLight },
    menuItemLeft: { flexDirection: 'row', alignItems: 'center', gap: s.sm, flexShrink: 1 },
    menuItemIconWrap: { width: 32, height: 32, borderRadius: 11, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center' },
    menuItemText: { color: c.textPrimary, fontWeight: '700', fontSize: 14, flexShrink: 1 },
    menuItemRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    menuItemBadge: { minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: 10, backgroundColor: c.brand, alignItems: 'center', justifyContent: 'center' },
    menuItemBadgeText: { color: c.onBrand, fontSize: 10.5, fontWeight: '800' },
    menuEmpty: { alignItems: 'center', justifyContent: 'center', paddingVertical: s['4xl'], gap: s.sm },
    menuEmptyText: { color: c.textTertiary, fontSize: 13, textAlign: 'center', maxWidth: 220 },
    menuFooterNote: {
      paddingHorizontal: layout.screenPadding, paddingVertical: s.md,
      borderTopWidth: 1, borderTopColor: c.borderDefault,
    },
    menuFooterNoteText: { fontSize: 11, color: c.textTertiary, textAlign: 'center' },
    menuLogoutWrap: {
      paddingHorizontal: layout.screenPadding,
      paddingVertical: s.md,
      borderTopWidth: 1,
      borderTopColor: c.borderDefault,
    },
    menuLogoutButton: {
      minHeight: 46,
      borderRadius: r.lg,
      backgroundColor: c.dangerLight,
      borderWidth: 1,
      borderColor: c.dangerBorder,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: s.sm,
    },
    menuLogoutButtonPressed: { opacity: 0.75 },
    menuLogoutText: { color: c.danger, fontSize: 14, fontWeight: '900' },
  }));

  // Debounce notifications check - only load every 60 seconds on focus
  const unreadCheckTimeRef = React.useRef(0);
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const now = Date.now();
      const timeSinceLastCheck = now - unreadCheckTimeRef.current;
      
      // Only load if 60+ seconds have passed since last check
      if (timeSinceLastCheck < 60000) return () => { cancelled = true; };
      
      unreadCheckTimeRef.current = now;
      
      const loadUnread = async () => {
        try {
          const items = await fetchNotifications();
          if (!cancelled) setHasUnreadNotifications((items || []).some((item) => !item.read));
        } catch { if (!cancelled) setHasUnreadNotifications(false); }
      };
      loadUnread();
      return () => { cancelled = true; };
    }, [])
  );

  // Debounce upload counts - only load every 60 seconds on focus
  const uploadCountsTimeRef = React.useRef(0);
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const now = Date.now();
      const timeSinceLastCheck = now - uploadCountsTimeRef.current;
      
      // Only load if 60+ seconds have passed since last check
      if (timeSinceLastCheck < 60000) return () => { cancelled = true; };
      
      if (!uid) {
        setUploadCounts({ hostels: 0, listings: 0, stories: 0 });
        return () => { cancelled = true; };
      }

      uploadCountsTimeRef.current = now;

      const loadUploadCounts = async () => {
        try {
          const [hostels, listings, stories] = await Promise.all([
            countUserUploads(COLLECTIONS.hostels, uid, 'userId'),
            countUserUploads(COLLECTIONS.studentMarketplace, uid, 'userId'),
            countUserUploads(COLLECTIONS.stories, uid, 'authorId'),
          ]);
          if (!cancelled) setUploadCounts({ hostels, listings, stories });
        } catch {
          if (!cancelled) setUploadCounts({ hostels: 0, listings: 0, stories: 0 });
        }
      };

      loadUploadCounts();
      return () => { cancelled = true; };
    }, [uid])
  );

  const premiumUnlocked = isPremiumActive(profile);
  const premiumStatus = useMemo(() => getPremiumEntitlementStatus(profile), [profile]);
  const showExpiryWarning = showPremiumExpiryWarning && title !== 'Premium' && premiumStatus.warning;
  const premiumExpiryNotice = showExpiryWarning ? (
    <PremiumExpiryNotice
      status={premiumStatus}
      onPress={() => router.navigate('/premium')}
      colors={colors}
      styles={styles}
    />
  ) : null;

  const filteredMenuSections = useMemo(() => {
    const roleFilteredSections = profile?.role ? filterMenuSectionsByRole(menuSections, profile.role, isAdmin) : menuSections;
    return roleFilteredSections
      .map((section) => ({
        ...section,
        items: section.items
          .filter((item) => !item.requiresAdmin || isAdmin)
          .filter((item) => !item.requiresUpload || uploadCounts[item.requiresUpload] > 0)
          .filter((item) => !item.requiresPremium || premiumUnlocked)
          .map((item) => (item.requiresUpload ? { ...item, count: uploadCounts[item.requiresUpload] } : item)),
      }))
      .filter((section) => section.items.length > 0);
  }, [isAdmin, menuSections, premiumUnlocked, profile?.role, uploadCounts]);

  const showUniversityIcons = !profile?.role || profile?.role === 'university';
  const shouldShowNotifications = typeof showNotifications === 'boolean' ? showNotifications : showUniversityIcons;
  const body = loading ? <FullScreenLoader label="Loading..." /> : children;
  const footer = showFooter ? <View style={{ height: 12 }} /> : null;

  const confirmLogout = useCallback(() => {
    setMenuOpen(false);
    setLogoutConfirmOpen(true);
  }, []);

  const content = scrollable ? (
    <ScrollView contentContainerStyle={[styles.scrollContent, !contentPadding && styles.noContentPadding]} showsVerticalScrollIndicator={false}>
      <OfflineNotice visible={isConnected === false} colors={colors} styles={styles} />
      {premiumExpiryNotice}
      {body}
      {footer}
    </ScrollView>
  ) : (
    <View style={[styles.staticContent, !contentPadding && styles.noContentPadding]}>
      <OfflineNotice visible={isConnected === false} colors={colors} styles={styles} />
      {premiumExpiryNotice}
      {body}
      {footer}
    </View>
  );

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" enabled={keyboardAvoiding}>
        {showHeader && !activeHomeNavItem && (
          <Animated.View
            style={headerScrollY ? {
              transform: [{
                translateY: clampedScrollY.interpolate({
                  inputRange: [0, 60],
                  outputRange: [0, -60],
                  extrapolate: 'clamp'
                })
              }],
              marginTop: clampedScrollY.interpolate({
                inputRange: [0, 60],
                outputRange: [0, -60],
                extrapolate: 'clamp'
              }),
              zIndex: 10,
            } : { zIndex: 10 }}
          >
            <HeaderBar
              title={title}
              subtitle={subtitle}
              showBack={showBack}
              onBack={onBack || (() => router.back())}
              showSearch={showUniversityIcons || Boolean(onSearch)}
              onSearch={onSearch ? onSearch : () => router.navigate('/search')}
              showNotifications={shouldShowNotifications}
              hasUnreadNotifications={hasUnreadNotifications}
              onNotifications={() => router.navigate('/notifications')}
              showMenu={showMenu}
              onMenu={() => setMenuOpen(true)}
              actions={actions}
              colors={colors}
              styles={styles}
            />
          </Animated.View>
        )}
        {showHeader && activeHomeNavItem ? (
          <View style={styles.homeNav}>
            {HOME_NAV_ITEMS.map((item) => {
              const active = item.key === activeHomeNavItem.key;
              return (
                <Pressable
                  key={item.key}
                  style={({ pressed }) => [styles.homeNavTab, pressed && { opacity: 0.72 }]}
                  onPress={() => router.navigate(item.route)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={item.label}
                >
                  <Ionicons name={item.icon} size={19} style={active ? styles.homeNavIconActive : styles.homeNavIcon} />
                  <Text numberOfLines={1} style={[styles.homeNavLabel, active && styles.homeNavLabelActive]}>{item.label}</Text>
                  {active ? <View style={styles.homeNavIndicator} /> : null}
                </Pressable>
              );
            })}
            {showMenu ? (
              <Pressable
                style={({ pressed }) => [styles.homeNavMenu, pressed && styles.iconButtonPressed]}
                onPress={() => setMenuOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="Open menu"
              >
                <Ionicons name="menu" size={22} color={colors.headerText} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {content}
        {overlayContent ? (
          <View pointerEvents="box-none" style={styles.overlay}>{overlayContent}</View>
        ) : null}
      </KeyboardAvoidingView>
      <MenuDrawer
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        onNavigate={(route) => {
          setMenuOpen(false);
          // Profile is inside the tabs route group. Use the group-qualified
          // path so it cannot be confused with the standalone profile/danger
          // stack route on platforms with strict route resolution.
          if (route === '/profile') router.push({ pathname: '/(tabs)/profile' });
          else router.navigate(route);
        }}
        sections={filteredMenuSections}
        profile={profile}
        onProfilePress={() => {
          setMenuOpen(false);
          if (onProfilePress) onProfilePress();
          else router.push({ pathname: '/(tabs)/profile' });
        }}
        onLogout={confirmLogout}
        footerNote={menuFooterNote}
        premiumUnlocked={premiumUnlocked}
        colors={colors}
        styles={styles}
      />
      <ConfirmDialog
        visible={logoutConfirmOpen}
        title="Sign out?"
        message="You will need to sign back in to access your account."
        confirmLabel="Sign out"
        variant="destructive"
        icon="log-out-outline"
        onCancel={() => setLogoutConfirmOpen(false)}
        onConfirm={() => {
          setLogoutConfirmOpen(false);
          logout();
        }}
      />
    </SafeAreaView>
  );
}

function OfflineNotice({ visible, colors, styles }) {
  if (!visible) return null;
  return (
    <View style={styles.offlineBanner}>
      <Ionicons name="cloud-offline-outline" size={18} color={colors.brand} />
      <View style={styles.offlineBannerText}>
        <Text style={styles.offlineBannerTitle}>You’re offline</Text>
        <Text style={styles.offlineBannerSubtitle}>You’re offline — downloaded learning materials are still available.</Text>
      </View>
    </View>
  );
}

function PremiumExpiryNotice({ status, onPress, colors, styles }) {
  const [isVisible, setIsVisible] = useState(false);
  const DISMISS_KEY = 'premium_expiry_dismissed_at';

  useEffect(() => {
    AsyncStorage.getItem(DISMISS_KEY).then((dismissedAt) => {
      if (dismissedAt) {
        const dismissedTime = parseInt(dismissedAt, 10);
        const hoursSinceDismissed = (Date.now() - dismissedTime) / (1000 * 60 * 60);
        if (hoursSinceDismissed < 24) {
          setIsVisible(false);
          return;
        }
      }
      setIsVisible(true);
    });
  }, []);

  if (!isVisible) return null;

  const handleDismiss = async (e) => {
    e.stopPropagation();
    setIsVisible(false);
    await AsyncStorage.setItem(DISMISS_KEY, Date.now().toString());
  };

  const dayCopy = status.daysLeft === 0
    ? 'today'
    : `in ${status.daysLeft} ${status.daysLeft === 1 ? 'day' : 'days'}`;
  const accessCopy = status.isAdminGift ? 'Gifted Premium' : 'Premium';

  return (
    <Pressable
      style={({ pressed }) => [styles.premiumExpiryBanner, pressed && { opacity: 0.9 }, { flexDirection: 'row', alignItems: 'center' }]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${accessCopy} expires ${dayCopy}. View Premium plan.`}
    >
      <Ionicons name="time-outline" size={18} color={colors.gold || colors.brand} />
      <View style={[styles.premiumExpiryText, { flex: 1 }]}>
        <Text style={styles.premiumExpiryTitle}>{accessCopy} expires {dayCopy}</Text>
        <Text style={styles.premiumExpirySubtitle}>
          Access remains active until {status.expiryLabel}. Tap to review your plan.
        </Text>
      </View>
      <Pressable onPress={handleDismiss} hitSlop={15} style={{ padding: 4, marginLeft: 8 }}>
        <Ionicons name="close" size={18} color={colors.textTertiary || colors.brand} />
      </Pressable>
    </Pressable>
  );
}

export function HeaderBar({
  title, subtitle, showBack, onBack,
  showSearch, onSearch, showNotifications, hasUnreadNotifications, onNotifications,
  showMenu, onMenu, actions, colors, styles,
}) {
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          {showBack ? (
            <IconButton icon="arrow-back" onPress={onBack} accessibilityLabel="Go back" colors={colors} styles={styles} />
          ) : (
            <View style={styles.logoFrame}>
              <Image source={logo} style={styles.logo} contentFit="contain" />
            </View>
          )}
          <View style={styles.headingWrap}>
            <Text style={styles.title} numberOfLines={1}>{title}</Text>
            {subtitle ? <Text style={styles.subtitle} numberOfLines={1}>{subtitle}</Text> : null}
          </View>
        </View>
        <View style={styles.headerRight}>
          {actions}
          {showSearch ? (
            <IconButton icon="search-outline" onPress={onSearch} accessibilityLabel="Search" colors={colors} styles={styles} />
          ) : null}
          {showNotifications ? (
            <View style={styles.notificationButtonWrap}>
              <IconButton icon="notifications-outline" onPress={onNotifications} accessibilityLabel="Open notifications" colors={colors} styles={styles} />
              {hasUnreadNotifications ? <View style={styles.notificationDot} /> : null}
            </View>
          ) : null}
          {showMenu ? (
            <IconButton icon="menu" onPress={onMenu} accessibilityLabel="Open menu" colors={colors} styles={styles} />
          ) : null}
        </View>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// MenuDrawer
// A single organized surface: eyebrow + close, a profile card (avatar ring,
// time-aware greeting, name, role + premium badges), an optional search box
// that only appears once there are enough items to be worth filtering, then
// grouped sections with count badges, and an optional footer note.
// ---------------------------------------------------------------------------
function MenuDrawer({ visible, onClose, onNavigate, sections, profile, onProfilePress, onLogout, footerNote, premiumUnlocked, colors, styles }) {
  const { width: screenWidth } = useWindowDimensions();
  const { isDark } = useTheme();
  const drawerX = useRef(new Animated.Value(screenWidth)).current;
  const scrimOpacity = useRef(new Animated.Value(0)).current;
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (visible) {
      setSearchQuery('');
      drawerX.setValue(screenWidth);
      scrimOpacity.setValue(0);
      Animated.parallel([
        Animated.timing(drawerX, { toValue: 0, duration: 260, useNativeDriver: true }),
        Animated.timing(scrimOpacity, { toValue: 1, duration: 220, useNativeDriver: true }),
      ]).start();
    }
  }, [visible, drawerX, scrimOpacity, screenWidth]);

  const handleClose = useCallback(() => {
    Animated.parallel([
      Animated.timing(drawerX, { toValue: screenWidth, duration: 200, useNativeDriver: true }),
      Animated.timing(scrimOpacity, { toValue: 0, duration: 180, useNativeDriver: true }),
    ]).start(() => onClose());
  }, [drawerX, scrimOpacity, screenWidth, onClose]);

  const totalItemCount = useMemo(
    () => sections.reduce((sum, section) => sum + section.items.length, 0),
    [sections]
  );

  const visibleSections = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return sections;
    return sections
      .map((section) => ({ ...section, items: section.items.filter((item) => item.label.toLowerCase().includes(query)) }))
      .filter((section) => section.items.length > 0);
  }, [sections, searchQuery]);

  const profileName = profile?.username || 'Student';
  const profileImage = profile?.photoThumb || profile?.photoURL || profile?.photo || profile?.avatar || '';
  const roleLabel = profile?.role ? (ROLE_LABELS[profile.role] || profile.role) : null;
  const showSearch = totalItemCount >= MENU_SEARCH_THRESHOLD;

  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={handleClose}>
      <View style={styles.modalRoot}>
        <Pressable
          style={StyleSheet.absoluteFillObject}
          onPress={handleClose}
          accessibilityRole="button"
          accessibilityLabel="Close menu"
        >
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFillObject, styles.modalScrim, { opacity: scrimOpacity }]} />
        </Pressable>

        <Animated.View style={[styles.menuCard, { transform: [{ translateX: drawerX }] }]} accessibilityViewIsModal>
          <Pressable style={styles.menuCardTouchable} onPress={(event) => event.stopPropagation()}>
            <View style={styles.menuTopRow}>
              <View style={styles.menuBrand}>
                <View style={styles.menuBrandIcon}><Ionicons name="grid" size={16} color={colors.onBrand} /></View>
                <Text style={styles.menuEyebrow}>UniHelp menu</Text>
              </View>
              <IconButton icon="close" onPress={handleClose} accessibilityLabel="Close menu" colors={colors} styles={styles} />
            </View>

            <Pressable
              style={({ pressed }) => [
                styles.menuProfileCard,
                onProfilePress && pressed && styles.menuProfileCardPressed,
              ]}
              onPress={onProfilePress || undefined}
              disabled={!onProfilePress}
              accessibilityRole={onProfilePress ? 'button' : undefined}
              accessibilityLabel={onProfilePress ? `View profile, ${profileName}` : undefined}
            >
              <View style={styles.menuAvatarRing}>
                {profileImage ? (
                  <Image source={{ uri: profileImage }} style={styles.menuAvatarImage} contentFit="cover" />
                ) : (
                  <View style={styles.menuAvatar}>
                    <Text style={styles.menuAvatarText}>{getInitials(profileName)}</Text>
                  </View>
                )}
              </View>
              <View style={styles.menuProfileTextWrap}>
                <Text style={styles.menuGreeting}>{getGreeting()}</Text>
                <Text style={styles.menuProfileName} numberOfLines={1}>{profileName}</Text>
                <View style={styles.menuBadgeRow}>
                  {roleLabel ? (
                    <View style={styles.menuRolePill}>
                      <Text style={styles.menuRolePillText}>{roleLabel}</Text>
                    </View>
                  ) : null}
                  {premiumUnlocked ? (
                    <View style={styles.menuPremiumPill}>
                      <Ionicons name="star" size={9} color={colors.onBrand} />
                      <Text style={styles.menuPremiumPillText}>PRO</Text>
                    </View>
                  ) : null}
                </View>
              </View>
              {onProfilePress ? <Ionicons name="chevron-forward" size={17} color={colors.greyLight} /> : null}
            </Pressable>

            <View style={styles.menuAppearanceCard}>
              <View style={styles.menuAppearanceRow}>
                <View style={styles.menuAppearanceTextWrap}>
                  <Text style={styles.menuAppearanceTitle}>Appearance</Text>
                  <Text style={styles.menuAppearanceSubtitle}>{isDark ? 'Dark mode' : 'Light mode'}</Text>
                </View>
                <ThemeToggle />
              </View>
            </View>

            {showSearch ? (
              <View style={styles.menuSearchWrap}>
                <Ionicons name="search-outline" size={15} color={colors.greyLight} />
                <TextInput
                  style={styles.menuSearchInput}
                  placeholder="Find in menu"
                  placeholderTextColor={colors.greyLight}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  accessibilityLabel="Search menu items"
                  returnKeyType="search"
                />
                {searchQuery ? (
                  <Pressable onPress={() => setSearchQuery('')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
                    <Ionicons name="close-circle" size={16} color={colors.greyLight} />
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={styles.menuDivider} />
            )}

            {visibleSections.length ? (
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.menuContent} keyboardShouldPersistTaps="handled">
                {visibleSections.map((section, sectionIndex) => (
                  <View key={section.title} style={[styles.menuSection, sectionIndex === 0 && styles.menuSectionFirst]}>
                    <Text style={styles.menuSectionTitle}>{section.title}</Text>
                    <View style={styles.menuSectionCard}>
                      {section.items.map((item, itemIndex) => (
                        <Pressable
                          key={item.route}
                          onPress={() => onNavigate(item.route)}
                          style={({ pressed }) => [styles.menuItem, itemIndex === section.items.length - 1 && styles.menuItemLast, pressed && styles.menuItemPressed]}
                          accessibilityRole="button"
                          accessibilityLabel={item.label}
                        >
                          <View style={styles.menuItemLeft}>
                            {item.icon ? (
                              <View style={styles.menuItemIconWrap}>
                                <Ionicons name={item.icon} size={15} color={colors.brand} />
                              </View>
                            ) : null}
                            <Text style={styles.menuItemText} numberOfLines={1}>{item.label}</Text>
                          </View>
                          <View style={styles.menuItemRight}>
                            {typeof item.count === 'number' ? (
                              <View style={styles.menuItemBadge}>
                                <Text style={styles.menuItemBadgeText}>{item.count}</Text>
                              </View>
                            ) : null}
                            <Ionicons name="chevron-forward" size={16} color={colors.greyLight} />
                          </View>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ))}
              </ScrollView>
            ) : (
              <View style={styles.menuEmpty}>
                <Ionicons name={searchQuery ? 'search-outline' : 'grid-outline'} size={22} color={colors.greyLight} />
                <Text style={styles.menuEmptyText}>
                  {searchQuery ? `No menu items match "${searchQuery}".` : 'No menu items available for your role yet.'}
                </Text>
              </View>
            )}

            <View style={styles.menuLogoutWrap}>
              <Pressable
                onPress={onLogout}
                style={({ pressed }) => [styles.menuLogoutButton, pressed && styles.menuLogoutButtonPressed]}
                accessibilityRole="button"
                accessibilityLabel="Sign out"
              >
                <Ionicons name="log-out-outline" size={16} color={colors.danger} />
                <Text style={styles.menuLogoutText}>Sign out</Text>
              </Pressable>
            </View>

            {footerNote ? (
              <View style={styles.menuFooterNote}>
                <Text style={styles.menuFooterNoteText}>{footerNote}</Text>
              </View>
            ) : null}
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

function IconButton({ icon, onPress, accessibilityLabel, colors, styles }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [styles.iconButton, pressed && styles.iconButtonPressed]}
      hitSlop={6}
    >
      <Ionicons name={icon} size={18} color={colors.icon} />
    </Pressable>
  );
}
