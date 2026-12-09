import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  ScrollView,
  FlatList,
  Animated,
  BackHandler,
  Modal,
  Platform,
  StyleSheet,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ScreenShell from '../../src/shared/components/ScreenShell';
import { PageLoader } from '../../src/shared/components/AILoaders';
import { useTheme } from '../../src/shared/theme/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { listResourceBookmarks, toggleResourceBookmark } from '../../src/shared/services/resourceBookmarks';
import { getApiUrl, postJson } from '../../src/shared/services/backend';
import { getDownloadRecord, getDownloadRecords, saveCbtPaperForOffline } from '../../src/shared/offline/offlineLearningService';
import { isPremiumActive } from '../../src/shared/services/premium';
import { sendGroupMessage, sendDirectMessage } from '../../src/shared/services/community';
import { createOrOpenFriendConversation, listenFriends } from '../../src/shared/services/friendships';
import { fetchUserGroups } from '../../services/firestoreSync';
import CBTResultShareCard, { encodeCbtResultPost } from '../../src/shared/components/CBTResultShareCard';

/* -------------------------------------------------------------------------- */
/*                                  Constants                                 */
/* -------------------------------------------------------------------------- */

const SUPER_DIGITS = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const SUB_DIGITS = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' };
const formatNativeMath = (value) => String(value || '')
  .replace(/\b(\d+)\/(\d+)\b/g, (_, numerator, denominator) => (
    `${[...numerator].map((digit) => SUPER_DIGITS[digit]).join('')}⁄${[...denominator].map((digit) => SUB_DIGITS[digit]).join('')}`
  ));

function FormulaBlock({ expression, styles }) {
  if (!expression) return null;
  return (
    <View pointerEvents="none" style={styles.formulaBlock}>
      <Text style={styles.formulaText} selectable>{formatNativeMath(expression)}</Text>
    </View>
  );
}

const FETCH_TIMEOUT_MS = 15000;
const PASS_MARK = 50;
const MAX_MINUTES = 300;
const MAX_HISTORY = 50;
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const FONT_LEVELS = [-2, 0, 2, 4];
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

const USER_KEY = 'cbt_username';
const HISTORY_KEY = 'cbt_history_v2';
const SESSION_KEY = 'cbt_session_v1';
const COURSES_KEY = 'cbt_courses_cache_v1';

const STATUS = {
  NOT_VISITED: 'not-visited',
  NOT_ANSWERED: 'not-answered',
  ANSWERED: 'answered',
  MARKED: 'marked',
  ANSWERED_MARKED: 'answered-marked',
};

/* -------------------------------------------------------------------------- */
/*                                   Helpers                                  */
/* -------------------------------------------------------------------------- */

function formatClock(totalSeconds) {
  const t = Math.max(0, Math.floor(totalSeconds || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

const digitsOnly = (text) => String(text || '').replace(/[^0-9]/g, '').slice(0, 4);

async function cbtRequest(path, { method = 'GET', body, timeout = FETCH_TIMEOUT_MS, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const onAbort = () => controller.abort();
  signal?.addEventListener?.('abort', onAbort);
  try {
    const res = await fetch(`${getApiUrl()}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onAbort);
  }
}

const suggestMinutes = (qty) => Math.max(5, Math.round((qty * 0.75) / 5) * 5);

const pctOf = (score, total) => (total ? Math.round((score / total) * 100) : 0);

// Tiny safe expression parser for the calculator (replaces `Function(...)` eval).
function evaluateExpression(input) {
  const src = input.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\s+/g, '');
  let pos = 0;
  const fail = () => {
    throw new Error('bad expression');
  };
  const parseNumber = () => {
    const m = /^(\d+\.?\d*|\.\d+)/.exec(src.slice(pos));
    if (!m) fail();
    pos += m[0].length;
    return parseFloat(m[0]);
  };
  const parseFactor = () => {
    if (src[pos] === '-') {
      pos += 1;
      return -parseFactor();
    }
    if (src[pos] === '+') {
      pos += 1;
      return parseFactor();
    }
    let v;
    if (src[pos] === '(') {
      pos += 1;
      v = parseExpr();
      if (src[pos] !== ')') fail();
      pos += 1;
    } else {
      v = parseNumber();
    }
    while (src[pos] === '%') {
      pos += 1;
      v /= 100;
    }
    return v;
  };
  const parseTerm = () => {
    let v = parseFactor();
    while (src[pos] === '*' || src[pos] === '/') {
      const op = src[pos];
      pos += 1;
      const r = parseFactor();
      if (op === '/' && r === 0) fail();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  function parseExpr() {
    let v = parseTerm();
    while (src[pos] === '+' || src[pos] === '-') {
      const op = src[pos];
      pos += 1;
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }
  const result = parseExpr();
  if (pos !== src.length || !Number.isFinite(result)) fail();
  return result;
}

const formatNumber = (n) => String(Number(n.toPrecision(12)));

const CALC_ROWS = [
  ['C', '⌫', '(', ')'],
  ['7', '8', '9', '÷'],
  ['4', '5', '6', '×'],
  ['1', '2', '3', '-'],
  ['0', '.', '%', '+'],
];
const CALC_OPS = /^[+\-×÷]$/;

/* -------------------------------------------------------------------------- */
/*                                    Theme                                   */
/* -------------------------------------------------------------------------- */
// Resolved from the app's own ThemeContext (`isDark`), not the device colour scheme.
// Tokens marked "fallback" fall back to hand-picked hex values if your theme lacks them.
function useCbtTheme(colors, isDark) {
  return useMemo(() => {
    const c = colors || {};
    return {
      textPrimary: c.textPrimary ?? (isDark ? '#F8FAFC' : '#0F172A'),
      textSecondary: c.textSecondary ?? (isDark ? '#CBD5E1' : '#475569'),
      textMuted: c.inkMuted ?? '#94A3B8',
      border: c.borderDefault ?? (isDark ? '#1E293B' : '#E2E8F0'),
      greenTint: c.greenLight ?? (isDark ? 'rgba(16,185,129,0.16)' : 'rgba(16,185,129,0.10)'),
      dangerTint: c.dangerLight ?? (isDark ? 'rgba(244,63,94,0.16)' : 'rgba(244,63,94,0.10)'),

      bg: c.background ?? (isDark ? '#020617' : '#F8FAFC'),
      card: c.surfacePrimary ?? c.surfaceSecondary ?? (isDark ? '#0F172A' : '#FFFFFF'),
      input: c.surfaceInput ?? (isDark ? '#1E293B' : '#F8FAFC'),
      chip: c.surfaceChip ?? (isDark ? '#1E293B' : '#F1F5F9'),
      overlay: 'rgba(2,6,23,0.62)',

      indigo: '#4F46E5',
      indigoTint: isDark ? 'rgba(99,102,241,0.18)' : 'rgba(99,102,241,0.10)',
      green: '#10B981',
      rose: '#F43F5E',
      amber: '#F59E0B',
      amberTint: isDark ? 'rgba(245,158,11,0.16)' : 'rgba(245,158,11,0.12)',
      slate: '#64748B',
      white: '#FFFFFF',

      // exam "terminal" chrome stays dark in both themes (it is the CBT look)
      terminal: '#0B1220',
      terminalSoft: '#1A2438',
      terminalMuted: '#94A3B8',
    };
  }, [colors, isDark]);
}

const STATUS_META = (T) => ({
  [STATUS.NOT_VISITED]: { label: 'Unvisited', bg: T.slate },
  [STATUS.NOT_ANSWERED]: { label: 'Unanswered', bg: T.rose },
  [STATUS.ANSWERED]: { label: 'Answered', bg: T.green },
  [STATUS.MARKED]: { label: 'Flagged', bg: T.amber },
  [STATUS.ANSWERED_MARKED]: { label: 'Answered + flagged', bg: T.indigo },
});

/* -------------------------------------------------------------------------- */
/*                                   Styles                                   */
/* -------------------------------------------------------------------------- */

const makeStyles = (T) =>
  StyleSheet.create({
    flex: { flex: 1 },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
    centerTitle: { fontSize: 20, fontWeight: '800', color: T.textPrimary, marginTop: 16, textAlign: 'center' },
    centerText: { textAlign: 'center', color: T.textMuted, marginTop: 8, lineHeight: 20 },
    screenPad: { paddingHorizontal: 16, paddingTop: 12 },

    primaryBtn: { backgroundColor: T.indigo, paddingVertical: 15, borderRadius: 16, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8, shadowColor: T.indigo, shadowOpacity: 0.28, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 3 },
    primaryBtnText: { color: T.white, fontWeight: '800', fontSize: 15 },
    secondaryBtn: { backgroundColor: T.chip, paddingVertical: 14, borderRadius: 16, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 },
    secondaryBtnText: { color: T.textSecondary, fontWeight: '700', fontSize: 14 },
    btnDisabled: { backgroundColor: T.chip, shadowOpacity: 0, elevation: 0 },
    btnDisabledText: { color: T.textMuted },

    card: { backgroundColor: T.card, borderRadius: 22, borderWidth: 1, borderColor: T.border, padding: 20 },

    /* Browse */
    hero: { backgroundColor: T.indigo, borderRadius: 26, padding: 20, marginBottom: 16, shadowColor: T.indigo, shadowOpacity: 0.25, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 5 },
    heroTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
    heroEyebrow: { color: 'rgba(255,255,255,0.75)', fontSize: 12.5, fontWeight: '700' },
    heroTitle: { color: T.white, fontSize: 24, fontWeight: '900', marginTop: 4 },
    heroSub: { color: 'rgba(255,255,255,0.88)', fontSize: 13, marginTop: 6, lineHeight: 19, maxWidth: 240 },
    heroIconBtn: { backgroundColor: 'rgba(255,255,255,0.2)', padding: 10, borderRadius: 16 },
    heroStats: { flexDirection: 'row', gap: 10, marginTop: 18 },
    heroStat: { flex: 1, backgroundColor: 'rgba(255,255,255,0.16)', borderRadius: 14, paddingVertical: 10, alignItems: 'center' },
    heroStatValue: { color: T.white, fontSize: 18, fontWeight: '900' },
    heroStatLabel: { color: 'rgba(255,255,255,0.8)', fontSize: 11, fontWeight: '600', marginTop: 1 },

    resumeCard: { backgroundColor: T.indigoTint, borderColor: T.indigo, borderWidth: 1, borderRadius: 20, padding: 16, marginBottom: 16 },
    resumeTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    resumeIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: T.indigo, alignItems: 'center', justifyContent: 'center' },
    resumeTitle: { color: T.textPrimary, fontWeight: '800', fontSize: 14.5 },
    resumeMeta: { color: T.textSecondary, fontSize: 12, marginTop: 2 },
    resumeActions: { flexDirection: 'row', gap: 10, marginTop: 14 },
    resumeBtn: { flex: 1, paddingVertical: 11, borderRadius: 12, alignItems: 'center' },

    banner: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: T.amberTint, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 14 },
    bannerText: { flex: 1, color: T.textSecondary, fontSize: 12.5, lineHeight: 17 },

    searchBox: { flexDirection: 'row', alignItems: 'center', backgroundColor: T.card, borderRadius: 16, paddingHorizontal: 14, borderWidth: 1, borderColor: T.border, marginBottom: 18 },
    searchInput: { flex: 1, marginLeft: 10, fontSize: 15.5, color: T.textPrimary, paddingVertical: 13 },
    filterGroup: { marginBottom: 10 },
    filterModalBackdrop: { flex: 1, backgroundColor: T.overlay, justifyContent: 'flex-end' },
    filterModal: { backgroundColor: T.card, borderTopLeftRadius: 30, borderTopRightRadius: 30, padding: 20, paddingBottom: 30, maxHeight: '82%' },
    filterModalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 },
    filterModalEyebrow: { color: T.indigo, fontSize: 11, fontWeight: '900', textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 4 },
    filterModalTitle: { fontSize: 20, fontWeight: '900', color: T.textPrimary },
    filterModalSub: { fontSize: 12.5, color: T.textMuted, marginTop: 3 },
    filterClear: { color: T.indigo, fontWeight: '800', fontSize: 13 },
    filterLabel: { color: T.textSecondary, fontSize: 11, fontWeight: '800', marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 },
    filterDropdown: { borderWidth: 1, borderColor: T.border, backgroundColor: T.input, borderRadius: 15, minHeight: 52, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    filterDropdownActive: { borderColor: T.indigo, backgroundColor: T.indigoTint },
    filterDropdownText: { flex: 1, color: T.textPrimary, fontSize: 14, fontWeight: '700' },
    filterDropdownPlaceholder: { color: T.textMuted, fontWeight: '600' },
    filterDropdownMenu: { marginTop: 7, padding: 6, borderWidth: 1, borderColor: T.border, backgroundColor: T.card, borderRadius: 15, maxHeight: 190 },
    filterDropdownOption: { minHeight: 42, borderRadius: 10, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    filterDropdownOptionActive: { backgroundColor: T.indigoTint },
    filterDropdownOptionText: { color: T.textSecondary, fontSize: 13.5, fontWeight: '600' },
    filterDropdownOptionTextActive: { color: T.indigo, fontWeight: '800' },
    filterCountPill: { backgroundColor: T.indigo, minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginRight: 8 },
    filterCountText: { color: T.white, fontSize: 11, fontWeight: '900' },
    browseFilterRow: { gap: 8, paddingRight: 8 },
    browseFilterChip: { backgroundColor: T.chip, borderColor: T.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, maxWidth: 220 },
    browseFilterChipActive: { backgroundColor: T.indigo, borderColor: T.indigo },
    browseFilterChipText: { color: T.textSecondary, fontSize: 12, fontWeight: '700' },
    browseFilterChipTextActive: { color: T.white },
    sectionLabel: { fontSize: 13, fontWeight: '800', color: T.textSecondary, marginBottom: 12 },

    courseCard: { backgroundColor: T.card, padding: 17, borderRadius: 22, marginBottom: 12, borderWidth: 1, borderColor: T.border, borderLeftWidth: 4, borderLeftColor: T.indigo, shadowColor: '#0F172A', shadowOpacity: 0.07, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
    courseTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 13 },
    courseIcon: { backgroundColor: T.indigoTint, width: 46, height: 46, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
    courseTitle: { fontWeight: '900', color: T.textPrimary, fontSize: 16, lineHeight: 21, marginBottom: 4 },
    courseCode: { color: T.indigo, fontSize: 12, fontWeight: '900', letterSpacing: 0.6 },
    courseMeta: { fontSize: 12, color: T.textMuted, fontWeight: '600' },
    courseDetails: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 14 },
    courseDetail: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: T.chip, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 6, maxWidth: '100%' },
    courseDetailText: { color: T.textSecondary, fontSize: 11.5, fontWeight: '700', flexShrink: 1 },
    bestPill: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, marginTop: 10 },
    bestText: { fontSize: 11, fontWeight: '800' },
    emptyWrap: { alignItems: 'center', paddingVertical: 48 },
    emptyText: { color: T.textMuted, fontWeight: '600', marginTop: 12, textAlign: 'center' },

    /* History */
    historyItem: { backgroundColor: T.card, padding: 16, borderRadius: 18, marginBottom: 12, borderWidth: 1, borderColor: T.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    historyTitle: { fontWeight: '800', fontSize: 15, color: T.textPrimary },
    historyMeta: { fontSize: 11.5, color: T.textMuted, marginTop: 4 },
    historyScore: { alignItems: 'center', backgroundColor: T.chip, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14, minWidth: 74 },
    historyScoreValue: { fontWeight: '900', fontSize: 17 },
    historyScorePct: { fontSize: 11, color: T.textMuted, fontWeight: '700', marginTop: 1 },
    clearHistoryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 14 },
    clearHistoryText: { color: T.rose, fontWeight: '700', fontSize: 13 },

    /* Setup */
    setupHeader: { borderBottomWidth: 1, borderBottomColor: T.border, paddingBottom: 16, marginBottom: 20 },
    setupEyebrow: { fontSize: 12.5, fontWeight: '700', color: T.indigo, marginBottom: 4 },
    setupTitle: { fontSize: 23, fontWeight: '900', color: T.textPrimary },
    fieldLabel: { fontWeight: '700', color: T.textSecondary, marginBottom: 8, fontSize: 13.5 },
    fieldInput: { backgroundColor: T.input, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 12, fontSize: 16, borderWidth: 1, borderColor: T.border, color: T.textPrimary },
    fieldInputError: { borderColor: T.rose },
    fieldHint: { fontSize: 12, color: T.textMuted, marginTop: 6 },
    fieldError: { fontSize: 12, color: T.rose, marginTop: 6, fontWeight: '600' },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
    chip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: T.chip, borderWidth: 1, borderColor: 'transparent' },
    chipActive: { backgroundColor: T.indigoTint, borderColor: T.indigo },
    chipText: { fontSize: 12.5, fontWeight: '700', color: T.textSecondary },
    chipTextActive: { color: T.indigo },
    summaryBox: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: T.indigoTint, borderRadius: 14, padding: 14, marginBottom: 20 },
    summaryText: { flex: 1, color: T.textPrimary, fontSize: 13, lineHeight: 18, fontWeight: '600' },

    /* Instructions */
    tileRow: { flexDirection: 'row', gap: 10, marginBottom: 20 },
    tile: { flex: 1, backgroundColor: T.input, borderRadius: 16, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: T.border },
    tileValue: { fontSize: 19, fontWeight: '900', color: T.textPrimary },
    tileLabel: { fontSize: 11.5, color: T.textMuted, fontWeight: '600', marginTop: 2 },
    ruleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 12 },
    ruleText: { flex: 1, color: T.textSecondary, fontSize: 14, lineHeight: 20 },
    agreeBox: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 18, backgroundColor: T.input, padding: 16, borderRadius: 16, borderWidth: 1, borderColor: T.border },
    checkbox: { width: 24, height: 24, borderRadius: 8, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', borderColor: T.slate },
    checkboxOn: { backgroundColor: T.indigo, borderColor: T.indigo },
    agreeText: { flex: 1, fontWeight: '600', color: T.textPrimary, fontSize: 14 },

    /* Exam: terminal chrome */
    terminalBar: { backgroundColor: T.terminal, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    termUser: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 8 },
    termAvatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: T.indigo, alignItems: 'center', justifyContent: 'center', marginRight: 12, borderWidth: 1, borderColor: '#818CF8' },
    termName: { color: T.white, fontWeight: '700', fontSize: 13 },
    termSub: { color: T.terminalMuted, fontSize: 11, marginTop: 1 },
    toolRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    toolBtn: { height: 36, minWidth: 36, paddingHorizontal: 9, borderRadius: 11, backgroundColor: T.terminalSoft, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 5 },
    toolBtnOn: { backgroundColor: T.indigo },
    toolBtnText: { color: T.white, fontWeight: '700', fontSize: 12 },

    timerBar: { paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: T.terminalSoft },
    timerWarn: { backgroundColor: '#B45309' },
    timerCritical: { backgroundColor: T.rose },
    timerLabel: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '700' },
    timerValueRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    timerValue: { color: T.white, fontFamily: MONO, fontWeight: '900', fontSize: 16, fontVariant: ['tabular-nums'] },
    progressTrack: { height: 3, backgroundColor: T.terminalSoft },
    progressFill: { height: 3, backgroundColor: T.green },

    /* Exam: question */
    qScroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 24 },
    qCard: { backgroundColor: T.card, padding: 20, borderRadius: 22, borderWidth: 1, borderColor: T.border, borderLeftWidth: 4, borderLeftColor: T.indigo, marginBottom: 16, shadowColor: '#0F172A', shadowOpacity: 0.06, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 2 },
    qHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    qLabel: { fontSize: 12.5, fontWeight: '800', color: T.indigo },
    flagPill: { backgroundColor: T.amberTint, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, flexDirection: 'row', alignItems: 'center', gap: 4 },
    flagPillText: { fontSize: 11, fontWeight: '800', color: T.amber },
    qText: { color: T.textPrimary, fontWeight: '500' },
    // Mathematical symbols from the CBT API are delivered as real Unicode
    // (e.g. x², log₂, √, ∩), so give calculations a more legible equation-like face.
    mathQuestion: { fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), letterSpacing: 0.15 },
    mathOption: { fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), letterSpacing: 0.1 },
    formulaBlock: { marginTop: 12, borderRadius: 12, backgroundColor: T.indigoTint, borderWidth: 1, borderColor: T.border, paddingHorizontal: 13, paddingVertical: 11 },
    formulaText: { color: T.indigo, fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), fontSize: 17, lineHeight: 24, fontWeight: '700', includeFontPadding: false },
    optionsWrap: { gap: 10 },
    option: { flexDirection: 'row', alignItems: 'center', padding: 15, borderRadius: 16, borderWidth: 1.5, borderColor: T.border, backgroundColor: T.card, minHeight: 62 },
    optionOn: { borderColor: T.indigo, backgroundColor: T.indigoTint },
    optionLetter: { width: 32, height: 32, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginRight: 12, backgroundColor: T.chip },
    optionLetterOn: { backgroundColor: T.indigo },
    optionLetterText: { fontWeight: '800', fontSize: 12.5, color: T.textSecondary },
    optionText: { flex: 1, fontWeight: '500', color: T.textPrimary, lineHeight: 21, includeFontPadding: false },
    clearBtn: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 14, paddingVertical: 8, paddingHorizontal: 12 },
    clearText: { color: T.textMuted, fontWeight: '700', fontSize: 13 },

    dock: { backgroundColor: T.card, borderTopWidth: 1, borderTopColor: T.border, paddingHorizontal: 16, paddingTop: 12, flexDirection: 'row', alignItems: 'center', gap: 10 },
    dockBtn: { paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
    dockText: { fontWeight: '800', fontSize: 13 },

    /* Calculator */
    calc: { position: 'absolute', top: 10, right: 12, zIndex: 50, backgroundColor: T.terminal, borderWidth: 1, borderColor: '#334155', padding: 14, borderRadius: 20, width: 264, shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 16, elevation: 12 },
    calcHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
    calcTitle: { color: T.terminalMuted, fontSize: 12, fontWeight: '700' },
    calcScreen: { backgroundColor: 'rgba(0,0,0,0.55)', padding: 12, borderRadius: 12, marginBottom: 10, alignItems: 'flex-end', minHeight: 70, justifyContent: 'flex-end' },
    calcExpr: { color: T.terminalMuted, fontFamily: MONO, fontSize: 13 },
    calcResult: { color: T.green, fontFamily: MONO, fontSize: 24, fontWeight: '700', marginTop: 2 },
    calcRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
    calcKey: { flex: 1, backgroundColor: T.terminalSoft, paddingVertical: 11, borderRadius: 11, alignItems: 'center' },
    calcKeyOp: { backgroundColor: '#312E81' },
    calcKeyText: { color: T.white, fontWeight: '700', fontSize: 16 },
    calcEquals: { backgroundColor: T.indigo, paddingVertical: 12, borderRadius: 11, alignItems: 'center' },

    /* Palette sheet */
    sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: T.overlay },
    sheet: { backgroundColor: T.card, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 20, paddingTop: 10, maxHeight: '82%' },
    sheetHandle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: T.border, marginBottom: 12 },
    sheetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
    sheetTitle: { fontSize: 19, fontWeight: '900', color: T.textPrimary },
    sheetClose: { backgroundColor: T.chip, padding: 8, borderRadius: 999 },
    countRow: { flexDirection: 'row', gap: 8, marginBottom: 16 },
    countBox: { flex: 1, borderRadius: 14, paddingVertical: 10, alignItems: 'center' },
    countValue: { fontSize: 18, fontWeight: '900' },
    countLabel: { fontSize: 11, fontWeight: '700', marginTop: 1 },
    gridWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginBottom: 20 },
    gridCell: { width: 46, height: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
    gridCellCurrent: { borderColor: T.textPrimary },
    gridText: { color: T.white, fontWeight: '800' },
    legend: { backgroundColor: T.input, padding: 14, borderRadius: 16, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10, marginBottom: 16 },
    legendItem: { flexDirection: 'row', alignItems: 'center', width: '48%' },
    legendDot: { width: 12, height: 12, borderRadius: 6, marginRight: 8 },
    legendText: { fontSize: 12, fontWeight: '600', color: T.textSecondary },

    /* Results */
    resultCard: { backgroundColor: T.card, padding: 24, borderRadius: 26, borderWidth: 1, borderColor: T.border, alignItems: 'center', marginBottom: 24 },
    ring: { width: 124, height: 124, borderRadius: 62, borderWidth: 9, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
    ringValue: { fontSize: 30, fontWeight: '900' },
    resultName: { fontSize: 14, fontWeight: '700', color: T.indigo, marginBottom: 2 },
    resultScore: { fontSize: 22, fontWeight: '900', color: T.textPrimary },
    resultGrade: { fontSize: 13.5, color: T.textSecondary, marginTop: 4, textAlign: 'center', lineHeight: 19 },
    resultSharePrompt: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, backgroundColor: T.indigoTint, borderRadius: 14, padding: 12, marginTop: 16, width: '100%' },
    resultSharePromptText: { flex: 1, color: T.textPrimary, fontSize: 12.5, lineHeight: 18, fontWeight: '700' },
    resultShareButton: { width: '100%', minHeight: 46, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: T.indigo, marginTop: 14 },
    resultShareButtonText: { color: T.white, fontSize: 14, fontWeight: '900' },
    statRow: { flexDirection: 'row', gap: 10, width: '100%', marginTop: 22 },
    statTile: { flex: 1, borderRadius: 16, paddingVertical: 12, alignItems: 'center' },
    statValue: { fontSize: 20, fontWeight: '900' },
    statLabel: { fontSize: 11.5, fontWeight: '700', marginTop: 1 },
    timeRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 16 },
    timeText: { color: T.textMuted, fontWeight: '600', fontSize: 13 },
    resultActions: { flexDirection: 'row', gap: 12, marginTop: 22, width: '100%' },
    reviewTitle: { fontWeight: '900', fontSize: 18, color: T.textPrimary, marginBottom: 12 },
    filterRow: { flexDirection: 'row', gap: 8, paddingRight: 16 },
    filterChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: T.border, backgroundColor: T.card },
    filterChipOn: { backgroundColor: T.indigo, borderColor: T.indigo },
    filterText: { fontSize: 12.5, fontWeight: '700', color: T.textMuted },
    filterTextOn: { color: T.white },
    reviewCard: { backgroundColor: T.card, padding: 18, borderRadius: 18, marginBottom: 14, borderWidth: 1, borderColor: T.border },
    reviewHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
    reviewQNum: { fontSize: 12.5, fontWeight: '800', color: T.indigo },
    badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, borderWidth: 1 },
    badgeText: { fontSize: 11, fontWeight: '800' },
    reviewQuestion: { fontSize: 15.5, color: T.textPrimary, fontWeight: '500', lineHeight: 22, marginBottom: 14 },
    reviewOpt: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: T.border, marginBottom: 8 },
    reviewOptCorrect: { borderColor: T.green, backgroundColor: T.greenTint },
    reviewOptWrong: { borderColor: T.rose, backgroundColor: T.dangerTint },
    reviewLetter: { width: 26, height: 26, borderRadius: 9, backgroundColor: T.chip, alignItems: 'center', justifyContent: 'center' },
    reviewLetterText: { fontSize: 11.5, fontWeight: '800', color: T.textSecondary },
    reviewOptText: { flex: 1, color: T.textPrimary, fontSize: 14 },
    explainBox: { backgroundColor: T.indigoTint, padding: 14, borderRadius: 12, marginTop: 6 },
    explainTitle: { fontSize: 12.5, fontWeight: '800', color: T.indigo, marginBottom: 4 },
    explainText: { fontSize: 14, color: T.textPrimary, lineHeight: 20 },

    /* Dialog */
    dialogBackdrop: { flex: 1, backgroundColor: T.overlay, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
    dialogCard: { backgroundColor: T.card, borderRadius: 26, padding: 24, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 20, elevation: 8 },
    dialogIcon: { width: 56, height: 56, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 16, alignSelf: 'center' },
    dialogTitle: { fontSize: 18, fontWeight: '900', color: T.textPrimary, textAlign: 'center', marginBottom: 8 },
    dialogMessage: { fontSize: 14, color: T.textSecondary, textAlign: 'center', lineHeight: 20, marginBottom: 22 },
    dialogBtn: { paddingVertical: 14, borderRadius: 16, alignItems: 'center' },
    dialogBtnText: { fontWeight: '800', fontSize: 14 },
  });

/* -------------------------------------------------------------------------- */
/*                              Small components                              */
/* -------------------------------------------------------------------------- */

// In-app dialog (replaces Alert.alert). Backdrop tap only ever closes it; it never triggers an action.
function ConfirmDialogModal({ dialog, onClose, T, s }) {
  const scale = useRef(new Animated.Value(0.92)).current;
  const opacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!dialog) return;
    scale.setValue(0.92);
    opacity.setValue(0);
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, useNativeDriver: true, friction: 8, tension: 70 }),
      Animated.timing(opacity, { toValue: 1, duration: 160, useNativeDriver: true }),
    ]).start();
  }, [dialog, scale, opacity]);

  if (!dialog) return null;
  const { icon, iconColor = T.indigo, iconBg = T.indigoTint, title, message, actions = [] } = dialog;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable onPress={onClose} style={s.dialogBackdrop}>
        <Animated.View style={{ transform: [{ scale }], opacity, width: '100%', maxWidth: 360 }}>
          <Pressable onPress={() => {}} style={s.dialogCard}>
            {icon ? (
              <View style={[s.dialogIcon, { backgroundColor: iconBg }]}>
                <Ionicons name={icon} size={26} color={iconColor} />
              </View>
            ) : null}
            {title ? <Text style={s.dialogTitle}>{title}</Text> : null}
            {message ? <Text style={s.dialogMessage}>{message}</Text> : null}
            <View style={{ gap: 10 }}>
              {actions.map((action) => {
                const bg = action.variant === 'destructive' ? T.rose : action.variant === 'secondary' ? T.chip : T.indigo;
                const color = action.variant === 'secondary' ? T.textSecondary : T.white;
                return (
                  <TouchableOpacity
                    key={action.key}
                    onPress={action.onPress}
                    style={[s.dialogBtn, { backgroundColor: bg }]}
                    accessibilityRole="button"
                    accessibilityLabel={action.label}
                  >
                    <Text style={[s.dialogBtnText, { color }]}>{action.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

function ChoiceChip({ label, active, onPress, s }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[s.chip, active && s.chipActive]}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
    >
      <Text style={[s.chipText, active && s.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );
}

const CourseCard = React.memo(function CourseCard({ course, best, onPress, onToggleSaved, onDownload, saved, downloaded, saving, savingOffline, s, T }) {
  const good = best != null && best >= PASS_MARK;
  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onPress={() => onPress(course)}
      style={s.courseCard}
      accessibilityRole="button"
      accessibilityLabel={`Practise ${course.title}, ${course.question_count} questions`}
    >
      <Pressable
        onPress={(event) => { event.stopPropagation?.(); onToggleSaved(course); }}
        style={{ position: 'absolute', right: 50, top: 10, width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: saved ? T.indigoTint : T.chip }}
        accessibilityRole="button"
        accessibilityLabel={saved ? `Remove ${course.title} from saved CBT papers` : `Save ${course.title} for later`}
      >
        <Ionicons name={saving ? 'hourglass-outline' : saved ? 'bookmark' : 'bookmark-outline'} size={17} color={saved ? T.indigo : T.textSecondary} />
      </Pressable>
      <Pressable
        onPress={(event) => { event.stopPropagation?.(); onDownload(course); }}
        style={{ position: 'absolute', right: 10, top: 10, width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: downloaded ? T.greenTint : T.chip }}
        accessibilityRole="button"
        accessibilityLabel={downloaded ? `${course.title} is available offline` : `Save ${course.title} for offline use`}
      >
        <Ionicons name={savingOffline ? 'hourglass-outline' : downloaded ? 'cloud-done-outline' : 'cloud-download-outline'} size={17} color={downloaded ? T.green : T.textSecondary} />
      </Pressable>
      <View style={s.courseTop}>
        <View style={s.courseIcon}>
          <MaterialCommunityIcons name="file-document-edit-outline" size={24} color={T.indigo} />
        </View>
        <View style={{ flex: 1, paddingRight: 64 }}>
          <Text style={s.courseCode}>{course.code}</Text>
          <Text style={s.courseTitle} numberOfLines={2}>{course.title}</Text>
          <Text style={s.courseMeta} numberOfLines={1}>{course.department}</Text>
        </View>
      </View>
      <View style={s.courseDetails}>
        <View style={s.courseDetail}><Ionicons name="business-outline" size={13} color={T.textMuted} /><Text style={s.courseDetailText} numberOfLines={1}>{course.school}</Text></View>
        <View style={s.courseDetail}><Ionicons name="layers-outline" size={13} color={T.textMuted} /><Text style={s.courseDetailText}>{course.level} level</Text></View>
        <View style={s.courseDetail}><Ionicons name="help-circle-outline" size={13} color={T.textMuted} /><Text style={s.courseDetailText}>{course.question_count} questions</Text></View>
      </View>
      {best != null ? (
        <View style={[s.bestPill, { backgroundColor: good ? T.greenTint : T.dangerTint }]}>
          <Ionicons name="ribbon-outline" size={12} color={good ? T.green : T.rose} />
          <Text style={[s.bestText, { color: good ? T.green : T.rose }]}>Best {best}%</Text>
        </View>
      ) : null}
    </TouchableOpacity>
  );
});

/* -------------------------------------------------------------------------- */
/*                                   Screen                                   */
/* -------------------------------------------------------------------------- */

export default function CBTPracticeScreen({ customTopNode, isEmbedded }) {
  const router = useRouter();
  const { courseId: rawCourseId } = useLocalSearchParams();
  const courseId = Array.isArray(rawCourseId) ? rawCourseId[0] : rawCourseId;
  const { user, profile } = useAuth();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const T = useCbtTheme(colors, isDark);
  const s = useMemo(() => makeStyles(T), [T]);
  const statusMeta = useMemo(() => STATUS_META(T), [T]);

  // Catalogue
  const [courses, setCourses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [offline, setOffline] = useState(false);

  // 'browse' | 'history' | 'setup' | 'instructions' | 'exam' | 'results'
  const [stage, setStage] = useState('browse');
  const [searchTerm, setSearchTerm] = useState('');
  const [filters, setFilters] = useState({ school: '', level: '', department: '', difficulty: '' });
  const [showFilters, setShowFilters] = useState(false);
  const [activeFilterDropdown, setActiveFilterDropdown] = useState(null);
  const [history, setHistory] = useState([]);
  const [resumable, setResumable] = useState(null);
  const [savedCourseIds, setSavedCourseIds] = useState(new Set());
  const [savingCourseId, setSavingCourseId] = useState(null);
  const [savingOfflineCourseId, setSavingOfflineCourseId] = useState(null);
  const [downloadedCourseIds, setDownloadedCourseIds] = useState(new Set());
  const [offlineSaveCourse, setOfflineSaveCourse] = useState(null);
  const [offlineQuestionCount, setOfflineQuestionCount] = useState('20');

  // Setup
  const [setupCourse, setSetupCourse] = useState(null);
  const [numQuestions, setNumQuestions] = useState('20');
  const [timeLimit, setTimeLimit] = useState('15');
  const [timeTouched, setTimeTouched] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [username, setUsername] = useState('');

  // Active session
  const [activeCourse, setActiveCourse] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState({}); // { [questionIndex]: optionIndex }
  const [markedForReview, setMarkedForReview] = useState({});
  const [visited, setVisited] = useState({});
  const [endsAt, setEndsAt] = useState(null); // wall-clock deadline: immune to timer drift / backgrounding
  const [timeLeft, setTimeLeft] = useState(0);
  const [totalTimeAllocated, setTotalTimeAllocated] = useState(0);
  const [timeSpent, setTimeSpent] = useState(0);

  // Tools
  const [showPalette, setShowPalette] = useState(false);
  const [showCalc, setShowCalc] = useState(false);
  const [calc, setCalc] = useState({ expr: '', result: null, justEvaluated: false });
  const [fontLevel, setFontLevel] = useState(1);

  const [reviewFilter, setReviewFilter] = useState('all');
  const [submission, setSubmission] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [shareVisible, setShareVisible] = useState(false);
  const [shareMode, setShareMode] = useState('targets');
  const [shareCaption, setShareCaption] = useState('');
  const [shareStatus, setShareStatus] = useState('');
  const [shareBusyKey, setShareBusyKey] = useState('');
  const [shareFriendRows, setShareFriendRows] = useState([]);
  const [shareGroups, setShareGroups] = useState([]);
  const [shareLoading, setShareLoading] = useState(false);
  const closeDialog = useCallback(() => setDialog(null), []);

  const submittedRef = useRef(false);
  const loadTokenRef = useRef(0);
  const abortRef = useRef(null);
  const lastConfigRef = useRef(null);
  const examScrollRef = useRef(null);

  // Latest values for stable callbacks / the back handler.
  const live = useRef({});
  live.current = { stage, showCalc, loadingQuestions, dialog, questions, answers, activeCourse, username, endsAt, totalTimeAllocated };

  const displayName = username.trim() || 'Candidate';

  useEffect(() => {
    if (!shareVisible || shareMode !== 'friends' || !user?.uid) return undefined;
    return listenFriends(user.uid, (rows) => {
      setShareFriendRows(rows);
      setShareLoading(false);
    }, 80);
  }, [shareVisible, shareMode, user?.uid]);

  useEffect(() => {
    if (!shareVisible || shareMode !== 'groups' || !user?.uid) return;
    let active = true;
    fetchUserGroups(user.uid)
      .then((groups) => { if (active) setShareGroups(groups); })
      .catch(() => { if (active) setShareGroups([]); })
      .finally(() => { if (active) setShareLoading(false); });
    return () => { active = false; };
  }, [shareVisible, shareMode, user?.uid]);

  const openResultShare = () => {
    setShareCaption('');
    setShareStatus('');
    setShareMode('targets');
    setShareVisible(true);
  };

  const shareResultToFriend = async (friend) => {
    if (!friend?.uid || !user?.uid || shareBusyKey) return;
    setShareBusyKey(friend.uid);
    try {
      const conversationId = await createOrOpenFriendConversation({
        currentUser: user,
        otherUser: { id: friend.uid, ...friend },
        currentProfile: profile || {},
        otherProfile: friend,
      });
      await sendDirectMessage({ id: conversationId, memberIds: [user.uid, friend.uid] }, user, profile || {}, {
        type: 'text',
        text: shareCaption.trim() || 'CBT practice result',
        cbtResultCard: shareResultCardData,
      });
      setShareStatus(`Result sent to ${friend.name}.`);
      setShareMode('targets');
    } catch (error) {
      setShareStatus(error?.message || 'Could not send this result. Please try again.');
    } finally {
      setShareBusyKey('');
    }
  };

  const shareResultToGroup = async (group) => {
    const groupId = group?.groupId || group?.id;
    if (!groupId || !user?.uid || shareBusyKey) return;
    setShareBusyKey(groupId);
    try {
      await sendGroupMessage(groupId, user, profile || {}, {
        type: 'text',
        text: shareCaption.trim() || 'CBT practice result',
        cbtResultCard: shareResultCardData,
      });
      setShareStatus(`Result shared to ${group.name || 'your group'}.`);
      setShareMode('targets');
    } catch (error) {
      setShareStatus(error?.message || 'Could not share to this group. Please try again.');
    } finally {
      setShareBusyKey('');
    }
  };

  const shareResultToFeed = async () => {
    if (!user?.uid || shareBusyKey) return;
    setShareBusyKey('feed');
    try {
      await postJson('/api/feed/posts', {
        type: 'colored',
        content: encodeCbtResultPost(shareResultCardData),
        audience: 'friends',
        backgroundPreset: 'indigo',
      });
      setShareStatus('Your CBT result is on your feed.');
      setShareMode('targets');
    } catch (error) {
      setShareStatus(error?.message || 'Could not post this result. Please try again.');
    } finally {
      setShareBusyKey('');
    }
  };

  /* ------------------------------ Data loading ----------------------------- */

  const loadCourses = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const data = await cbtRequest('/api/cbt/meta');
      if (!data?.success || !Array.isArray(data.courses)) throw new Error('bad payload');
      const catalog = data.courses.map((course) => ({
        ...course,
        question_count: data.courseQuestionCounts?.[course.id] || 0,
      }));
      setCourses(catalog);
      setOffline(false);
      AsyncStorage.setItem(COURSES_KEY, JSON.stringify(catalog)).catch(() => {});
    } catch (e) {
      // Fall back to the last good catalogue so the screen stays useful offline.
      try {
        const cached = await AsyncStorage.getItem(COURSES_KEY);
        const list = cached ? JSON.parse(cached) : null;
        if (Array.isArray(list) && list.length) {
          setCourses(list);
          setOffline(true);
        } else {
          setLoadError(true);
        }
      } catch (err) {
        setLoadError(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [savedUser, savedHistory, savedSession] = await Promise.all([
          AsyncStorage.getItem(USER_KEY),
          AsyncStorage.getItem(HISTORY_KEY),
          AsyncStorage.getItem(SESSION_KEY),
        ]);
        if (savedUser) setUsername(savedUser);
        if (savedHistory) setHistory(JSON.parse(savedHistory));
        if (savedSession) {
          const snap = JSON.parse(savedSession);
          if (snap?.endsAt > Date.now() && Array.isArray(snap.questions) && snap.questions.length) setResumable(snap);
          else AsyncStorage.removeItem(SESSION_KEY).catch(() => {});
        }
      } catch (e) {
        // storage is best-effort
      }
    })();
    loadCourses();
    return () => abortRef.current?.abort();
  }, [loadCourses]);

  useEffect(() => {
    if (!user?.uid) return undefined;
    let cancelled = false;
    listResourceBookmarks(user.uid)
      .then((bookmarks) => {
        if (!cancelled) setSavedCourseIds(new Set(bookmarks.filter((item) => item.resourceType === 'cbt').map((item) => String(item.resourceId))));
      })
      .catch(() => { if (!cancelled) setSavedCourseIds(new Set()); });
    return () => { cancelled = true; };
  }, [user?.uid]);

  const refreshOfflinePapers = useCallback(async () => {
    const downloads = await getDownloadRecords();
    setDownloadedCourseIds(new Set(downloads.filter((item) => item.type === 'cbt' && item.status === 'downloaded').map((item) => String(item.id))));
  }, []);

  useEffect(() => {
    refreshOfflinePapers().catch(() => {});
  }, [refreshOfflinePapers]);

  /* ------------------------------ Derived data ----------------------------- */

  const filteredCourses = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return courses.filter((course) =>
      (!filters.school || course.school === filters.school) &&
      (!filters.level || course.level === filters.level) &&
      (!filters.department || course.department === filters.department) &&
      (!term || course.title.toLowerCase().includes(term) || course.code.toLowerCase().includes(term) || course.department.toLowerCase().includes(term))
    );
  }, [courses, searchTerm, filters]);

  const filterOptions = useMemo(() => ({
    schools: [...new Set(courses.map((course) => course.school))].sort(),
    levels: [...new Set(courses.filter((course) => !filters.school || course.school === filters.school).map((course) => course.level))].sort(),
    departments: [...new Set(courses.filter((course) =>
      (!filters.school || course.school === filters.school) && (!filters.level || course.level === filters.level)
    ).map((course) => course.department))].sort(),
  }), [courses, filters.school, filters.level]);

  const bestByCourse = useMemo(() => {
    const map = {};
    history.forEach((h) => {
      const key = h.courseId || h.courseTitle;
      const pct = pctOf(h.score, h.totalQuestions);
      if (map[key] === undefined || pct > map[key]) map[key] = pct;
    });
    return map;
  }, [history]);

  const historyStats = useMemo(() => {
    if (!history.length) return { attempts: 0, average: 0 };
    const sum = history.reduce((acc, h) => acc + pctOf(h.score, h.totalQuestions), 0);
    return { attempts: history.length, average: Math.round(sum / history.length) };
  }, [history]);

  const stats = useMemo(() => {
    let correct = 0;
    let wrong = 0;
    let skipped = 0;
    questions.forEach((q, idx) => {
      const a = answers[idx];
      if (a === undefined) skipped += 1;
      else if (submission?.results?.find((result) => result.questionId === q.id)?.isCorrect) correct += 1;
      else wrong += 1;
    });
    return { correct, wrong, skipped };
  }, [questions, answers, submission]);

  const score = stats.correct;
  const percent = pctOf(score, questions.length);
  const isPass = percent >= PASS_MARK;
  const shareResultCardData = {
    candidate: displayName,
    course: activeCourse?.title || activeCourse?.name || 'Practice paper',
    score,
    total: questions.length,
    percentage: percent,
    correct: stats.correct,
    incorrect: stats.wrong,
    skipped: stats.skipped,
    time: formatClock(timeSpent),
    note: shareCaption.trim(),
  };

  const reviewList = useMemo(
    () =>
      questions.map((q, idx) => {
        const selected = answers[idx];
        const result = submission?.results?.find((item) => item.questionId === q.id);
        return {
          q: { ...q, explanation: result?.explanation || '' },
          idx,
          selected,
          isSkipped: selected === undefined,
          isCorrect: Boolean(result?.isCorrect),
          correctIndex: result?.correctIndex,
        };
      }),
    [questions, answers, submission]
  );

  const reviewCounts = useMemo(
    () => ({
      all: reviewList.length,
      correct: stats.correct,
      incorrect: stats.wrong,
      skipped: stats.skipped,
      marked: reviewList.filter((r) => markedForReview[r.idx]).length,
    }),
    [reviewList, stats, markedForReview]
  );

  const filteredReviewList = useMemo(() => {
    if (reviewFilter === 'correct') return reviewList.filter((r) => r.isCorrect);
    if (reviewFilter === 'incorrect') return reviewList.filter((r) => !r.isCorrect && !r.isSkipped);
    if (reviewFilter === 'skipped') return reviewList.filter((r) => r.isSkipped);
    if (reviewFilter === 'marked') return reviewList.filter((r) => markedForReview[r.idx]);
    return reviewList;
  }, [reviewList, reviewFilter, markedForReview]);

  const statusFor = useCallback(
    (index) => {
      const isAnswered = answers[index] !== undefined;
      const isMarked = Boolean(markedForReview[index]);
      if (isAnswered && isMarked) return STATUS.ANSWERED_MARKED;
      if (isMarked) return STATUS.MARKED;
      if (isAnswered) return STATUS.ANSWERED;
      if (visited[index]) return STATUS.NOT_ANSWERED;
      return STATUS.NOT_VISITED;
    },
    [answers, markedForReview, visited]
  );

  const paletteCounts = useMemo(() => {
    const out = { answered: 0, flagged: 0, remaining: 0 };
    questions.forEach((_, i) => {
      if (answers[i] !== undefined) out.answered += 1;
      else out.remaining += 1;
      if (markedForReview[i]) out.flagged += 1;
    });
    return out;
  }, [questions, answers, markedForReview]);

  /* -------------------------------- Setup ---------------------------------- */

  const setupCourseObj = useMemo(() => courses.find((c) => c.id === setupCourse) || null, [courses, setupCourse]);
  const maxQuestions = setupCourseObj?.question_count || 0;
  const qtyNum = parseInt(numQuestions, 10) || 0;
  const minsNum = parseInt(timeLimit, 10) || 0;
  const qtyError = qtyNum < 1 ? 'Enter at least 1 question.' : maxQuestions && qtyNum > maxQuestions ? `This paper has ${maxQuestions} questions.` : null;
  const timeError = minsNum < 1 ? 'Enter at least 1 minute.' : minsNum > MAX_MINUTES ? `The maximum is ${MAX_MINUTES} minutes.` : null;
  const setupValid = !qtyError && !timeError;

  const qtyPresets = useMemo(() => {
    const base = [10, 20, 40].filter((n) => !maxQuestions || n < maxQuestions);
    return maxQuestions ? [...base, maxQuestions] : base;
  }, [maxQuestions]);

  const beginSetup = useCallback((course) => {
    const qty = Math.min(20, course?.question_count || 20);
    setSetupCourse(course.id);
    setNumQuestions(String(qty));
    setTimeLimit(String(suggestMinutes(qty)));
    setTimeTouched(false);
    setStage('setup');
  }, []);

  useEffect(() => {
    if (!courseId || !courses.length || stage !== 'browse') return;
    const course = courses.find((item) => String(item.id) === String(courseId));
    if (course) beginSetup(course);
  }, [courseId, courses, stage, beginSetup]);

  const toggleSavedCourse = async (course) => {
    const id = String(course.id);
    if (savingCourseId) return;
    setSavingCourseId(id);
    try {
      const result = await toggleResourceBookmark({ type: 'cbt', resource: { ...course, id, title: course.title }, saved: savedCourseIds.has(id), uid: user?.uid });
      setSavedCourseIds((current) => {
        const next = new Set(current);
        if (result.saved) next.add(id); else next.delete(id);
        return next;
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (error) {
      setDialog({ icon: 'alert-circle-outline', iconColor: T.rose, title: 'Could not save paper', message: error?.message || 'Please try again.', actions: [{ key: 'close', label: 'Close', onPress: closeDialog }] });
    } finally {
      setSavingCourseId(null);
    }
  };

  const downloadCourse = async (course, questionCount = offlineQuestionCount) => {
    const id = String(course.id);
    if (savingOfflineCourseId) return;
    if (!isPremiumActive(profile)) {
      setDialog({ icon: 'star-outline', iconColor: T.amber, title: 'Premium required', message: 'Offline CBT papers are available with UniHelp Premium.', actions: [{ key: 'close', label: 'Close', onPress: closeDialog }] });
      return;
    }
    setSavingOfflineCourseId(id);
    try {
      const count = Math.max(1, Math.min(course.question_count || 1, parseInt(questionCount, 10) || 0));
      if (!count) throw new Error('Enter how many questions to save.');
      await saveCbtPaperForOffline(course, { questionCount: count });
      await refreshOfflinePapers();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setDialog({ icon: 'cloud-done-outline', iconColor: T.green, title: 'Questions saved offline', message: `${count} random questions from ${course.code || course.title} are ready for offline study.`, actions: [{ key: 'ok', label: 'OK', variant: 'primary', onPress: closeDialog }] });
    } catch (error) {
      setDialog({ icon: 'alert-circle-outline', iconColor: T.rose, title: 'Could not save paper', message: error?.message || 'Please try again.', actions: [{ key: 'close', label: 'Close', onPress: closeDialog }] });
    } finally {
      setSavingOfflineCourseId(null);
    }
  };

  const openOfflineSave = (course) => {
    setOfflineSaveCourse(course);
    setOfflineQuestionCount(String(Math.min(20, course?.question_count || 20)));
  };

  const confirmOfflineSave = () => {
    if (!offlineSaveCourse) return;
    const count = parseInt(offlineQuestionCount, 10);
    const maxCount = Math.min(offlineSaveCourse.question_count || 0, 500);
    if (!Number.isInteger(count) || count < 1 || count > maxCount) return;
    const course = offlineSaveCourse;
    setOfflineSaveCourse(null);
    downloadCourse(course, String(count));
  };

  const changeQuantity = (value) => {
    const clean = digitsOnly(value);
    setNumQuestions(clean);
    // Keep the duration in step with the question count until the user sets it themselves.
    if (!timeTouched && parseInt(clean, 10) > 0) setTimeLimit(String(suggestMinutes(parseInt(clean, 10))));
  };

  const changeTime = (value) => {
    setTimeTouched(true);
    setTimeLimit(digitsOnly(value));
  };

  /* ---------------------------- Exam lifecycle ----------------------------- */

  const resetAll = useCallback(() => {
    setStage('browse');
    setSetupCourse(null);
    setActiveCourse(null);
    setQuestions([]);
    setCurrentIndex(0);
    setAnswers({});
    setMarkedForReview({});
    setVisited({});
    setReviewFilter('all');
    setEndsAt(null);
    setShowCalc(false);
    setShowPalette(false);
    setLoadingQuestions(false);
    setSubmission(null);
  }, []);

  const finishExam = useCallback(
    async ({ abandoned = false } = {}) => {
      if (submittedRef.current) return;
      submittedRef.current = true;
      AsyncStorage.removeItem(SESSION_KEY).catch(() => {});
      setResumable(null);

      if (abandoned) {
        resetAll();
        return;
      }

      const snap = live.current;
      const left = Math.max(0, Math.ceil(((snap.endsAt || Date.now()) - Date.now()) / 1000));
      const taken = Math.max(0, Math.min(snap.totalTimeAllocated, snap.totalTimeAllocated - left));
      setTimeSpent(taken);
      setShowCalc(false);
      setShowPalette(false);
      try {
        const isOfflinePaper = Boolean(snap.activeCourse?.offlineSaved);
        const result = isOfflinePaper ? (() => {
          const results = snap.questions.map((question, index) => {
            const selectedIndex = snap.answers[index] ?? null;
            const correctIndex = question._offlineCorrectIndex;
            return { questionId: question.id, selectedIndex, correctIndex, isCorrect: selectedIndex !== null && selectedIndex === correctIndex, isSkipped: selectedIndex === null, explanation: question._offlineExplanation || '' };
          });
          return { success: true, score: results.filter((item) => item.isCorrect).length, total: results.length, results };
        })() : await cbtRequest('/api/cbt/submit', {
          method: 'POST',
          body: {
            answers: snap.questions.map((question, index) => ({
              questionId: question.id,
              selectedIndex: snap.answers[index] ?? null,
            })),
          },
        });
        if (!result?.success) throw new Error('Could not mark this CBT session.');
        setSubmission(result);
        setStage('results');
        const record = {
          id: Date.now().toString(),
          candidate: snap.username.trim() || 'Candidate',
          courseId: snap.activeCourse?.id,
          courseTitle: snap.activeCourse?.title,
          score: result.score,
          totalQuestions: result.total,
          timeTaken: taken,
          date: new Date().toISOString(),
        };
        const raw = await AsyncStorage.getItem(HISTORY_KEY);
        const saved = raw ? JSON.parse(raw) : [];
        const next = [record, ...saved].slice(0, MAX_HISTORY);
        await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(next));
        setHistory(next);
      } catch (e) {
        submittedRef.current = false;
        setDialog({ icon: 'cloud-offline', iconColor: T.rose, title: 'Could not submit the paper', message: e?.message || 'Check your internet connection and try again.', actions: [{ key: 'ok', label: 'OK', variant: 'primary', onPress: closeDialog }] });
      }
    },
    [T.rose, closeDialog, resetAll]
  );

  const cancelLoading = useCallback(() => {
    loadTokenRef.current += 1;
    abortRef.current?.abort();
    setLoadingQuestions(false);
    setStage('setup');
  }, []);

  const launchExam = useCallback(async (course, qty, mins, difficulty = filters.difficulty) => {
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    submittedRef.current = false;
    lastConfigRef.current = { course, qty, mins, difficulty };
    const name = live.current.username.trim();
    if (name) AsyncStorage.setItem(USER_KEY, name).catch(() => {});

    setActiveCourse(course);
    setQuestions([]);
    setAnswers({});
    setMarkedForReview({});
    setVisited({});
    setCurrentIndex(0);
    setEndsAt(null);
    setReviewFilter('all');
    setSubmission(null);
    setLoadingQuestions(true);
    setStage('exam');

    const failWith = (icon, title, message) => {
      if (token !== loadTokenRef.current) return;
      setStage('setup');
      setDialog({
        icon,
        iconColor: T.rose,
        iconBg: T.dangerTint,
        title,
        message,
        actions: [{ key: 'ok', label: 'OK', variant: 'primary', onPress: closeDialog }],
      });
    };

    try {
      const offlineRecord = await getDownloadRecord('cbt', course.id);
      const offlinePaper = offlineRecord?.status === 'downloaded' ? offlineRecord.payload : null;
      const isOfflinePaper = Array.isArray(offlinePaper?.questions) && offlinePaper.questions.length > 0;
      const params = new URLSearchParams({ school: course.school, level: course.level, department: course.department, course: course.code, limit: String(qty), shuffle: 'true', ...(difficulty ? { difficulty } : {}) });
      const data = isOfflinePaper ? null : await cbtRequest(`/api/cbt?${params.toString()}`, { signal: controller.signal });
      const localBank = isOfflinePaper && difficulty ? offlinePaper.questions.filter((question) => question.difficulty === difficulty) : offlinePaper?.questions || [];
      const bank = isOfflinePaper ? [...localBank].sort(() => Math.random() - 0.5).slice(0, qty) : data?.questions || [];
      if (token !== loadTokenRef.current) return;

      const picked = bank.map((question) => ({
        id: question.id,
        courseTitle: course.title,
        question: question.prompt,
        options: question.answers,
        containsMath: Boolean(question.containsMath),
        answerContainsMath: Array.isArray(question.answerContainsMath) ? question.answerContainsMath : [],
        math: question.math || {},
        _offlineCorrectIndex: isOfflinePaper ? question.correctIndex : undefined,
        _offlineExplanation: isOfflinePaper ? question.explanation : undefined,
      }));
      if (!picked.length) {
        failWith('close-circle', 'No usable questions', 'This paper has no valid questions right now. Please try another paper.');
        return;
      }

      const allocated = mins * 60;
      if (isOfflinePaper) setActiveCourse({ ...course, offlineSaved: true });
      setQuestions(picked);
      setVisited({ 0: true });
      setTotalTimeAllocated(allocated);
      setTimeLeft(allocated);
      setEndsAt(Date.now() + allocated * 1000);
    } catch (error) {
      if (token !== loadTokenRef.current) return;
      failWith('cloud-offline', 'Could not load the paper', 'Check your internet connection and try again.');
    } finally {
      if (token === loadTokenRef.current) setLoadingQuestions(false);
    }
  }, [T, closeDialog, filters.difficulty]);

  const startFromSetup = () => {
    if (!setupCourseObj || !setupValid) return;
    launchExam(setupCourseObj, qtyNum, minsNum);
  };

  const retake = () => {
    const cfg = lastConfigRef.current;
    if (cfg) launchExam(cfg.course, cfg.qty, cfg.mins, cfg.difficulty);
    else resetAll();
  };

  const resumeSession = () => {
    const snap = resumable;
    if (!snap || snap.endsAt <= Date.now()) {
      setResumable(null);
      AsyncStorage.removeItem(SESSION_KEY).catch(() => {});
      return;
    }
    const course = courses.find((c) => c.id === snap.courseId) || { id: snap.courseId, title: snap.courseTitle };
    submittedRef.current = false;
    lastConfigRef.current = { course, qty: snap.questions.length, mins: Math.round(snap.total / 60) };
    setActiveCourse(course);
    setQuestions(snap.questions);
    setAnswers(snap.answers || {});
    setMarkedForReview(snap.marked || {});
    setVisited(snap.visited || {});
    setCurrentIndex(Math.min(snap.currentIndex || 0, snap.questions.length - 1));
    setTotalTimeAllocated(snap.total);
    setTimeLeft(Math.max(0, Math.ceil((snap.endsAt - Date.now()) / 1000)));
    setEndsAt(snap.endsAt);
    if (snap.username) setUsername(snap.username);
    setReviewFilter('all');
    setLoadingQuestions(false);
    setStage('exam');
  };

  const discardResumable = () => {
    setDialog({
      icon: 'trash',
      iconColor: T.rose,
      iconBg: T.dangerTint,
      title: 'Discard unfinished exam?',
      message: 'Your saved answers for this session will be deleted.',
      actions: [
        { key: 'keep', label: 'Keep it', variant: 'secondary', onPress: closeDialog },
        {
          key: 'discard',
          label: 'Discard',
          variant: 'destructive',
          onPress: () => {
            closeDialog();
            setResumable(null);
            AsyncStorage.removeItem(SESSION_KEY).catch(() => {});
          },
        },
      ],
    });
  };

  // Timer: derive the remaining time from the deadline so it stays correct after the app was backgrounded.
  useEffect(() => {
    if (stage !== 'exam' || !endsAt) return undefined;
    const tick = () => setTimeLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [stage, endsAt]);

  // Auto-submit exactly once, and only for a fully loaded session (fixes instant auto-submit on retake).
  useEffect(() => {
    if (stage !== 'exam' || !endsAt || !questions.length || timeLeft > 0 || submittedRef.current) return;
    finishExam();
    setDialog({
      icon: 'time',
      iconColor: T.indigo,
      iconBg: T.indigoTint,
      title: "Time's up",
      message: 'Your test paper was submitted automatically.',
      actions: [{ key: 'ok', label: 'View results', variant: 'primary', onPress: closeDialog }],
    });
  }, [timeLeft, stage, endsAt, questions.length, finishExam, T, closeDialog]);

  const warnAt = Math.min(300, Math.round(totalTimeAllocated * 0.2));
  const criticalAt = Math.min(60, Math.round(totalTimeAllocated * 0.1));
  const timerState = timeLeft <= criticalAt ? 'critical' : timeLeft <= warnAt ? 'warn' : 'normal';

  useEffect(() => {
    if (stage !== 'exam' || !endsAt || !totalTimeAllocated) return;
    if (timeLeft === warnAt || timeLeft === criticalAt) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    }
  }, [timeLeft]); // eslint-disable-line react-hooks/exhaustive-deps

  // Autosave so an app kill or crash never loses an exam in progress.
  useEffect(() => {
    if (stage !== 'exam' || !endsAt || !questions.length) return undefined;
    const timer = setTimeout(() => {
      if (submittedRef.current) return;
      AsyncStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          courseId: activeCourse?.id,
          courseTitle: activeCourse?.title,
          questions,
          answers,
          marked: markedForReview,
          visited,
          currentIndex,
          endsAt,
          total: totalTimeAllocated,
          username,
        })
      ).catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [stage, endsAt, questions, answers, markedForReview, visited, currentIndex, activeCourse, totalTimeAllocated, username]);

  /* ------------------------------- Exam actions ----------------------------- */

  const goToQuestion = useCallback((index) => {
    setCurrentIndex(index);
    setVisited((prev) => (prev[index] ? prev : { ...prev, [index]: true }));
    setShowPalette(false);
    examScrollRef.current?.scrollTo?.({ y: 0, animated: false });
  }, []);

  const selectOption = (optionIndex) => setAnswers((prev) => ({ ...prev, [currentIndex]: optionIndex }));
  const clearAnswer = () =>
    setAnswers((prev) => {
      const next = { ...prev };
      delete next[currentIndex];
      return next;
    });
  const toggleMark = () => setMarkedForReview((prev) => ({ ...prev, [currentIndex]: !prev[currentIndex] }));
  const goNext = () => currentIndex < questions.length - 1 && goToQuestion(currentIndex + 1);
  const goBack = () => currentIndex > 0 && goToQuestion(currentIndex - 1);

  const requestSubmit = useCallback(() => {
    const { questions: qs, answers: ans } = live.current;
    const unanswered = qs.length - Object.keys(ans).length;
    setDialog({
      icon: unanswered > 0 ? 'alert-circle' : 'checkmark-circle',
      iconColor: unanswered > 0 ? T.amber : T.green,
      iconBg: unanswered > 0 ? T.amberTint : T.greenTint,
      title: 'Submit test paper?',
      message:
        unanswered > 0
          ? `You still have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. Submit anyway?`
          : 'You have answered every question. Submit your paper now?',
      actions: [
        { key: 'continue', label: 'Keep working', variant: 'secondary', onPress: closeDialog },
        { key: 'submit', label: 'Yes, submit', variant: 'primary', onPress: () => { closeDialog(); finishExam(); } },
      ],
    });
  }, [T, closeDialog, finishExam]);

  const confirmExitExam = useCallback(() => {
    setDialog({
      icon: 'warning',
      iconColor: T.amber,
      iconBg: T.amberTint,
      title: 'Leave this exam?',
      message: 'Submit your answers for grading, or discard the session. The clock keeps running if you resume later.',
      actions: [
        { key: 'resume', label: 'Resume exam', variant: 'secondary', onPress: closeDialog },
        { key: 'submit', label: 'Submit and exit', variant: 'primary', onPress: () => { closeDialog(); finishExam(); } },
        { key: 'discard', label: 'Discard session', variant: 'destructive', onPress: () => { closeDialog(); finishExam({ abandoned: true }); } },
      ],
    });
  }, [T, closeDialog, finishExam]);

  live.current.confirmExit = confirmExitExam;

  const confirmClearHistory = () => {
    setDialog({
      icon: 'trash',
      iconColor: T.rose,
      iconBg: T.dangerTint,
      title: 'Clear test history?',
      message: 'All saved attempts and best scores will be removed from this device.',
      actions: [
        { key: 'cancel', label: 'Cancel', variant: 'secondary', onPress: closeDialog },
        {
          key: 'clear',
          label: 'Clear history',
          variant: 'destructive',
          onPress: () => {
            closeDialog();
            setHistory([]);
            AsyncStorage.removeItem(HISTORY_KEY).catch(() => {});
          },
        },
      ],
    });
  };

  // Hardware back: close overlays first, then step back through the flow.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        const cur = live.current;
        if (cur.dialog) {
          setDialog(null);
          return true;
        }
        if (cur.showCalc) {
          setShowCalc(false);
          return true;
        }
        switch (cur.stage) {
          case 'exam':
            if (cur.loadingQuestions) cancelLoading();
            else cur.confirmExit();
            return true;
          case 'results':
            resetAll();
            return true;
          case 'instructions':
            setStage('setup');
            return true;
          case 'setup':
          case 'history':
            setStage('browse');
            return true;
          default:
            return false;
        }
      });
      return () => sub.remove();
    }, [cancelLoading, resetAll])
  );

  /* ------------------------------- Calculator ------------------------------- */

  const handleCalcPress = (key) => {
    setCalc((prev) => {
      if (key === 'C') return { expr: '', result: null, justEvaluated: false };
      if (key === '⌫') return prev.justEvaluated ? { expr: '', result: null, justEvaluated: false } : { ...prev, expr: prev.expr.slice(0, -1) };
      if (key === '=') {
        if (!prev.expr) return prev;
        try {
          return { expr: prev.expr, result: formatNumber(evaluateExpression(prev.expr)), justEvaluated: true };
        } catch (e) {
          return { ...prev, result: 'Error', justEvaluated: true };
        }
      }
      const isOp = CALC_OPS.test(key) || key === '%';
      if (prev.justEvaluated) {
        const base = prev.result && prev.result !== 'Error' ? prev.result : '';
        return { expr: isOp && base ? base + key : key, result: null, justEvaluated: false };
      }
      if (prev.expr.length >= 40) return prev;
      const last = prev.expr.slice(-1);
      if (CALC_OPS.test(key) && CALC_OPS.test(last)) {
        // replace a trailing operator instead of stacking them (allow "×-" for negatives)
        if (key === '-' && /[×÷]/.test(last)) return { ...prev, expr: prev.expr + key };
        return { ...prev, expr: prev.expr.slice(0, -1) + key };
      }
      return { ...prev, expr: prev.expr + key };
    });
  };

  const calcPreview = useMemo(() => {
    if (calc.justEvaluated || !calc.expr) return null;
    try {
      return formatNumber(evaluateExpression(calc.expr));
    } catch (e) {
      return null;
    }
  }, [calc]);

  /* -------------------------------- Rendering ------------------------------- */

  const dialogModal = <ConfirmDialogModal dialog={dialog} onClose={closeDialog} T={T} s={s} />;
  const bottomPad = Math.max(insets.bottom, 12) + 24;

  if (loading) {
    return (
      <>
        <ScreenShell showBack title="CBT Practice" onBack={() => router.back()} scrollable={false}>
          <View style={s.center}>
            <PageLoader label="Loading question banks…" />
          </View>
        </ScreenShell>
        {dialogModal}
      </>
    );
  }

  if (loadError) {
    return (
      <>
        <ScreenShell showBack title="CBT Practice" onBack={() => router.back()} scrollable={false}>
          <View style={s.center}>
            <Ionicons name="cloud-offline-outline" size={60} color={T.rose} />
            <Text style={s.centerTitle}>Can't reach the server</Text>
            <Text style={s.centerText}>We couldn't load the question banks. Check your connection and try again.</Text>
            <TouchableOpacity onPress={loadCourses} style={[s.primaryBtn, { marginTop: 24, paddingHorizontal: 28 }]} accessibilityRole="button">
              <Ionicons name="refresh" size={18} color={T.white} />
              <Text style={s.primaryBtnText}>Try again</Text>
            </TouchableOpacity>
          </View>
        </ScreenShell>
        {dialogModal}
      </>
    );
  }

  /* -------------------------------- History -------------------------------- */

  if (stage === 'history') {
    return (
      <>
        <ScreenShell showBack title="Test history" onBack={() => setStage('browse')} scrollable={false}>
          <ScrollView style={s.flex} contentContainerStyle={[s.screenPad, { paddingBottom: bottomPad }]} showsVerticalScrollIndicator={false}>
            {history.length === 0 ? (
              <View style={s.emptyWrap}>
                <Ionicons name="documents-outline" size={56} color={T.slate} />
                <Text style={s.emptyText}>No attempts yet.{'\n'}Finish a mock exam and it will show up here.</Text>
              </View>
            ) : (
              <>
                {history.map((item) => {
                  const pct = pctOf(item.score, item.totalQuestions);
                  const pass = pct >= PASS_MARK;
                  return (
                    <View key={item.id || item.date} style={s.historyItem}>
                      <View style={{ flex: 1, paddingRight: 12 }}>
                        <Text style={s.historyTitle} numberOfLines={1}>{item.courseTitle}</Text>
                        <Text style={s.historyMeta}>
                          {new Date(item.date).toLocaleDateString()} · {formatClock(item.timeTaken)} · {item.candidate || 'Candidate'}
                        </Text>
                      </View>
                      <View style={s.historyScore}>
                        <Text style={[s.historyScoreValue, { color: pass ? T.green : T.rose }]}>
                          {item.score}/{item.totalQuestions}
                        </Text>
                        <Text style={s.historyScorePct}>{pct}%</Text>
                      </View>
                    </View>
                  );
                })}
                <TouchableOpacity onPress={confirmClearHistory} style={s.clearHistoryBtn} accessibilityRole="button">
                  <Ionicons name="trash-outline" size={16} color={T.rose} />
                  <Text style={s.clearHistoryText}>Clear history</Text>
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
        </ScreenShell>
        {dialogModal}
      </>
    );
  }

  /* --------------------------------- Browse -------------------------------- */

  if (stage === 'browse') {
    const resumeAnswered = resumable ? Object.keys(resumable.answers || {}).length : 0;
    const header = (
      <View>
        {customTopNode}
        <View style={s.hero}>
          <View style={s.heroTop}>
            <View style={{ flex: 1 }}>
              <Text style={s.heroEyebrow}>Mock exam practice</Text>
              <Text style={s.heroTitle}>Ready to practise?</Text>
              <Text style={s.heroSub}>Timed papers, an on-screen calculator and full answer explanations.</Text>
            </View>
            <TouchableOpacity onPress={() => setStage('history')} style={s.heroIconBtn} accessibilityRole="button" accessibilityLabel="View test history">
              <Ionicons name="time-outline" size={22} color={T.white} />
            </TouchableOpacity>
          </View>
          <View style={s.heroStats}>
            <View style={s.heroStat}>
              <Text style={s.heroStatValue}>{courses.length}</Text>
              <Text style={s.heroStatLabel}>Papers</Text>
            </View>
            <View style={s.heroStat}>
              <Text style={s.heroStatValue}>{historyStats.attempts}</Text>
              <Text style={s.heroStatLabel}>Attempts</Text>
            </View>
            <View style={s.heroStat}>
              <Text style={s.heroStatValue}>{historyStats.attempts ? `${historyStats.average}%` : '–'}</Text>
              <Text style={s.heroStatLabel}>Average</Text>
            </View>
          </View>
        </View>

        {resumable ? (
          <View style={s.resumeCard}>
            <View style={s.resumeTop}>
              <View style={s.resumeIcon}>
                <Ionicons name="play" size={18} color={T.white} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.resumeTitle} numberOfLines={1}>Resume {resumable.courseTitle}</Text>
                <Text style={s.resumeMeta}>
                  {resumeAnswered}/{resumable.questions.length} answered · {formatClock(Math.ceil((resumable.endsAt - Date.now()) / 1000))} left
                </Text>
              </View>
            </View>
            <View style={s.resumeActions}>
              <TouchableOpacity onPress={discardResumable} style={[s.resumeBtn, { backgroundColor: T.chip }]} accessibilityRole="button">
                <Text style={s.secondaryBtnText}>Discard</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={resumeSession} style={[s.resumeBtn, { backgroundColor: T.indigo }]} accessibilityRole="button">
                <Text style={[s.primaryBtnText, { fontSize: 14 }]}>Resume exam</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {offline ? (
          <View style={s.banner}>
            <Ionicons name="cloud-offline-outline" size={18} color={T.amber} />
            <Text style={s.bannerText}>You're offline. Showing saved papers; starting an exam needs a connection.</Text>
            <TouchableOpacity onPress={loadCourses} accessibilityRole="button" accessibilityLabel="Retry connection">
              <Ionicons name="refresh" size={18} color={T.indigo} />
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={s.searchBox}>
          <Ionicons name="search" size={19} color={T.textMuted} />
          <TextInput
            style={s.searchInput}
            placeholder="Search subject or course code"
            placeholderTextColor={T.textMuted}
            value={searchTerm}
            onChangeText={setSearchTerm}
            autoCorrect={false}
            returnKeyType="search"
          />
          {searchTerm ? (
            <TouchableOpacity onPress={() => setSearchTerm('')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={T.textMuted} />
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={() => { setActiveFilterDropdown(null); setShowFilters((value) => !value); }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Toggle CBT filters"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
          >
            <Ionicons name="options-outline" size={21} color={Object.values(filters).some(Boolean) ? T.indigo : T.textMuted} />
            {Object.values(filters).filter(Boolean).length > 0 ? <View style={s.filterCountPill}><Text style={s.filterCountText}>{Object.values(filters).filter(Boolean).length}</Text></View> : null}
          </TouchableOpacity>
        </View>

        <Text style={s.sectionLabel}>Available papers ({filteredCourses.length})</Text>
      </View>
    );

    return (
      <>
        <ScreenShell showBack={!isEmbedded} title={isEmbedded ? "Resources" : "Mock CBT"} onBack={() => !isEmbedded && router.back()} scrollable={false}>
          <FlatList
            data={filteredCourses}
            keyExtractor={(c) => String(c.id)}
            ListHeaderComponent={header}
            ListEmptyComponent={
              <View style={s.emptyWrap}>
                <Ionicons name="search-outline" size={48} color={T.slate} />
                <Text style={s.emptyText}>{searchTerm ? `No papers match "${searchTerm}".` : 'No papers available yet.'}</Text>
              </View>
            }
            renderItem={({ item }) => (
              <CourseCard
                course={item}
                best={bestByCourse[item.id] ?? bestByCourse[item.title]}
                onPress={beginSetup}
                onToggleSaved={toggleSavedCourse}
                onDownload={openOfflineSave}
                saved={savedCourseIds.has(String(item.id))}
                downloaded={downloadedCourseIds.has(String(item.id))}
                saving={savingCourseId === String(item.id)}
                savingOffline={savingOfflineCourseId === String(item.id)}
                s={s}
                T={T}
              />
            )}
            contentContainerStyle={[s.screenPad, { paddingBottom: bottomPad }]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          />
        </ScreenShell>
        <Modal visible={showFilters} transparent animationType="slide" onRequestClose={() => { setActiveFilterDropdown(null); setShowFilters(false); }}>
          <Pressable style={s.filterModalBackdrop} onPress={() => { setActiveFilterDropdown(null); setShowFilters(false); }}>
            <Pressable style={s.filterModal} onPress={() => {}}>
              <View style={s.filterModalHead}>
                <View style={{ flex: 1 }}>
                  <Text style={s.filterModalEyebrow}>Refine your search</Text>
                  <Text style={s.filterModalTitle}>Filter CBT papers</Text>
                  <Text style={s.filterModalSub}>Choose an option from any dropdown.</Text>
                </View>
                <TouchableOpacity onPress={() => { setFilters({ school: '', level: '', department: '', difficulty: '' }); setActiveFilterDropdown(null); }}><Text style={s.filterClear}>Reset</Text></TouchableOpacity>
              </View>
              <ScrollView showsVerticalScrollIndicator={false}>
                {[
                  ['school', 'University', filterOptions.schools], ['level', 'Level', filterOptions.levels],
                  ['department', 'Department', filterOptions.departments], ['difficulty', 'Difficulty', ['Easy', 'Medium', 'Hard']],
                ].map(([key, label, options]) => (
                  <View key={key} style={s.filterGroup}>
                    <Text style={s.filterLabel}>{label}</Text>
                    <TouchableOpacity
                      style={[s.filterDropdown, filters[key] && s.filterDropdownActive]}
                      onPress={() => setActiveFilterDropdown((current) => current === key ? null : key)}
                      accessibilityRole="button"
                      accessibilityLabel={`Select ${label}`}
                    >
                      <Text numberOfLines={1} style={[s.filterDropdownText, !filters[key] && s.filterDropdownPlaceholder]}>{filters[key] || `All ${label.toLowerCase()}s`}</Text>
                      <Ionicons name={activeFilterDropdown === key ? 'chevron-up' : 'chevron-down'} size={18} color={filters[key] ? T.indigo : T.textMuted} />
                    </TouchableOpacity>
                    {activeFilterDropdown === key ? (
                      <View style={s.filterDropdownMenu}>
                        <ScrollView nestedScrollEnabled showsVerticalScrollIndicator={false}>
                          {['', ...options].map((option) => (
                            <TouchableOpacity
                              key={option || 'all'}
                              onPress={() => {
                                setFilters((current) => ({ ...current, [key]: option, ...(key === 'school' ? { level: '', department: '' } : {}), ...(key === 'level' ? { department: '' } : {}) }));
                                setActiveFilterDropdown(null);
                              }}
                              style={[s.filterDropdownOption, filters[key] === option && s.filterDropdownOptionActive]}
                            >
                              <Text style={[s.filterDropdownOptionText, filters[key] === option && s.filterDropdownOptionTextActive]}>{option || `All ${label.toLowerCase()}s`}</Text>
                              {filters[key] === option ? <Ionicons name="checkmark-circle" size={18} color={T.indigo} /> : null}
                            </TouchableOpacity>
                          ))}
                        </ScrollView>
                      </View>
                    ) : null}
                  </View>
                ))}
                <TouchableOpacity style={[s.primaryBtn, { marginTop: 6 }]} onPress={() => { setActiveFilterDropdown(null); setShowFilters(false); }}><Ionicons name="checkmark" size={18} color={T.white} /><Text style={s.primaryBtnText}>Show {filteredCourses.length} papers</Text></TouchableOpacity>
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>
        <Modal
          visible={Boolean(offlineSaveCourse)}
          transparent
          animationType="fade"
          onRequestClose={() => setOfflineSaveCourse(null)}
          statusBarTranslucent
        >
          <Pressable style={s.dialogBackdrop} onPress={() => setOfflineSaveCourse(null)}>
            <Pressable onPress={() => {}} style={{ width: '90%', maxWidth: 380, backgroundColor: T.card, borderRadius: 24, padding: 22 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
                <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: T.greenTint, alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
                  <Ionicons name="cloud-download-outline" size={22} color={T.green} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.dialogTitle}>Save questions offline</Text>
                  <Text style={s.dialogMessage} numberOfLines={1}>{offlineSaveCourse?.code || offlineSaveCourse?.title}</Text>
                </View>
              </View>
              <Text style={[s.dialogMessage, { marginBottom: 14 }]}>Choose how many random questions to keep on your device. You can change this later.</Text>
              <Text style={s.fieldLabel}>Number of questions</Text>
              <TextInput
                style={[s.fieldInput, { marginBottom: 10 }]}
                value={offlineQuestionCount}
                onChangeText={(value) => setOfflineQuestionCount(digitsOnly(value))}
                keyboardType="number-pad"
                selectTextOnFocus
                autoFocus
              />
              <Text style={s.fieldHint}>Available: {offlineSaveCourse?.question_count || 0} questions (maximum 500 offline)</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 20 }}>
                <TouchableOpacity onPress={() => setOfflineSaveCourse(null)} style={[s.dialogBtn, { backgroundColor: T.chip }]}>
                  <Text style={[s.dialogBtnText, { color: T.textSecondary }]}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={confirmOfflineSave}
                  disabled={!offlineSaveCourse || !Number.isInteger(parseInt(offlineQuestionCount, 10)) || parseInt(offlineQuestionCount, 10) < 1 || parseInt(offlineQuestionCount, 10) > Math.min(offlineSaveCourse?.question_count || 0, 500)}
                  style={[s.dialogBtn, { backgroundColor: T.indigo, opacity: (!offlineSaveCourse || parseInt(offlineQuestionCount, 10) < 1 || parseInt(offlineQuestionCount, 10) > Math.min(offlineSaveCourse?.question_count || 0, 500)) ? 0.5 : 1 }]}
                >
                  <Text style={[s.dialogBtnText, { color: T.white }]}>Save</Text>
                </TouchableOpacity>
              </View>
            </Pressable>
          </Pressable>
        </Modal>
        {dialogModal}
      </>
    );
  }

  /* --------------------------------- Setup --------------------------------- */

  if (stage === 'setup') {
    return (
      <>
        <ScreenShell showBack title="Paper setup" onBack={() => setStage('browse')} scrollable={false}>
          <ScrollView style={s.flex} contentContainerStyle={[s.screenPad, { paddingBottom: bottomPad }]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={s.card}>
              <View style={s.setupHeader}>
                <Text style={s.setupEyebrow}>Exam setup</Text>
                <Text style={s.setupTitle}>{setupCourseObj?.title}</Text>
              </View>

              <View style={{ marginBottom: 20 }}>
                <Text style={s.fieldLabel}>Candidate name</Text>
                <TextInput
                  style={s.fieldInput}
                  placeholder="Enter your name"
                  placeholderTextColor={T.textMuted}
                  value={username}
                  onChangeText={setUsername}
                  maxLength={40}
                />
              </View>

              <View style={{ marginBottom: 20 }}>
                <Text style={s.fieldLabel}>Number of questions</Text>
                <TextInput
                  style={[s.fieldInput, qtyError && s.fieldInputError]}
                  keyboardType="number-pad"
                  value={numQuestions}
                  onChangeText={changeQuantity}
                />
                {qtyError ? <Text style={s.fieldError}>{qtyError}</Text> : <Text style={s.fieldHint}>This paper has {maxQuestions} questions.</Text>}
                <View style={s.chipRow}>
                  {qtyPresets.map((n) => (
                    <ChoiceChip key={n} label={n === maxQuestions ? `All (${n})` : String(n)} active={qtyNum === n} onPress={() => changeQuantity(String(n))} s={s} />
                  ))}
                </View>
              </View>

              <View style={{ marginBottom: 20 }}>
                <Text style={s.fieldLabel}>Duration (minutes)</Text>
                <TextInput
                  style={[s.fieldInput, timeError && s.fieldInputError]}
                  keyboardType="number-pad"
                  value={timeLimit}
                  onChangeText={changeTime}
                />
                {timeError ? <Text style={s.fieldError}>{timeError}</Text> : <Text style={s.fieldHint}>Suggested for {qtyNum || 0} questions: {suggestMinutes(qtyNum || 0)} min.</Text>}
                <View style={s.chipRow}>
                  {[10, 15, 30, 45, 60].map((m) => (
                    <ChoiceChip key={m} label={`${m} min`} active={minsNum === m} onPress={() => changeTime(String(m))} s={s} />
                  ))}
                </View>
              </View>

              {setupValid ? (
                <View style={s.summaryBox}>
                  <Ionicons name="information-circle" size={20} color={T.indigo} />
                  <Text style={s.summaryText}>
                    {qtyNum} questions in {minsNum} minutes (about {Math.max(1, Math.round((minsNum * 60) / qtyNum))} seconds each). Pass mark is {PASS_MARK}%.
                  </Text>
                </View>
              ) : null}

              <TouchableOpacity
                onPress={() => { setAgreed(false); setStage('instructions'); }}
                disabled={!setupValid}
                style={[s.primaryBtn, !setupValid && s.btnDisabled]}
                accessibilityRole="button"
                accessibilityState={{ disabled: !setupValid }}
              >
                <Text style={[s.primaryBtnText, !setupValid && s.btnDisabledText]}>Continue</Text>
                <Ionicons name="arrow-forward" size={18} color={setupValid ? T.white : T.textMuted} />
              </TouchableOpacity>
            </View>
          </ScrollView>
        </ScreenShell>
        {dialogModal}
      </>
    );
  }

  /* ------------------------------- Instructions ------------------------------ */

  if (stage === 'instructions') {
    return (
      <>
        <ScreenShell showBack title="Exam rules" onBack={() => setStage('setup')} scrollable={false}>
          <ScrollView style={s.flex} contentContainerStyle={[s.screenPad, { paddingBottom: bottomPad }]} showsVerticalScrollIndicator={false}>
            <View style={s.card}>
              <Text style={[s.setupTitle, { marginBottom: 16 }]}>Before you begin</Text>

              <View style={s.tileRow}>
                <View style={s.tile}>
                  <Text style={s.tileValue}>{qtyNum}</Text>
                  <Text style={s.tileLabel}>Questions</Text>
                </View>
                <View style={s.tile}>
                  <Text style={s.tileValue}>{minsNum}</Text>
                  <Text style={s.tileLabel}>Minutes</Text>
                </View>
                <View style={s.tile}>
                  <Text style={s.tileValue}>{PASS_MARK}%</Text>
                  <Text style={s.tileLabel}>Pass mark</Text>
                </View>
              </View>

              {[
                ['time', 'The timer starts as soon as the paper loads and keeps running if the app is in the background.'],
                ['grid', 'Use the grid button to jump to any question and see which are answered, flagged or skipped.'],
                ['bookmark', 'Flag a question to come back to it. You can clear a response at any time.'],
                ['calculator', 'An on-screen calculator is available in the top toolbar.'],
                ['save', 'Your progress is saved automatically, so you can resume if the app closes.'],
              ].map(([icon, text]) => (
                <View key={icon} style={s.ruleRow}>
                  <Ionicons name={icon} size={20} color={T.indigo} />
                  <Text style={s.ruleText}>{text}</Text>
                </View>
              ))}

              <TouchableOpacity
                onPress={() => setAgreed((v) => !v)}
                style={s.agreeBox}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: agreed }}
              >
                <View style={[s.checkbox, agreed && s.checkboxOn]}>
                  {agreed ? <Ionicons name="checkmark" size={16} color={T.white} /> : null}
                </View>
                <Text style={s.agreeText}>I'm ready to start this mock exam.</Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={startFromSetup}
                disabled={!agreed}
                style={[s.primaryBtn, !agreed && s.btnDisabled]}
                accessibilityRole="button"
                accessibilityState={{ disabled: !agreed }}
              >
                <Ionicons name="rocket" size={18} color={agreed ? T.white : T.textMuted} />
                <Text style={[s.primaryBtnText, !agreed && s.btnDisabledText]}>Start exam</Text>
              </TouchableOpacity>
            </View>
          </ScrollView>
        </ScreenShell>
        {dialogModal}
      </>
    );
  }

  /* ---------------------------------- Exam --------------------------------- */

  if (stage === 'exam') {
    if (loadingQuestions || !questions.length) {
      return (
        <>
          <ScreenShell showBack title="Preparing exam" onBack={cancelLoading} scrollable={false}>
            <View style={s.center}>
              <PageLoader label="Preparing your paper…" />
              <TouchableOpacity onPress={cancelLoading} style={[s.secondaryBtn, { marginTop: 28, paddingHorizontal: 28 }]} accessibilityRole="button">
                <Text style={s.secondaryBtnText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </ScreenShell>
          {dialogModal}
        </>
      );
    }

    const currentQ = questions[currentIndex];
    const isMarked = Boolean(markedForReview[currentIndex]);
    const selected = answers[currentIndex];
    const baseFont = 16 + FONT_LEVELS[fontLevel];
    const isLast = currentIndex === questions.length - 1;
    const answeredPct = (Object.keys(answers).length / questions.length) * 100;
    const fontLabel = FONT_LEVELS[fontLevel] === 0 ? 'A' : FONT_LEVELS[fontLevel] < 0 ? 'A−' : `A${'+'.repeat(FONT_LEVELS[fontLevel] / 2)}`;

    return (
      <>
        <ScreenShell showBack title={activeCourse?.title || 'CBT exam'} onBack={confirmExitExam} scrollable={false}>
          <View style={[s.flex, { backgroundColor: T.bg }]}>
            <View style={s.terminalBar}>
              <View style={s.termUser}>
                <View style={s.termAvatar}>
                  <Ionicons name="person" size={18} color={T.white} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={s.termName} numberOfLines={1}>{displayName}</Text>
                  <Text style={s.termSub} numberOfLines={1}>{activeCourse?.title}</Text>
                </View>
              </View>
              <View style={s.toolRow}>
                <TouchableOpacity onPress={() => setShowCalc((v) => !v)} style={[s.toolBtn, showCalc && s.toolBtnOn]} accessibilityRole="button" accessibilityLabel="Toggle calculator">
                  <Ionicons name="calculator" size={18} color={T.white} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setFontLevel((l) => (l + 1) % FONT_LEVELS.length)} style={s.toolBtn} accessibilityRole="button" accessibilityLabel="Change text size">
                  <Text style={s.toolBtnText}>{fontLabel}</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setShowPalette(true)} style={[s.toolBtn, s.toolBtnOn]} accessibilityRole="button" accessibilityLabel="Open question navigator">
                  <Ionicons name="grid" size={15} color={T.white} />
                  <Text style={s.toolBtnText}>{currentIndex + 1}/{questions.length}</Text>
                </TouchableOpacity>
              </View>
            </View>

            <View style={[s.timerBar, timerState === 'warn' && s.timerWarn, timerState === 'critical' && s.timerCritical]} accessibilityLiveRegion="polite">
              <Text style={s.timerLabel}>{timerState === 'normal' ? 'Time remaining' : 'Time is running out'}</Text>
              <View style={s.timerValueRow}>
                <Ionicons name="time-outline" size={16} color={T.white} />
                <Text style={s.timerValue} accessibilityLabel={`${formatClock(timeLeft)} remaining`}>{formatClock(timeLeft)}</Text>
              </View>
            </View>
            <View style={s.progressTrack}>
              <View style={[s.progressFill, { width: `${answeredPct}%` }]} />
            </View>

            <View style={s.flex}>
              <ScrollView ref={examScrollRef} style={s.flex} contentContainerStyle={s.qScroll} showsVerticalScrollIndicator={false}>
                <View style={s.qCard}>
                  <View style={s.qHeader}>
                    <Text style={s.qLabel}>Question {currentIndex + 1} of {questions.length}</Text>
                    {isMarked ? (
                      <View style={s.flagPill}>
                        <Ionicons name="bookmark" size={12} color={T.amber} />
                        <Text style={s.flagPillText}>Flagged</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[s.qText, currentQ.containsMath && s.mathQuestion, { fontSize: baseFont, lineHeight: baseFont * 1.5 }]}>{currentQ.question}</Text>
                  {currentQ.math?.promptDisplay ? (
                    <FormulaBlock expression={currentQ.math.promptDisplay} styles={s} />
                  ) : null}
                </View>

                <View style={s.optionsWrap}>
                  {currentQ.options.map((opt, idx) => {
                    const on = selected === idx;
                    return (
                      <TouchableOpacity
                        key={idx}
                        activeOpacity={0.85}
                        onPress={() => selectOption(idx)}
                        style={[s.option, on && s.optionOn]}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: on }}
                        accessibilityLabel={`Option ${LETTERS[idx]}: ${opt}`}
                      >
                        <View style={[s.optionLetter, on && s.optionLetterOn]}>
                          <Text style={[s.optionLetterText, on && { color: T.white }]}>{LETTERS[idx]}</Text>
                        </View>
                        <Text style={[s.optionText, currentQ.answerContainsMath?.[idx] && s.mathOption, { fontSize: baseFont - 1 }, on && { color: T.indigo }]}>{currentQ.answerContainsMath?.[idx] ? formatNativeMath(opt) : opt}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                {selected !== undefined ? (
                  <TouchableOpacity onPress={clearAnswer} style={s.clearBtn} accessibilityRole="button">
                    <Ionicons name="close-circle-outline" size={16} color={T.textMuted} />
                    <Text style={s.clearText}>Clear response</Text>
                  </TouchableOpacity>
                ) : null}
              </ScrollView>

              {showCalc ? (
                <View style={s.calc}>
                  <View style={s.calcHead}>
                    <Text style={s.calcTitle}>Calculator</Text>
                    <TouchableOpacity onPress={() => setShowCalc(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close calculator">
                      <Ionicons name="close" size={18} color={T.terminalMuted} />
                    </TouchableOpacity>
                  </View>
                  <View style={s.calcScreen}>
                    <Text style={s.calcExpr} numberOfLines={1}>{calc.expr || ' '}</Text>
                    <Text style={s.calcResult} numberOfLines={1} adjustsFontSizeToFit>
                      {calc.result ?? calcPreview ?? (calc.expr ? '' : '0')}
                    </Text>
                  </View>
                  {CALC_ROWS.map((row, r) => (
                    <View key={r} style={s.calcRow}>
                      {row.map((k) => (
                        <TouchableOpacity
                          key={k}
                          onPress={() => handleCalcPress(k)}
                          style={[s.calcKey, (CALC_OPS.test(k) || k === 'C' || k === '⌫') && s.calcKeyOp]}
                          accessibilityRole="button"
                          accessibilityLabel={`Calculator ${k}`}
                        >
                          <Text style={s.calcKeyText}>{k === '-' ? '−' : k}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  ))}
                  <TouchableOpacity onPress={() => handleCalcPress('=')} style={s.calcEquals} accessibilityRole="button" accessibilityLabel="Calculate">
                    <Text style={s.calcKeyText}>=</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>

            <View style={[s.dock, { paddingBottom: Math.max(insets.bottom, 12) }]}>
              <TouchableOpacity
                onPress={goBack}
                disabled={currentIndex === 0}
                style={[s.dockBtn, { backgroundColor: T.chip, opacity: currentIndex === 0 ? 0.35 : 1 }]}
                accessibilityRole="button"
                accessibilityLabel="Previous question"
                accessibilityState={{ disabled: currentIndex === 0 }}
              >
                <Ionicons name="chevron-back" size={18} color={T.indigo} />
                <Text style={[s.dockText, { color: T.textSecondary }]}>Prev</Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={toggleMark}
                style={[s.dockBtn, { flex: 1, backgroundColor: isMarked ? T.amber : T.input, borderWidth: 1, borderColor: isMarked ? T.amber : T.border }]}
                accessibilityRole="button"
                accessibilityLabel={isMarked ? 'Remove flag' : 'Flag for review'}
              >
                <Ionicons name={isMarked ? 'bookmark' : 'bookmark-outline'} size={17} color={isMarked ? T.white : T.textMuted} />
                <Text style={[s.dockText, { color: isMarked ? T.white : T.textSecondary }]}>{isMarked ? 'Flagged' : 'Flag'}</Text>
              </TouchableOpacity>

              {isLast ? (
                <TouchableOpacity onPress={requestSubmit} style={[s.dockBtn, { backgroundColor: T.green, paddingHorizontal: 20 }]} accessibilityRole="button" accessibilityLabel="Submit exam">
                  <Text style={[s.dockText, { color: T.white }]}>Submit</Text>
                  <Ionicons name="checkmark-done" size={18} color={T.white} />
                </TouchableOpacity>
              ) : (
                <TouchableOpacity onPress={goNext} style={[s.dockBtn, { backgroundColor: T.indigo, paddingHorizontal: 20 }]} accessibilityRole="button" accessibilityLabel="Next question">
                  <Text style={[s.dockText, { color: T.white }]}>Next</Text>
                  <Ionicons name="chevron-forward" size={18} color={T.white} />
                </TouchableOpacity>
              )}
            </View>
          </View>
        </ScreenShell>

        <Modal visible={showPalette} animationType="slide" transparent onRequestClose={() => setShowPalette(false)}>
          <View style={s.sheetBackdrop}>
            <Pressable style={s.flex} onPress={() => setShowPalette(false)} />
            <View style={[s.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
              <View style={s.sheetHandle} />
              <View style={s.sheetHead}>
                <Text style={s.sheetTitle}>Question navigator</Text>
                <TouchableOpacity onPress={() => setShowPalette(false)} style={s.sheetClose} accessibilityRole="button" accessibilityLabel="Close navigator">
                  <Ionicons name="close" size={20} color={T.textMuted} />
                </TouchableOpacity>
              </View>

              <View style={s.countRow}>
                <View style={[s.countBox, { backgroundColor: T.greenTint }]}>
                  <Text style={[s.countValue, { color: T.green }]}>{paletteCounts.answered}</Text>
                  <Text style={[s.countLabel, { color: T.green }]}>Answered</Text>
                </View>
                <View style={[s.countBox, { backgroundColor: T.dangerTint }]}>
                  <Text style={[s.countValue, { color: T.rose }]}>{paletteCounts.remaining}</Text>
                  <Text style={[s.countLabel, { color: T.rose }]}>Remaining</Text>
                </View>
                <View style={[s.countBox, { backgroundColor: T.amberTint }]}>
                  <Text style={[s.countValue, { color: T.amber }]}>{paletteCounts.flagged}</Text>
                  <Text style={[s.countLabel, { color: T.amber }]}>Flagged</Text>
                </View>
              </View>

              <ScrollView showsVerticalScrollIndicator={false}>
                <View style={s.gridWrap}>
                  {questions.map((_, idx) => {
                    const st = statusFor(idx);
                    return (
                      <TouchableOpacity
                        key={idx}
                        onPress={() => goToQuestion(idx)}
                        style={[s.gridCell, { backgroundColor: statusMeta[st].bg }, idx === currentIndex && s.gridCellCurrent]}
                        accessibilityRole="button"
                        accessibilityLabel={`Question ${idx + 1}, ${statusMeta[st].label}`}
                      >
                        <Text style={s.gridText}>{idx + 1}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>

                <View style={s.legend}>
                  {Object.values(statusMeta).map((meta) => (
                    <View key={meta.label} style={s.legendItem}>
                      <View style={[s.legendDot, { backgroundColor: meta.bg }]} />
                      <Text style={s.legendText}>{meta.label}</Text>
                    </View>
                  ))}
                </View>

                <TouchableOpacity
                  onPress={() => {
                    setShowPalette(false);
                    // let the sheet finish closing before the dialog opens (avoids iOS stacked-modal glitches)
                    setTimeout(requestSubmit, 320);
                  }}
                  style={s.primaryBtn}
                  accessibilityRole="button"
                >
                  <Ionicons name="checkmark-done" size={18} color={T.white} />
                  <Text style={s.primaryBtnText}>Submit paper</Text>
                </TouchableOpacity>
              </ScrollView>
            </View>
          </View>
        </Modal>
        {dialogModal}
      </>
    );
  }

  /* --------------------------------- Results -------------------------------- */

  if (stage === 'results') {
    const tone = isPass ? T.green : T.rose;
    const grade =
      percent >= 70 ? 'Excellent work. You are well prepared.' : isPass ? 'You passed. Review the misses to push higher.' : 'Not there yet. Review the explanations below and try again.';
    const filters = [
      ['all', 'All'],
      ['correct', 'Correct'],
      ['incorrect', 'Incorrect'],
      ['skipped', 'Skipped'],
      ['marked', 'Flagged'],
    ];

    return (
      <>
        <ScreenShell showBack title="Results" onBack={resetAll} scrollable={false}>
          <ScrollView style={s.flex} contentContainerStyle={[s.screenPad, { paddingBottom: bottomPad }]} showsVerticalScrollIndicator={false}>
            <View style={s.resultCard}>
              <View style={[s.ring, { borderColor: tone }]}>
                <Text style={[s.ringValue, { color: tone }]}>{percent}%</Text>
              </View>
              <Text style={s.resultName}>{displayName}</Text>
              <Text style={s.resultScore}>{score} of {questions.length} correct</Text>
              <Text style={s.resultGrade}>{grade}</Text>
              <View style={s.resultSharePrompt}>
                <Ionicons name="school-outline" size={19} color={T.indigo} />
                <Text style={s.resultSharePromptText}>How ready are you for your exam? Practice a paper and find out.</Text>
              </View>

              <View style={s.statRow}>
                <View style={[s.statTile, { backgroundColor: T.greenTint }]}>
                  <Text style={[s.statValue, { color: T.green }]}>{stats.correct}</Text>
                  <Text style={[s.statLabel, { color: T.green }]}>Correct</Text>
                </View>
                <View style={[s.statTile, { backgroundColor: T.dangerTint }]}>
                  <Text style={[s.statValue, { color: T.rose }]}>{stats.wrong}</Text>
                  <Text style={[s.statLabel, { color: T.rose }]}>Incorrect</Text>
                </View>
                <View style={[s.statTile, { backgroundColor: T.chip }]}>
                  <Text style={[s.statValue, { color: T.textSecondary }]}>{stats.skipped}</Text>
                  <Text style={[s.statLabel, { color: T.textSecondary }]}>Skipped</Text>
                </View>
              </View>

              <View style={s.timeRow}>
                <Ionicons name="time-outline" size={16} color={T.textMuted} />
                <Text style={s.timeText}>Time spent {formatClock(timeSpent)}</Text>
              </View>

              <View style={s.resultActions}>
                <TouchableOpacity onPress={retake} style={[s.secondaryBtn, { flex: 1 }]} accessibilityRole="button">
                  <Ionicons name="refresh" size={16} color={T.textSecondary} />
                  <Text style={s.secondaryBtnText}>Retake</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={resetAll} style={[s.primaryBtn, { flex: 1 }]} accessibilityRole="button">
                  <Ionicons name="albums" size={16} color={T.white} />
                  <Text style={[s.primaryBtnText, { fontSize: 14 }]}>All papers</Text>
                </TouchableOpacity>
              </View>
              <TouchableOpacity onPress={openResultShare} style={s.resultShareButton} accessibilityRole="button" accessibilityLabel="Share CBT result">
                <Ionicons name="share-social-outline" size={18} color={T.white} />
                <Text style={s.resultShareButtonText}>Share result card</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => router.navigate('/')} style={{ paddingTop: 16 }} accessibilityRole="button">
                <Text style={[s.clearText, { color: T.textMuted }]}>Exit to home</Text>
              </TouchableOpacity>
            </View>

            <Text style={s.reviewTitle}>Review and explanations</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16, flexGrow: 0 }} contentContainerStyle={s.filterRow}>
              {filters.map(([key, label]) => {
                const on = reviewFilter === key;
                return (
                  <TouchableOpacity
                    key={key}
                    onPress={() => setReviewFilter(key)}
                    style={[s.filterChip, on && s.filterChipOn]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[s.filterText, on && s.filterTextOn]}>{label} ({reviewCounts[key]})</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            {filteredReviewList.length === 0 ? (
              <View style={s.emptyWrap}>
                <Ionicons name="checkmark-done-circle-outline" size={44} color={T.slate} />
                <Text style={s.emptyText}>Nothing in this category.</Text>
              </View>
            ) : null}

            {filteredReviewList.map((r) => {
              const badge = r.isSkipped
                ? { label: 'Skipped', color: T.textMuted, bg: T.chip, border: T.border }
                : r.isCorrect
                  ? { label: 'Correct', color: T.green, bg: T.greenTint, border: T.green }
                  : { label: 'Incorrect', color: T.rose, bg: T.dangerTint, border: T.rose };
              return (
                <View key={r.q.id} style={s.reviewCard}>
                  <View style={s.reviewHead}>
                    <Text style={s.reviewQNum}>Question {r.idx + 1}</Text>
                    <View style={[s.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                      <Text style={[s.badgeText, { color: badge.color }]}>{badge.label}</Text>
                    </View>
                  </View>
                  <Text style={s.reviewQuestion}>{r.q.question}</Text>

                  {r.q.options.map((opt, i) => {
                    const isRight = i === r.correctIndex;
                    const wrongPick = i === r.selected && !isRight;
                    return (
                      <View
                        key={i}
                        style={[s.reviewOpt, isRight && s.reviewOptCorrect, wrongPick && s.reviewOptWrong]}
                        accessibilityLabel={`Option ${LETTERS[i]}: ${opt}${isRight ? ', correct answer' : ''}${wrongPick ? ', your answer' : ''}`}
                      >
                        <View style={[s.reviewLetter, isRight && { backgroundColor: T.green }, wrongPick && { backgroundColor: T.rose }]}>
                          <Text style={[s.reviewLetterText, (isRight || wrongPick) && { color: T.white }]}>{LETTERS[i]}</Text>
                        </View>
                        <Text style={s.reviewOptText}>{opt}</Text>
                        {isRight ? <Ionicons name="checkmark-circle" size={20} color={T.green} /> : null}
                        {wrongPick ? <Ionicons name="close-circle" size={20} color={T.rose} /> : null}
                      </View>
                    );
                  })}

                  {r.q.explanation ? (
                    <View style={s.explainBox}>
                      <Text style={s.explainTitle}>Explanation</Text>
                      <Text style={s.explainText}>{r.q.explanation}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </ScrollView>
        </ScreenShell>
        <Modal visible={shareVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => !shareBusyKey && setShareVisible(false)}>
          <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.48)' }}>
            <Pressable style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} onPress={() => !shareBusyKey && setShareVisible(false)} />
            <View style={{ maxHeight: '86%', backgroundColor: colors.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: Math.max(insets.bottom, 16) }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                {shareMode !== 'targets' ? (
                  <Pressable onPress={() => { setShareMode('targets'); setShareStatus(''); }} accessibilityRole="button" accessibilityLabel="Back to share options" style={{ padding: 6 }}>
                    <Ionicons name="arrow-back" size={21} color={colors.textPrimary} />
                  </Pressable>
                ) : <View style={{ width: 33 }} />}
                <Text style={{ color: colors.textPrimary, fontSize: 17, fontWeight: '900' }}>{shareMode === 'friends' ? 'Send to a friend' : shareMode === 'groups' ? 'Share to a group' : 'Share your result'}</Text>
                <Pressable onPress={() => setShareVisible(false)} disabled={Boolean(shareBusyKey)} accessibilityRole="button" accessibilityLabel="Close share sheet" style={{ padding: 6 }}>
                  <Ionicons name="close" size={21} color={colors.textSecondary} />
                </Pressable>
              </View>

              <View style={{ marginBottom: 13 }}><CBTResultShareCard result={shareResultCardData} /></View>

              <TextInput
                value={shareCaption}
                onChangeText={setShareCaption}
                placeholder="Add a personal note (optional)"
                placeholderTextColor={colors.textTertiary}
                maxLength={140}
                style={{ minHeight: 44, borderWidth: 1, borderColor: colors.borderDefault, borderRadius: 12, backgroundColor: colors.inputBackground, color: colors.textPrimary, paddingHorizontal: 12, marginBottom: 12 }}
                accessibilityLabel="Add a personal note to the result card"
              />

              {shareMode === 'targets' ? (
                <View style={{ gap: 9 }}>
                  {[
                    { key: 'friends', label: 'Send to a friend', icon: 'chatbubble-ellipses-outline' },
                    { key: 'groups', label: 'Share to a group', icon: 'people-outline' },
                    { key: 'feed', label: 'Post to feed', icon: 'newspaper-outline' },
                  ].map((target) => (
                    <Pressable key={target.key} onPress={() => target.key === 'feed' ? shareResultToFeed() : (setShareLoading(true), setShareStatus(''), setShareMode(target.key))} disabled={Boolean(shareBusyKey)} style={{ minHeight: 48, borderRadius: 12, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 11, backgroundColor: colors.surfaceSecondary, opacity: shareBusyKey ? 0.6 : 1 }} accessibilityRole="button">
                      <Ionicons name={target.icon} size={19} color={colors.brandText} />
                      <Text style={{ color: colors.textPrimary, fontSize: 14, fontWeight: '800', flex: 1 }}>{shareBusyKey === 'feed' && target.key === 'feed' ? 'Posting...' : target.label}</Text>
                      {target.key !== 'feed' ? <Ionicons name="chevron-forward" size={17} color={colors.textTertiary} /> : null}
                    </Pressable>
                  ))}
                </View>
              ) : (
                <ScrollView style={{ maxHeight: 250 }} keyboardShouldPersistTaps="handled">
                  {shareLoading ? <Text style={{ color: colors.textSecondary, textAlign: 'center', paddingVertical: 20 }}>Loading...</Text> : null}
                  {!shareLoading && shareMode === 'friends' && shareFriendRows.length === 0 ? <Text style={{ color: colors.textSecondary, textAlign: 'center', paddingVertical: 20 }}>No friends to share with yet.</Text> : null}
                  {!shareLoading && shareMode === 'groups' && shareGroups.length === 0 ? <Text style={{ color: colors.textSecondary, textAlign: 'center', paddingVertical: 20 }}>You have not joined any groups yet.</Text> : null}
                  {!shareLoading && shareMode === 'friends' ? shareFriendRows.map((row) => {
                    const friendId = (row.users || row.memberIds || []).find((id) => id !== user?.uid);
                    if (!friendId) return null;
                    const summary = row.profiles?.[friendId] || {};
                    const friend = { uid: friendId, name: summary.name || summary.displayName || summary.username || 'UniHelp student' };
                    return (
                      <Pressable key={friendId} onPress={() => shareResultToFriend(friend)} disabled={Boolean(shareBusyKey)} style={{ minHeight: 50, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.borderDefault, gap: 11 }} accessibilityRole="button">
                        <View style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandLight }}><Ionicons name="person-outline" size={16} color={colors.brandText} /></View>
                        <Text style={{ color: colors.textPrimary, fontWeight: '800', flex: 1 }}>{friend.name}</Text>
                        <Text style={{ color: colors.brandText, fontWeight: '800' }}>{shareBusyKey === friendId ? 'Sending...' : 'Send'}</Text>
                      </Pressable>
                    );
                  }) : null}
                  {!shareLoading && shareMode === 'groups' ? shareGroups.map((group) => {
                    const groupId = group.groupId || group.id;
                    return (
                      <Pressable key={groupId} onPress={() => shareResultToGroup(group)} disabled={Boolean(shareBusyKey)} style={{ minHeight: 50, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.borderDefault, gap: 11 }} accessibilityRole="button">
                        <View style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandLight }}><Ionicons name="people-outline" size={16} color={colors.brandText} /></View>
                        <Text style={{ color: colors.textPrimary, fontWeight: '800', flex: 1 }}>{group.name || 'Study group'}</Text>
                        <Text style={{ color: colors.brandText, fontWeight: '800' }}>{shareBusyKey === groupId ? 'Sharing...' : 'Share'}</Text>
                      </Pressable>
                    );
                  }) : null}
                </ScrollView>
              )}
              {shareStatus ? <Text style={{ color: shareStatus.startsWith('Could not') ? T.rose : T.green, fontSize: 12, fontWeight: '700', marginTop: 11 }}>{shareStatus}</Text> : null}
              <Pressable onPress={() => setShareVisible(false)} disabled={Boolean(shareBusyKey)} style={{ alignItems: 'center', paddingTop: 14 }} accessibilityRole="button"><Text style={{ color: colors.textSecondary, fontWeight: '700' }}>Close</Text></Pressable>
            </View>
          </View>
        </Modal>
        {dialogModal}
      </>
    );
  }

  return null;
}
