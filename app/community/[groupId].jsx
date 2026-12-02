import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActivityIndicator,
  Alert,
  Animated,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import EmptyState from '../../src/shared/components/EmptyState';
import StickerPicker from '../../src/shared/components/StickerPicker';
import StickerMessage from '../../src/shared/components/StickerMessage';
import BubbleShapeAccents from '../../src/shared/components/BubbleShapeAccents';
import GroupShareCard, { GROUP_SHARE_THEMES } from '../../src/shared/components/GroupShareCard';
import { useTheme } from '../../src/shared/theme/ThemeContext';
import { useThemeStyles } from '../../src/shared/theme/createStyles';
import { useAuth } from '../../context/AuthContext';
import {
  approveGroupJoinRequest,
  createGroupPost,
  deleteGroupPost,
  formatShortTime,
  getGroup,
  getMembership,
  joinPublicGroup,
  leaveGroup,
  listGroupMembers,
  listGroupJoinRequests,
  listenGroupMessages,
  listenGroupPosts,
  loadOlderGroupMessages,
  loadRecentGroupMessages,
  MESSAGE_PAGE_SIZE,
  rejectGroupJoinRequest,
  requestJoinGroup,
  sendGroupMessage,
  createGroupPoll,
  editGroupPoll,
  setGroupPollClosed,
  voteGroupPoll,
  updateGroupMessage,
  deleteGroupMessage,
  startConversation,
  toggleMessageReaction,
  reactToGroupPost,
  recordGroupPostView,
  recordGroupMessageReads,
  removeGroupMember,
  sendDirectMessage,
  updateGroup,
  updateGroupPost,
} from '../../src/shared/services/community';
import {
  HUB_PERMISSIONS,
  addGroupTableColumn,
  addGroupTableRow,
  checkInToAttendance as saveAttendanceCheckIn,
  createAttendanceSession,
  createGroupAssignment,
  createGroupAnnouncement,
  createGroupSchedule,
  createGroupTable,
  deleteAttendanceSession,
  deleteGroupAnnouncement,
  deleteGroupSchedule,
  deleteGroupAssignment,
  deleteGroupTable,
  deleteGroupTableRow,
  listenAssignmentProgress,
  listenGroupAssignments,
  listenGroupAnnouncements,
  listenGroupAttendanceRecords,
  listenGroupAttendanceIdentifiers,
  listenGroupAttendanceSessions,
  listenGroupHubPermissions,
  listenGroupSchedules,
  listenGroupTableRows,
  listenGroupTables,
  notifyGroupHubMembers,
  setAssignmentProgress as saveAssignmentProgress,
  removeGroupTableColumn,
  updateAttendanceSession,
  updateGroupAssignment,
  updateGroupAnnouncement,
  updateGroupTable,
  updateGroupTableRow,
  setGroupHubPermissions,
  updateGroupSchedule,
  writeGroupHubAudit,
} from '../../src/shared/services/groupHub';
import { deleteAssignmentAttachment, postJson, uploadAssignmentAttachment, uploadChatAttachment, uploadFeatureMedia } from '../../src/shared/services/backend';
import { listenFriends } from '../../src/shared/services/friendships';
import { markGroupMessageNotificationsRead } from '../../services/firestoreSync';
import { DOCUMENT_MIME_TYPES, prepareChatAttachment } from '../../src/shared/services/chatAttachments';
import CBTResultShareCard from '../../src/shared/components/CBTResultShareCard';
import { buildShareUrl, shareContent } from '../../utils/share';
import {
  BUBBLE_PRESETS,
  BUBBLE_SHAPES,
  CHAT_BACKGROUNDS,
  DEFAULT_BUBBLE_APPEARANCE,
  isHexColor,
  normalizeBubbleAppearance,
  resolveBubbleFill,
  resolveBubbleInk,
  resolveChatBackground,
} from '../../src/shared/services/chatBubbleAppearance';

/* -------------------------------------------------------------------------- */
/*                                  Constants                                 */
/* -------------------------------------------------------------------------- */

const CATEGORIES = ['Academics', 'Career', 'Health', 'Social', 'Tech', 'Other'];
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '🎉', '🔥'];
const SWIPE_REPLY_MAX = 88;
const SWIPE_REPLY_THRESHOLD = 56;
const NEAR_BOTTOM_PX = 140;
const GROUP_WINDOW_MS = 5 * 60 * 1000;
const EDIT_WINDOW_MS = 60 * 60 * 1000;
const MAX_LENGTH = 2000;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const PENDING_MATCH_WINDOW_MS = 3 * 60 * 1000;
const PENDING_SCAN_TAIL = 80; // optimistic messages can only match the newest server messages

// In-memory caches. Re-entering a group shows cached data instantly and costs ZERO extra
// page reads: the live listener revalidates, and a page is only fetched when nothing is cached
// (or when the cache is so old that the listener's window no longer overlaps it).
const GROUP_CACHE_TTL_MS = 3 * 60 * 1000;
const MESSAGE_CACHE_MAX = 300;
const CACHE_MAX_ENTRIES = 12;
const GROUP_CACHE = new Map();
const MESSAGE_CACHE = new Map();
const DRAFT_CACHE = new Map();
const REQUESTED_CACHE = new Set(); // join requests already sent this session (no read needed)

const putCache = (map, key, value) => {
  if (!key) return;
  map.delete(key);
  map.set(key, value);
  while (map.size > CACHE_MAX_ENTRIES) map.delete(map.keys().next().value);
};

/* ------------------------------ Role identity ------------------------------ */
// One place defines how privileged senders look. Admin = warm gold, Premium = deep violet.
// - mineBg: solid fill used when the viewer is the sender (white text must stay readable)
// - tint:   translucent wash laid over the "theirs" bubble so it adapts to light/dark themes
const ROLE_STYLES = {
  admin: {
    key: 'admin',
    label: 'Admin',
    icon: 'shield-checkmark',
    accent: '#C98F00',
    chipBg: '#F5B301',
    chipText: '#2B1D00',
    tint: 'rgba(245,179,1,0.11)',
    border: 'rgba(245,179,1,0.80)',
    glow: '#F5B301',
    mineBg: null,
    sheen: 'rgba(255,236,170,0.55)',
  },
  premium: {
    key: 'premium',
    label: 'Premium',
    icon: 'diamond',
    accent: '#8B5CF6',
    chipBg: '#7C3AED',
    chipText: '#FFFFFF',
    tint: 'rgba(139,92,246,0.12)',
    border: 'rgba(139,92,246,0.60)',
    glow: '#8B5CF6',
    mineBg: '#5B21B6',
    sheen: 'rgba(233,222,255,0.55)',
  },
};

const roleOf = (message) => {
  if (message?.senderRole === 'admin') return ROLE_STYLES.admin;
  if (message?.senderPremium) return ROLE_STYLES.premium;
  return null;
};

const bubbleRadii = (mine, tail) =>
  mine
    ? { borderTopLeftRadius: 20, borderTopRightRadius: 20, borderBottomLeftRadius: 20, borderBottomRightRadius: tail ? 5 : 20 }
    : { borderTopLeftRadius: 20, borderTopRightRadius: 20, borderBottomRightRadius: 20, borderBottomLeftRadius: tail ? 5 : 20 };

/* -------------------------------------------------------------------------- */
/*                                   Helpers                                  */
/* -------------------------------------------------------------------------- */

const AVATAR_PALETTE = ['#4F46E5', '#0EA5E9', '#F59E0B', '#EF4444', '#10B981', '#EC4899', '#8B5CF6'];
const colorForName = (name = '') => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
};
const initialsForName = (name = '') =>
  name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';
const pluralize = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

// createdAt can be a Firestore Timestamp, {seconds}, Date/ISO string, or null (pending server write).
const getMillis = (message) => {
  const created = message?.createdAt;
  if (!created) return 0;
  if (typeof created.toMillis === 'function') return created.toMillis();
  if (typeof created.seconds === 'number') return created.seconds * 1000;
  if (typeof created._seconds === 'number') return created._seconds * 1000;
  if (typeof created === 'number') return created < 100000000000 ? created * 1000 : created;
  const parsed = new Date(created).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
};

const getValidHubDate = (value, fallback = null) => {
  const millis = getMillis({ createdAt: value });
  if (!millis) return fallback;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? fallback : date;
};

const startOfDay = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const isSameDay = (a, b) => startOfDay(a) === startOfDay(b);
const dayLabel = (ms) => {
  const diff = Math.round((startOfDay(Date.now()) - startOfDay(ms)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
};
const timeLabel = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
const hubDateTime = (value) => {
  const millis = getMillis({ createdAt: value });
  return millis ? new Date(millis).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Date to be confirmed';
};
const readableHubDate = (value) => value.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const readableHubTime = (value) => value.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const inSameGroup = (a, b) => {
  if (!a || !b || a.senderId !== b.senderId) return false;
  const am = getMillis(a);
  const bm = getMillis(b);
  if (am && bm) return isSameDay(am, bm) && Math.abs(bm - am) <= GROUP_WINDOW_MS;
  return true;
};

const createLocalId = () => `local_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

const withinEditWindow = (message) => {
  const sentAt = getMillis(message);
  return Boolean(sentAt && Date.now() - sentAt <= EDIT_WINDOW_MS);
};

// Pending-write messages (no timestamp yet) sort to the end instead of jumping to the top.
const sortMessages = (items) =>
  items.sort((a, b) => {
    const l = getMillis(a) || Infinity;
    const r = getMillis(b) || Infinity;
    if (l !== r) return l - r;
    return String(a?.id || '').localeCompare(String(b?.id || ''));
  });

const reactionSig = (m) =>
  Object.keys(m?.reactions || {})
    .sort()
    .map((k) => `${k}:${(m.reactions[k] || []).join(',')}`)
    .join('|');

const attachmentSig = (m) =>
  (m?.attachments || []).map((attachment) => `${attachment?.url || ''}:${attachment?.type || attachment?.mimeType || ''}:${attachment?.name || ''}`).join('|');

// Includes role + avatar fields so a promotion / new photo is never swallowed by the merge.
const isSameMessage = (a, b) =>
  a.text === b.text &&
  a.deleted === b.deleted &&
  a.edited === b.edited &&
  a.type === b.type &&
  a.senderName === b.senderName &&
  a.senderAvatar === b.senderAvatar &&
  a.senderRole === b.senderRole &&
  Boolean(a.senderPremium) === Boolean(b.senderPremium) &&
  (a.stickerId || a.sticker?.id) === (b.stickerId || b.sticker?.id) &&
  attachmentSig(a) === attachmentSig(b) &&
  a.replyTo?.id === b.replyTo?.id &&
  getMillis(a) === getMillis(b) &&
  reactionSig(a) === reactionSig(b);

// Merge by id. If a snapshot repeats an unchanged message we keep the old object,
// so memoized rows don't re-render and the list doesn't jitter.
const mergeMessages = (existing = [], incoming = []) => {
  const byId = new Map();
  existing.forEach((m) => m?.id && byId.set(m.id, m));
  incoming.forEach((m) => {
    if (!m?.id) return;
    const prev = byId.get(m.id);
    byId.set(m.id, prev && isSameMessage(prev, m) ? prev : m);
  });
  return sortMessages([...byId.values()]);
};

const toggleReactionLocal = (reactions = {}, emoji, uid) => {
  const current = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
  const next = current.includes(uid) ? current.filter((id) => id !== uid) : [...current, uid];
  const copy = { ...reactions };
  if (next.length) copy[emoji] = next;
  else delete copy[emoji];
  return copy;
};

// Does a real (server) message correspond to this optimistic one?
const matchesPending = (pending, server) => {
  if (pending.serverId && pending.serverId === server.id) return true;
  if (server.clientTempId && server.clientTempId === pending.localId) return true;
  if (pending.localStatus !== 'sent' || server.senderId !== pending.senderId) return false;
  if ((server.type || 'text') !== (pending.type || 'text')) return false;
  const sameContent =
    pending.type === 'sticker'
      ? (server.stickerId || server.sticker?.id) === pending.stickerId
      : String(server.text || '').trim() === String(pending.text || '').trim();
  if (!sameContent) return false;
  const sm = getMillis(server);
  return !sm || Math.abs(sm - getMillis(pending)) < PENDING_MATCH_WINDOW_MS;
};

// Only the newest server messages can echo an optimistic one, so don't scan all 300.
const hasServerEcho = (pending, messages) => {
  const from = Math.max(0, messages.length - PENDING_SCAN_TAIL);
  for (let i = messages.length - 1; i >= from; i -= 1) {
    if (matchesPending(pending, messages[i])) return true;
  }
  return false;
};

const computeIsAdmin = (group, membership, uid) =>
  Boolean(
    group && uid && (group.adminId === uid || group.ownerId === uid || membership?.role === 'admin' || membership?.role === 'owner')
  );

const renderLinkedText = (text, mine, colors) => {
  const content = String(text || '');
  const pattern = /https?:\/\/[^\s]+|www\.[^\s]+/gi;
  const parts = [];
  let last = 0;
  let match;
  while ((match = pattern.exec(content))) {
    const raw = match[0];
    const trailing = raw.match(/[.,!?;:)}\]]+$/)?.[0] || '';
    const visible = trailing ? raw.slice(0, -trailing.length) : raw;
    if (!visible) continue;
    if (match.index > last) parts.push(content.slice(last, match.index));
    parts.push(
      <Text
        key={`l-${match.index}`}
        accessibilityRole="link"
        style={{ color: mine ? '#FFFFFF' : colors.brand, textDecorationLine: 'underline' }}
        onPress={() => Linking.openURL(/^https?:\/\//i.test(visible) ? visible : `https://${visible}`).catch(() => {})}
      >
        {visible}
      </Text>
    );
    if (trailing) parts.push(trailing);
    last = match.index + raw.length;
  }
  if (!parts.length) return content;
  if (last < content.length) parts.push(content.slice(last));
  return parts;
};

const messagePreview = (message) => {
  if (!message) return '';
  if (message.deleted) return 'Message deleted';
  if (message.type === 'sticker') return 'Sticker';
  const text = String(message.text || '').trim();
  if (!text) return '📎 Attachment';
  return text.length > 80 ? `${text.slice(0, 80).trim()}…` : text;
};

// expo-image-picker accepts these stable media-type strings. Using them avoids
// the deprecated MediaTypeOptions enum, which is absent in newer SDK releases.
const imageMediaTypes = () => ['images'];
const chatMediaTypes = () => ['images', 'videos'];

const isSafeAttachment = (file = {}) => {
  const mimeType = String(file.mimeType || file.type || '').toLowerCase();
  const name = String(file.name || file.fileName || '').toLowerCase();
  const forbidden = /(?:^|\/)(?:x-msdownload|x-msdos-program|x-sh|javascript|html|xhtml)(?:$|;)/.test(mimeType)
    || /\.(?:apk|bat|cmd|com|dll|exe|html?|jar|js|msi|php|ps1|sh|svg)$/i.test(name);
  const allowed = mimeType.startsWith('image/')
    || mimeType.startsWith('video/')
    || /^(application\/(pdf|msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-(excel|powerpoint))|text\/plain)$/i.test(mimeType);
  return allowed && !forbidden && Number(file.size || 0) <= MAX_ATTACHMENT_BYTES;
};

const sanitizeMessageText = (value = '') => String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
const urlsInText = (value = '') => {
  const matches = String(value).match(/https?:\/\/[^\s]+|www\.[^\s]+/gi) || [];
  return matches.map((url) => url.replace(/[.,!?;:)}\]]+$/g, '')).filter(Boolean);
};

const attachmentKind = (attachment = {}) => {
  const type = String(attachment.mimeType || attachment.type || '').toLowerCase();
  if (type === 'image' || type.startsWith('image/')) return 'image';
  if (type === 'video' || type.startsWith('video/')) return 'video';
  return 'document';
};

const formatFileSize = (bytes) => {
  const value = Number(bytes || 0);
  if (!value) return '';
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
};

function GroupMediaViewer({ media, onClose }) {
  const { width, height } = useWindowDimensions();
  const player = useVideoPlayer(media?.kind === 'video' && media?.url ? { uri: media.url } : null, (videoPlayer) => {
    videoPlayer.loop = true;
    videoPlayer.play();
  });

  if (!media) return null;
  return (
    <View style={{ flex: 1, backgroundColor: '#080B12' }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        {media.kind === 'image' ? (
          <ScrollView
            maximumZoomScale={3}
            minimumZoomScale={1}
            centerContent
            contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center' }}
          >
            <Image source={{ uri: media.url }} style={{ width, height: Math.max(1, height - 100) }} resizeMode="contain" />
          </ScrollView>
        ) : media.kind === 'video' ? (
          <VideoView player={player} style={{ width: '100%', aspectRatio: 16 / 9 }} nativeControls contentFit="contain" />
        ) : (
          <Pressable onPress={() => Linking.openURL(media.url)} style={{ alignItems: 'center', gap: 12, padding: 28 }}>
            <Ionicons name="document-text-outline" size={48} color="#FFFFFF" />
            <Text style={{ color: '#FFFFFF', fontSize: 16, fontWeight: '800', textAlign: 'center' }}>{media.name || 'Open document'}</Text>
            <Text style={{ color: 'rgba(255,255,255,0.68)', fontSize: 13 }}>Open in your device viewer</Text>
          </Pressable>
        )}
      </View>
      <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 28, backgroundColor: 'rgba(8,11,18,0.96)' }}>
        <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '800' }} numberOfLines={1}>{media.name || 'Shared media'}</Text>
        <Text style={{ color: 'rgba(255,255,255,0.65)', fontSize: 12, marginTop: 3 }} numberOfLines={1}>{[media.authorName, formatFileSize(media.size)].filter(Boolean).join('  |  ')}</Text>
      </View>
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close media viewer" style={{ position: 'absolute', top: 56, right: 18, width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.18)', alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="close" size={24} color="#FFFFFF" />
      </Pressable>
    </View>
  );
}

// Drag-to-dismiss for bottom sheets. Attach panHandlers to the handle only.
function useDraggableSheet(onDismiss) {
  const translateY = useRef(new Animated.Value(0));
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  /* eslint-disable react-hooks/refs */
  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderMove: (_, g) => {
        if (g.dy > 0) translateY.current.setValue(g.dy);
      },
      onPanResponderRelease: (_, g) => {
        if (g.dy > 110 || g.vy > 0.9) {
          Animated.timing(translateY.current, { toValue: 700, duration: 180, useNativeDriver: true }).start(() => {
            dismissRef.current();
            // Reset after the modal has closed, otherwise the sheet flashes back up.
            setTimeout(() => translateY.current.setValue(0), 300);
          });
        } else {
          Animated.spring(translateY.current, { toValue: 0, useNativeDriver: true, bounciness: 6 }).start();
        }
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateY.current, { toValue: 0, useNativeDriver: true }).start();
      },
    })
  );
  /* eslint-enable react-hooks/refs */

  /* eslint-disable react-hooks/refs */
  return { translateY: translateY.current, panHandlers: panResponder.current.panHandlers };
  /* eslint-enable react-hooks/refs */
}

/* -------------------------------------------------------------------------- */
/*                         Styles (module-level = stable)                     */
/* -------------------------------------------------------------------------- */

const createStyles = (c) => ({
  screen: { flex: 1, backgroundColor: c.background },
  flex: { flex: 1 },
  conversationHeader: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, backgroundColor: c.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.borderDefault },
  conversationBack: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  conversationAvatar: { width: 40, height: 40, borderRadius: 20, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: c.brand },
  conversationAvatarImage: { width: '100%', height: '100%' },
  conversationAvatarText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  conversationIdentity: { flex: 1, minWidth: 0 },
  conversationName: { color: c.textPrimary, fontSize: 16, fontWeight: '800' },
  conversationStatus: { color: c.textSecondary, fontSize: 11.5, marginTop: 2 },
  conversationAction: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surfaceSecondary },
  chatAppearanceBackground: { ...StyleSheet.absoluteFillObject },
  appearanceSection: { marginTop: 18 },
  appearanceSectionTitle: { color: c.textPrimary, fontSize: 15, fontWeight: '900', marginBottom: 9 },
  appearanceChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  appearanceChoice: { minWidth: 76, alignItems: 'center', gap: 5, padding: 6, borderRadius: 12, borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.surfaceSecondary },
  appearanceChoiceSelected: { borderColor: c.brand, backgroundColor: c.brandLight },
  appearanceSwatch: { width: 42, height: 28, borderRadius: 9, overflow: 'hidden' },
  appearanceChoiceText: { color: c.textPrimary, fontSize: 9.5, fontWeight: '800', textAlign: 'center' },
  appearanceOptionTile: { minHeight: 38, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 12, paddingHorizontal: 11, paddingVertical: 8, backgroundColor: c.inputBackground, justifyContent: 'center' },
  appearanceOptionText: { color: c.textPrimary, fontSize: 11, fontWeight: '800', textAlign: 'center' },
  appearanceColorInput: { minWidth: 92, height: 36, borderRadius: 10, borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.inputBackground, color: c.textPrimary, paddingHorizontal: 10, fontSize: 12, fontWeight: '800' },
  appearanceWallpaper: { width: 62, height: 40, borderRadius: 9, overflow: 'hidden' },
  appearanceShape: { width: 44, height: 27, position: 'relative' },
  appearancePreview: { alignSelf: 'flex-end', overflow: 'hidden', maxWidth: '88%', borderRadius: 20, padding: 12, marginVertical: 12 },
  appearancePreviewText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800' },
  chatKeyboardAvoiding: { flex: 1 },
  chatArea: { flex: 1 },
  composerOuter: { backgroundColor: c.surface, borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.borderDefault },
  chatContent: { paddingHorizontal: 12, paddingTop: 10, paddingBottom: 14 },

  jumpButton: { position: 'absolute', right: 14, bottom: 12, width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, shadowColor: c.shadow || '#000', shadowOpacity: 0.15, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 4 },
  jumpBadge: { position: 'absolute', top: -6, right: -4, minWidth: 20, height: 20, borderRadius: 10, backgroundColor: c.brand, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  jumpBadgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },

  toast: { position: 'absolute', top: 10, alignSelf: 'center', backgroundColor: c.textPrimary, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8, maxWidth: '90%', zIndex: 30 },
  toastText: { color: c.surface, fontSize: 13, fontWeight: '700' },

  groupTabs: { backgroundColor: c.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.borderDefault },
  groupTabsContent: { paddingHorizontal: 8 },
  groupTab: { minHeight: 50, paddingHorizontal: 10, gap: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  groupTabActive: { borderBottomColor: c.brand },
  groupTabText: { color: c.textSecondary, fontSize: 13, fontWeight: '700' },
  groupTabTextActive: { color: c.brand },
  tabCount: { color: c.textTertiary, fontSize: 11, fontWeight: '800' },
  tabContent: { flex: 1 },
  tabContentInner: { padding: 12, paddingBottom: 30, gap: 12 },
  hubHero: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 20, padding: 16, gap: 9 },
  hubHeroTop: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  hubHeroIcon: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: c.brandLight },
  hubEyebrow: { color: c.brand, fontSize: 10, fontWeight: '900', letterSpacing: 1.1, textTransform: 'uppercase' },
  hubHeading: { color: c.textPrimary, fontSize: 20, fontWeight: '900', letterSpacing: -0.45 },
  hubSubtitle: { color: c.textSecondary, fontSize: 12.5, lineHeight: 19 },
  hubStatsRow: { flexDirection: 'row', gap: 9 },
  hubStatCard: { flex: 1, minWidth: 0, backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 15, padding: 12, gap: 4 },
  hubStatValue: { color: c.textPrimary, fontSize: 21, fontWeight: '900' },
  hubStatLabel: { color: c.textSecondary, fontSize: 10.5, fontWeight: '700' },
  hubSectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 },
  hubSectionTitle: { color: c.textPrimary, fontSize: 15, fontWeight: '900' },
  hubTextLink: { color: c.brand, fontSize: 12, fontWeight: '800' },
  hubEventCard: { flexDirection: 'row', gap: 12, padding: 13, borderRadius: 17, borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.surface },
  hubDateBadge: { width: 53, minHeight: 58, borderRadius: 13, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center', paddingVertical: 6 },
  hubDateDay: { color: c.brand, fontSize: 21, fontWeight: '900' },
  hubDateMonth: { color: c.brand, fontSize: 9, fontWeight: '900', textTransform: 'uppercase' },
  hubEventBody: { flex: 1, minWidth: 0, justifyContent: 'center', gap: 4 },
  hubEventCode: { color: c.brand, fontSize: 10, fontWeight: '900', letterSpacing: 0.6, textTransform: 'uppercase' },
  hubEventTitle: { color: c.textPrimary, fontSize: 14, fontWeight: '900' },
  hubEventMeta: { color: c.textSecondary, fontSize: 11.5, lineHeight: 17 },
  hubToolGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  hubToolCard: { width: '48%', flexGrow: 1, minHeight: 116, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.surface, gap: 7 },
  hubToolCardDisabled: { opacity: 0.72 },
  hubToolIcon: { width: 35, height: 35, borderRadius: 11, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center' },
  hubToolTitle: { color: c.textPrimary, fontSize: 12.5, fontWeight: '900' },
  hubToolDescription: { color: c.textSecondary, fontSize: 10.5, lineHeight: 15 },
  hubComingSoon: { alignSelf: 'flex-start', color: c.textTertiary, fontSize: 9, fontWeight: '900', textTransform: 'uppercase', letterSpacing: 0.5 },
  hubNoticeCard: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 16, padding: 13, gap: 8 },
  hubNoticeImportant: { borderColor: c.brand },
  hubNoticeTitle: { color: c.textPrimary, fontSize: 13, fontWeight: '900', flex: 1 },
  hubNoticeBody: { color: c.textSecondary, fontSize: 12.5, lineHeight: 19 },
  hubPermissionCard: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 16, padding: 13, gap: 10 },
  hubPermissionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  hubEmptyPanel: { alignItems: 'center', backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 16, padding: 18, gap: 7 },
  postComposer: { backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.borderDefault, padding: 12 },
  postInput: { minHeight: 70, color: c.textPrimary, fontSize: 15, textAlignVertical: 'top' },
  postComposerActions: { flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderDefault, paddingTop: 9 },
  postMediaButton: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: c.brandLight },
  postAttachmentChip: { flex: 1, color: c.textSecondary, fontSize: 12, fontWeight: '700' },
  publishButton: { backgroundColor: c.brand, borderRadius: 999, paddingHorizontal: 15, paddingVertical: 9 },
  publishText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  postCard: { backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.borderDefault, padding: 12 },
  postAuthor: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  postManageButton: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surfaceSecondary },
  postAvatar: { width: 36, height: 36, borderRadius: 18, overflow: 'hidden', backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center' },
  postAvatarImage: { width: '100%', height: '100%' },
  postAvatarText: { color: c.brandDark, fontSize: 12, fontWeight: '800' },
  postAuthorName: { color: c.textPrimary, fontSize: 13.5, fontWeight: '800' },
  postTime: { color: c.textTertiary, fontSize: 11, marginTop: 2 },
  postText: { color: c.textPrimary, fontSize: 14.5, lineHeight: 21, marginTop: 10 },
  postImage: { width: '100%', aspectRatio: 1.45, borderRadius: 12, marginTop: 10, backgroundColor: c.skeleton },
  postFile: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: c.surfaceSecondary, borderRadius: 12, padding: 10, marginTop: 10 },
  postFileName: { flex: 1, color: c.textPrimary, fontSize: 12.5, fontWeight: '700' },
  postFooter: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 11, paddingTop: 9, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderDefault },
  postReaction: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, backgroundColor: c.surfaceSecondary, paddingHorizontal: 10, paddingVertical: 6 },
  postReactionActive: { backgroundColor: c.brandLight },
  postReactionText: { color: c.textSecondary, fontSize: 12, fontWeight: '700' },
  postStat: { flexDirection: 'row', alignItems: 'center', gap: 4, marginLeft: 'auto' },
  postStatText: { color: c.textTertiary, fontSize: 11.5, fontWeight: '700' },
  editedPostLabel: { color: c.textTertiary, fontSize: 10.5, fontStyle: 'italic', marginTop: 5 },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.surface, borderRadius: 15, padding: 11, borderWidth: 1, borderColor: c.borderDefault },
  memberAvatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: c.brandLight, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  memberName: { color: c.textPrimary, fontSize: 14, fontWeight: '800' },
  memberRole: { color: c.textSecondary, fontSize: 12, marginTop: 2 },
  memberCopy: { flex: 1, minWidth: 0 },
  removeMemberButton: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: c.dangerLight, borderWidth: 1, borderColor: c.redBorder },
  aboutCard: { backgroundColor: c.surface, borderRadius: 18, borderWidth: 1, borderColor: c.borderDefault, padding: 14, gap: 10 },
  aboutTitle: { color: c.textPrimary, fontSize: 15, fontWeight: '800' },
  aboutText: { color: c.textSecondary, fontSize: 13.5, lineHeight: 20 },

  joinButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: c.brand, borderRadius: 14, paddingVertical: 13, marginBottom: 16 },
  joinButtonMuted: { backgroundColor: c.skeleton },
  joinText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13.5 },
  joinTextMuted: { color: c.textSecondary },

  listHeaderLoading: { alignItems: 'center', paddingVertical: 12 },
  centerFill: { alignItems: 'center', justifyContent: 'center', gap: 12, paddingVertical: 24 },
  retryButton: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.brand, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 10 },
  retryButtonText: { color: '#FFFFFF', fontWeight: '800', fontSize: 13.5 },

  skeletonWrap: { gap: 10, paddingTop: 8 },
  skeletonBubble: { height: 40, borderRadius: 18, backgroundColor: c.skeleton },
  skeletonMine: { alignSelf: 'flex-end' },
  skeletonTheirs: { alignSelf: 'flex-start' },

  dateDividerWrap: { alignItems: 'center', marginVertical: 12 },
  dateDividerPill: { backgroundColor: c.surfaceSecondary, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  dateDividerText: { color: c.textSecondary, fontSize: 11, fontWeight: '700' },

  row: { flexDirection: 'row', marginBottom: 3, maxWidth: '100%' },
  rowEnd: { marginBottom: 10 },
  rowTheirs: { justifyContent: 'flex-start' },
  rowMine: { justifyContent: 'flex-end' },
  swipeReplyIconTheirs: { position: 'absolute', left: 44, top: '50%', marginTop: -12, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  swipeReplyIconMine: { position: 'absolute', right: 2, top: '50%', marginTop: -12, width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },

  avatarSlot: { width: 36, alignItems: 'center', marginRight: 4, justifyContent: 'flex-end' },
  avatarRing: { padding: 1.5, borderRadius: 20, borderWidth: 1.5, borderColor: 'transparent' },
  avatar: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImage: { width: 28, height: 28 },
  avatarText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
  avatarBadge: { position: 'absolute', right: -3, bottom: -3, width: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: c.background },

  bubbleColumn: { maxWidth: '78%' },
  resultBubbleColumn: { width: '88%', maxWidth: 360, flexShrink: 0 },
  pollBubbleColumn: { width: '86%', maxWidth: 520 },
  pendingDim: { opacity: 0.6 },
  bubble: { paddingHorizontal: 14, paddingVertical: 9, shadowColor: c.shadow || '#000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 1, elevation: 1 },
  bubbleFailed: { borderWidth: 1, borderColor: c.danger },
  bubbleTheirs: { backgroundColor: c.surfacePrimary, borderWidth: 1, borderColor: c.borderDefault },
  bubbleMine: { backgroundColor: c.brand },
  bubbleSticker: { backgroundColor: 'transparent', borderWidth: 0, paddingHorizontal: 2, paddingVertical: 2, shadowOpacity: 0, elevation: 0 },
  resultBubble: { paddingHorizontal: 0, paddingVertical: 0, overflow: 'hidden' },

  // Role bubbles (admin / premium): wash + hairline border + soft coloured glow + top sheen.
  bubbleRole: { borderWidth: 1, shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.3, shadowRadius: 10, elevation: 4 },
  roleSheen: { position: 'absolute', top: 0, left: 16, right: 16, height: 1 },

  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 },
  authorRowMine: { justifyContent: 'flex-end' },
  messageAuthor: { fontWeight: '800', fontSize: 12, flexShrink: 1 },
  roleChip: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999 },
  roleChipText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.2 },

  messageBody: { color: c.inkLight, fontSize: 15, lineHeight: 21 },
  messageBodyMine: { color: '#FFFFFF' },
  resultMessageBody: { paddingHorizontal: 14, paddingTop: 9 },
  messageDeleted: { fontStyle: 'italic', opacity: 0.75 },
  pollCard: { gap: 10, minWidth: 220 },
  pollHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  pollIcon: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: c.brandLight },
  pollQuestion: { flex: 1, color: c.textPrimary, fontSize: 15, lineHeight: 21, fontWeight: '800' },
  pollQuestionMine: { color: '#FFFFFF' },
  pollOption: { minHeight: 48, overflow: 'hidden', borderWidth: 1, borderColor: c.borderDefault, borderRadius: 12, justifyContent: 'center', backgroundColor: c.inputBackground },
  pollOptionMine: { borderColor: 'rgba(255,255,255,0.35)', backgroundColor: 'rgba(255,255,255,0.08)' },
  pollOptionSelected: { borderColor: c.brand, backgroundColor: c.brandLight },
  pollOptionSelectedMine: { borderColor: 'rgba(255,255,255,0.7)', backgroundColor: 'rgba(255,255,255,0.18)' },
  pollProgress: { position: 'absolute', top: 0, bottom: 0, left: 0, width: '0%', backgroundColor: c.brandLight, opacity: 0.72 },
  pollProgressMine: { backgroundColor: 'rgba(255,255,255,0.16)' },
  pollOptionContent: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 9 },
  pollChoice: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: c.textTertiary, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surface },
  pollChoiceMine: { borderColor: 'rgba(255,255,255,0.8)', backgroundColor: 'transparent' },
  pollChoiceSelected: { borderColor: c.brand, backgroundColor: c.brand },
  pollChoiceSelectedMine: { borderColor: '#FFFFFF', backgroundColor: '#FFFFFF' },
  pollOptionText: { flex: 1, color: c.textPrimary, fontSize: 13.5, fontWeight: '700' },
  pollOptionTextMine: { color: '#FFFFFF' },
  pollPercent: { color: c.textSecondary, fontSize: 12, fontWeight: '800' },
  pollPercentMine: { color: 'rgba(255,255,255,0.88)' },
  pollFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 1 },
  pollMeta: { color: c.textTertiary, fontSize: 11.5, fontWeight: '700', flex: 1 },
  pollMetaMine: { color: 'rgba(255,255,255,0.76)' },
  pollManage: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  pollManageText: { color: c.brand, fontSize: 11.5, fontWeight: '800' },
  pollManageTextMine: { color: '#FFFFFF' },
  chatAttachment: { width: 220, maxWidth: '100%', borderRadius: 12, overflow: 'hidden', marginBottom: 7, backgroundColor: c.surfaceSecondary },
  chatAttachmentImage: { width: 220, height: 180, backgroundColor: c.skeleton },
  chatAttachmentVideo: { width: 220, height: 150, alignItems: 'center', justifyContent: 'center', gap: 7, backgroundColor: c.canvas },
  chatAttachmentDocument: { flexDirection: 'row', alignItems: 'center', gap: 9, padding: 11, backgroundColor: c.surfaceSecondary },
  chatAttachmentName: { flex: 1, color: c.textPrimary, fontSize: 12.5, fontWeight: '700' },
  chatAttachmentMeta: { color: c.textSecondary, fontSize: 11, marginTop: 2 },
  bubbleFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginTop: 3 },
  messageTime: { color: c.textTertiary, fontSize: 10 },
  messageTimeMine: { color: 'rgba(255,255,255,0.75)' },
  failedRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  failedText: { fontSize: 11.5, fontWeight: '700', color: c.danger },

  replyBlock: { borderLeftWidth: 3, padding: 8, borderRadius: 10, marginBottom: 6 },
  replyBlockTheirs: { backgroundColor: c.surfaceSecondary, borderLeftColor: c.brand },
  replyBlockMine: { backgroundColor: 'rgba(255,255,255,0.16)', borderLeftColor: '#FFFFFF' },
  replyAuthor: { color: c.brandDark, fontWeight: '800', fontSize: 11 },
  replyAuthorMine: { color: '#FFFFFF' },
  replyText: { marginTop: 2, color: c.textSecondary, fontSize: 12, lineHeight: 16 },
  replyTextMine: { color: 'rgba(255,255,255,0.85)' },

  // Reactions tuck under the bubble edge for a layered, native-feeling look.
  reactionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: -6, paddingHorizontal: 8, zIndex: 2 },
  reactionsRowMine: { justifyContent: 'flex-end' },
  reactionPill: { flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: c.surface, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, shadowColor: c.shadow || '#000', shadowOpacity: 0.1, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  reactionPillActive: { backgroundColor: c.brandLight, borderColor: c.brand },
  reactionEmoji: { fontSize: 12.5 },
  reactionCount: { fontSize: 11, fontWeight: '700', color: c.textSecondary },
  reactionCountActive: { color: c.brandDark },

  actionSheetBackdrop: { flex: 1, backgroundColor: c.overlay, justifyContent: 'flex-end' },
  actionSheetCard: { backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 24 },
  pollEditorCard: { width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%', paddingHorizontal: 18 },
  pollEditorScroll: { flexGrow: 0 },
  pollEditorContent: { gap: 10, paddingBottom: 8 },
  pollEditorSubtitle: { color: c.textSecondary, fontSize: 13, lineHeight: 19, marginTop: -4, marginBottom: 4 },
  pollOptionField: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pollOptionInput: { flex: 1, marginBottom: 0 },
  pollRemoveOption: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 19, backgroundColor: c.dangerLight },
  pollAddOption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, borderWidth: 1, borderStyle: 'dashed', borderColor: c.brand, borderRadius: 12, paddingVertical: 11 },
  pollAddOptionText: { color: c.brand, fontWeight: '800', fontSize: 13 },
  pollMode: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 14, padding: 12, backgroundColor: c.inputBackground },
  pollModeCopy: { flex: 1 },
  pollModeTitle: { color: c.textPrimary, fontSize: 13.5, fontWeight: '800' },
  pollModeHint: { color: c.textSecondary, fontSize: 11.5, marginTop: 2 },
  pollLockedNotice: { flexDirection: 'row', gap: 7, alignItems: 'center', backgroundColor: c.surfaceSecondary, borderRadius: 10, padding: 10 },
  pollLockedNoticeText: { flex: 1, color: c.textSecondary, fontSize: 12, lineHeight: 17 },
  actionSheetHandleWrap: { paddingVertical: 10, alignItems: 'center' },
  actionSheetHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: c.borderDefault },
  reactionViewerCard: { backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 30, maxHeight: '72%' },
  reactionViewerTitle: { color: c.textPrimary, fontSize: 18, fontWeight: '800', marginBottom: 12 },
  reactorRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  reactorAvatar: { width: 38, height: 38, borderRadius: 19, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  reactorAvatarImage: { width: '100%', height: '100%' },
  reactorAvatarText: { color: c.brandDark, fontWeight: '800', fontSize: 13 },
  reactorName: { flex: 1, color: c.textPrimary, fontSize: 14, fontWeight: '700' },
  reactorEmojis: { color: c.textSecondary, fontSize: 16 },
  sheetReactions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 2, backgroundColor: c.surfaceSecondary, borderRadius: 18, paddingHorizontal: 6, paddingVertical: 6, marginBottom: 8 },
  sheetReactionBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  sheetReactionBtnActive: { backgroundColor: c.brandLight, borderWidth: 1, borderColor: c.brand },
  sheetReactionEmoji: { fontSize: 24 },
  sheetPreview: { fontSize: 13, color: c.textSecondary, backgroundColor: c.surfaceSecondary, borderRadius: 12, padding: 12, marginBottom: 6 },
  actionSheetRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 8 },
  actionSheetIconWrap: { width: 34, height: 34, borderRadius: 17, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center' },
  actionSheetIconWrapDanger: { backgroundColor: c.redLight },
  actionSheetLabel: { fontSize: 14.5, fontWeight: '700', color: c.textPrimary },

  groupOptionsPreview: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingBottom: 12, marginBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.borderDefault },
  groupOptionsAvatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  groupOptionsAvatarImage: { width: 44, height: 44 },
  groupOptionsAvatarText: { color: c.brandDark, fontWeight: '800', fontSize: 15 },
  groupOptionsName: { fontSize: 15, fontWeight: '800', color: c.textPrimary },
  groupOptionsMeta: { fontSize: 12, color: c.textSecondary, marginTop: 1 },
  groupShareHeading: { flexDirection: 'row', alignItems: 'flex-start', gap: 11, marginBottom: 14 },
  groupShareIcon: { width: 42, height: 42, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: c.brandLight, flexShrink: 0 },
  groupShareTitle: { color: c.textPrimary, fontSize: 16, fontWeight: '900', letterSpacing: -0.2 },
  groupShareHint: { color: c.textSecondary, fontSize: 12.5, lineHeight: 18, marginTop: 4, flexShrink: 1 },
  inviteAccessNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, padding: 11, borderRadius: 13, backgroundColor: c.brandLight, marginTop: 11, marginBottom: 14 },
  inviteAccessText: { flex: 1, color: c.brandText, fontSize: 11.5, lineHeight: 16.5, fontWeight: '700' },
  qrWrap: { alignItems: 'center', paddingVertical: 14, borderRadius: 18, backgroundColor: '#FFFFFF', marginTop: 14 },
  qrCode: { width: 178, height: 178 },
  qrCaption: { color: '#475569', fontSize: 11.5, fontWeight: '700', marginTop: 9 },
  inviteLinkRow: { flexDirection: 'row', alignItems: 'center', gap: 9, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 12, backgroundColor: c.inputBackground, paddingHorizontal: 11, paddingVertical: 11 },
  inviteLink: { flex: 1, color: c.textSecondary, fontSize: 12 },
  groupShareActions: { gap: 9, marginTop: 4 },
  groupShareActionRow: { flexDirection: 'row', gap: 9 },
  groupShareTargetButton: { minHeight: 46, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 11, borderRadius: 13, backgroundColor: c.brandLight },
  inviteLinkSection: { marginTop: 15 },
  groupShareThemeTitle: { color: c.textPrimary, fontSize: 12, fontWeight: '900', marginBottom: 8 },
  groupShareThemeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginBottom: 8 },
  groupShareThemeOption: { width: '18%', minWidth: 44, alignItems: 'center', gap: 4, paddingVertical: 5, borderWidth: 1.5, borderColor: 'transparent', borderRadius: 10 },
  groupShareThemeSelected: { borderColor: c.brand, backgroundColor: c.surfaceSecondary },
  groupShareThemeSwatch: { width: 23, height: 23, borderRadius: 12, borderWidth: 1, borderColor: c.borderDefault },
  groupShareThemeLabel: { color: c.textSecondary, fontSize: 9, fontWeight: '800' },
  shareRecipientList: { maxHeight: 380, marginTop: 8 },
  shareFriendRow: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 10, paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.borderDefault },
  shareFriendAvatar: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', backgroundColor: c.brandLight },
  shareFriendAvatarImage: { width: '100%', height: '100%' },
  shareFriendInitial: { color: c.brandText, fontSize: 15, fontWeight: '900' },
  shareFriendName: { flex: 1, color: c.textPrimary, fontSize: 13.5, fontWeight: '800' },
  shareCaptionInput: { minHeight: 78, maxHeight: 132, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 13, backgroundColor: c.inputBackground, paddingHorizontal: 12, paddingVertical: 10, color: c.textPrimary, fontSize: 13, textAlignVertical: 'top', marginTop: 12 },
  shareAudienceTitle: { color: c.textSecondary, fontSize: 11, fontWeight: '800', marginBottom: 7, marginTop: 12 },
  shareAudienceRow: { flexDirection: 'row', gap: 8 },
  shareAudienceOption: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderWidth: 1, borderColor: c.borderDefault, borderRadius: 11, backgroundColor: c.surfaceSecondary },
  shareAudienceOptionActive: { backgroundColor: c.brandLight, borderColor: c.brand },
  shareAudienceText: { color: c.textSecondary, fontSize: 11.5, fontWeight: '800' },
  shareAudienceTextActive: { color: c.brandText },
  shareFeedSubmit: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 13, backgroundColor: c.brand, marginTop: 14 },
  shareFeedSubmitText: { color: c.onBrand, fontSize: 13, fontWeight: '900' },
  groupShareScroll: { flexShrink: 1 },
  groupShareScrollContent: { paddingBottom: 6 },
  copyInviteButton: { flex: 1, minHeight: 46, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 7, paddingVertical: 12, borderRadius: 13, backgroundColor: c.brandLight },
  copyInviteText: { color: c.brandText, fontSize: 13, fontWeight: '900' },
  shareInviteButton: { minHeight: 50, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, paddingVertical: 12, borderRadius: 13, backgroundColor: c.brand },
  shareInviteText: { color: '#FFFFFF', fontSize: 13, fontWeight: '900' },
  requestsCard: { backgroundColor: c.surface, borderRadius: 16, borderWidth: 1, borderColor: c.borderDefault, padding: 12, marginBottom: 12 },
  requestsTitle: { fontSize: 13, fontWeight: '800', color: c.textPrimary, marginBottom: 8 },
  requestRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.borderDefault },
  requestName: { fontSize: 13, fontWeight: '700', color: c.textPrimary },
  requestMeta: { fontSize: 11, color: c.textSecondary, marginTop: 2 },
  requestActions: { flexDirection: 'row', gap: 6 },
  requestApprove: { backgroundColor: c.teal, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, minWidth: 66, alignItems: 'center' },
  requestReject: { backgroundColor: c.danger, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, minWidth: 66, alignItems: 'center' },
  requestButtonDisabled: { opacity: 0.6 },
  requestActionText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  linkCard: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 10 },
  linkIconWrap: { width: 32, height: 32, borderRadius: 16, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center' },
  dangerIconWrap: { backgroundColor: c.redLight },
  linkText: { flex: 1, color: c.textPrimary, fontWeight: '700', fontSize: 13.5 },
  dangerLinkText: { color: c.danger },

  replyPreview: { flexDirection: 'row', alignItems: 'center', backgroundColor: c.surface, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.borderDefault, paddingVertical: 8, paddingHorizontal: 12, gap: 10 },
  replyPreviewBar: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  replyPreviewBody: { flex: 1 },
  replyPreviewLabel: { fontSize: 12, fontWeight: '800', color: c.textPrimary },
  replyPreviewText: { color: c.textSecondary, fontSize: 12, marginTop: 1 },
  composer: { flexDirection: 'column', gap: 8, paddingHorizontal: 12, paddingTop: 10, backgroundColor: c.surfacePrimary },
  attachmentPreview: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, backgroundColor: c.surfaceSecondary, borderWidth: 1, borderColor: c.borderDefault },
  attachmentPreviewThumb: { width: 32, height: 32, borderRadius: 7, backgroundColor: c.skeleton, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  attachmentPreviewImage: { width: '100%', height: '100%' },
  attachmentPreviewName: { flex: 1, color: c.textPrimary, fontSize: 12, fontWeight: '700' },
  permissionNotice: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: c.purpleLight, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  permissionNoticeText: { color: c.brandDark, fontSize: 12.5, fontWeight: '700', flex: 1 },
  composerInputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  stickerButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: c.inputBackground, borderWidth: 1, borderColor: c.borderDefault },
  inputPill: { flex: 1, backgroundColor: c.inputBackground, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 4, minHeight: 44, maxHeight: 120, justifyContent: 'center', borderWidth: 1, borderColor: c.borderDefault },
  inputPillEditing: { borderColor: c.brand },
  input: { fontSize: 15.5, color: c.textPrimary, maxHeight: 100, paddingTop: Platform.OS === 'ios' ? 8 : 6, paddingBottom: Platform.OS === 'ios' ? 8 : 6 },
  counter: { alignSelf: 'flex-end', marginRight: 8, marginBottom: 4, fontSize: 11, color: c.textTertiary },
  counterLimit: { color: c.danger, fontWeight: '700' },
  sendButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.brand, alignItems: 'center', justifyContent: 'center' },
  sendButtonDisabled: { backgroundColor: c.brandGlow, opacity: 0.7 },
  composerToolsCard: { backgroundColor: c.surface, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 14, paddingBottom: 28 },

  mediaFilters: { flexDirection: 'row', gap: 8, paddingBottom: 10 },
  mediaFilter: { borderWidth: 1, borderColor: c.borderDefault, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 7, backgroundColor: c.surface },
  mediaFilterActive: { backgroundColor: c.brand, borderColor: c.brand },
  mediaFilterText: { color: c.textSecondary, fontSize: 12, fontWeight: '700' },
  mediaFilterTextActive: { color: '#FFFFFF' },
  mediaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mediaTile: { width: '48%', aspectRatio: 1, borderRadius: 10, overflow: 'hidden', backgroundColor: c.surfaceSecondary, justifyContent: 'center' },
  mediaTileImage: { width: '100%', height: '100%' },
  mediaTileOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(8,11,18,0.28)', alignItems: 'center', justifyContent: 'center' },
  mediaTileDoc: { alignItems: 'center', justifyContent: 'center', padding: 10, gap: 6 },
  mediaTileName: { color: c.textPrimary, fontSize: 11, fontWeight: '700', textAlign: 'center' },
  memberSearch: { height: 42, borderRadius: 12, borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.inputBackground, color: c.textPrimary, paddingHorizontal: 12, marginBottom: 10 },

  sheetBackdrop: { flex: 1, backgroundColor: c.overlay },
  sheetWrap: { justifyContent: 'flex-end' },
  sheet: { backgroundColor: c.surface, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 28, maxHeight: '88%', flexShrink: 1 },
  sheetScroll: { flexShrink: 1 },
  sheetScrollContent: { paddingBottom: 8 },
  sheetHandleWrap: { paddingVertical: 8, alignItems: 'center' },
  sheetHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: c.borderDefault },
  sheetTitle: { fontSize: 17, fontWeight: '800', color: c.textPrimary, marginBottom: 16, textAlign: 'center' },
  photoPicker: { alignItems: 'center', marginBottom: 18 },
  photoCircle: { width: 80, height: 80, borderRadius: 40, backgroundColor: c.brandLight, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative' },
  photoImage: { width: 80, height: 80 },
  photoInitials: { color: c.brandDark, fontWeight: '800', fontSize: 24 },
  photoCameraBadge: { position: 'absolute', bottom: 0, right: 0, width: 26, height: 26, borderRadius: 13, backgroundColor: c.brand, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: c.surface },
  photoHint: { marginTop: 8, fontSize: 12.5, fontWeight: '700', color: c.brandDark },
  fieldLabel: { fontSize: 12.5, fontWeight: '700', color: c.textPrimary, marginBottom: 6 },
  fieldInput: { borderWidth: 1, borderColor: c.borderDefault, borderRadius: 14, padding: 12, marginBottom: 14, backgroundColor: c.inputBackground, color: c.textPrimary, fontSize: 14 },
  fieldTextArea: { minHeight: 90, textAlignVertical: 'top' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  chip: { borderWidth: 1, borderColor: c.borderDefault, borderRadius: 999, paddingHorizontal: 13, paddingVertical: 8, backgroundColor: c.inputBackground },
  chipActive: { backgroundColor: c.brand, borderColor: c.brand },
  chipText: { fontSize: 12.5, fontWeight: '700', color: c.textSecondary },
  chipTextActive: { color: '#FFFFFF' },
  segmented: { flexDirection: 'row', backgroundColor: c.skeleton, borderRadius: 14, padding: 4, gap: 4, marginBottom: 16 },
  segmentOption: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 11 },
  segmentOptionActive: { backgroundColor: c.brand },
  segmentText: { fontSize: 12.5, fontWeight: '700', color: c.textSecondary },
  segmentTextActive: { color: '#FFFFFF' },
  editMessageBox: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, padding: 12, marginBottom: 14 },
  editMessageSuccess: { backgroundColor: c.greenLight },
  editMessageError: { backgroundColor: c.dangerLight },
  saveButton: { backgroundColor: c.brand, borderRadius: 14, paddingVertical: 14, alignItems: 'center', marginBottom: 6 },
  saveButtonDisabled: { opacity: 0.6 },
  saveButtonText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
  cancelRow: { alignItems: 'center', paddingVertical: 10 },
  cancelText: { color: c.textSecondary, fontWeight: '700', fontSize: 14 },
});

/* -------------------------------------------------------------------------- */
/*                              Small components                              */
/* -------------------------------------------------------------------------- */

function PulsingClock({ color }) {
  const opacity = useMemo(() => new Animated.Value(0.4), []);
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 1, duration: 600, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0.4, duration: 600, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return (
    <Animated.View style={{ opacity }}>
      <Ionicons name="time-outline" size={13} color={color} />
    </Animated.View>
  );
}

function MessageSkeleton({ styles }) {
  const pulse = useMemo(() => new Animated.Value(0.45), []);
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 750, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 750, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  const rows = [
    { w: '58%', mine: false }, { w: '40%', mine: false }, { w: '66%', mine: true },
    { w: '34%', mine: true }, { w: '52%', mine: false }, { w: '70%', mine: true },
  ];
  return (
    <Animated.View style={[styles.skeletonWrap, { opacity: pulse }]}>
      {rows.map((row, i) => (
        <View key={i} style={[styles.skeletonBubble, row.mine ? styles.skeletonMine : styles.skeletonTheirs, { width: row.w }]} />
      ))}
    </Animated.View>
  );
}

function Segmented({ options, value, onChange, styles, colors }) {
  return (
    <View style={styles.segmented}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable key={String(option.value)} style={[styles.segmentOption, active && styles.segmentOptionActive]} onPress={() => onChange(option.value)}>
            <Ionicons name={option.icon} size={14} color={active ? '#FFFFFF' : colors.textSecondary} />
            <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function SheetRow({ icon, label, onPress, danger, styles, colors }) {
  return (
    <Pressable style={styles.actionSheetRow} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      <View style={[styles.actionSheetIconWrap, danger && styles.actionSheetIconWrapDanger]}>
        <Ionicons name={icon} size={17} color={danger ? colors.danger : colors.brandDark} />
      </View>
      <Text style={[styles.actionSheetLabel, danger && { color: colors.danger }]}>{label}</Text>
    </Pressable>
  );
}

// Small pill shown next to the sender name: icon + role label.
function RoleChip({ role, styles }) {
  return (
    <View style={[styles.roleChip, { backgroundColor: role.chipBg }]} accessibilityLabel={`${role.label} member`}>
      <Ionicons name={role.icon} size={9} color={role.chipText} />
      <Text style={[styles.roleChipText, { color: role.chipText }]}>{role.label}</Text>
    </View>
  );
}

function PollMessage({ message, mine, uid, styles, colors, voting, onVote, onViewVoters, onEdit, onToggleClosed }) {
  const poll = message.poll;
  const participants = new Set((poll.options || []).flatMap((option) => option.voterIds || [])).size;
  const totalVotes = (poll.options || []).reduce((total, option) => total + (option.voterIds?.length || 0), 0);
  const answerLabel = poll.isClosed
    ? 'Poll closed'
    : poll.multiSelect
      ? 'Select one or more answers'
      : 'Select an answer';

  return (
    <View style={styles.pollCard}>
      <View style={styles.pollHeader}>
        <View style={styles.pollIcon}><Ionicons name="bar-chart-outline" size={16} color={colors.brand} /></View>
        <Text style={[styles.pollQuestion, mine && styles.pollQuestionMine]}>{poll.question}</Text>
      </View>
      {poll.options.map((option) => {
        const count = option.voterIds?.length || 0;
        const selected = option.voterIds?.includes(uid);
        const percent = participants ? Math.round((count / participants) * 100) : 0;
        return (
          <Pressable
            key={option.id}
            disabled={voting}
            onPress={() => { if (!poll.isClosed) onVote(message, option.id); }}
            onLongPress={() => onViewVoters(option)}
            delayLongPress={350}
            accessibilityRole="button"
            accessibilityState={{ disabled: voting, selected: Boolean(selected) }}
            accessibilityLabel={`${option.text}, ${percent} percent, ${count} vote${count === 1 ? '' : 's'}${selected ? ', selected' : ''}`}
            accessibilityHint="Long press to see voters"
            style={({ pressed }) => [
              styles.pollOption,
              mine && styles.pollOptionMine,
              selected && styles.pollOptionSelected,
              selected && mine && styles.pollOptionSelectedMine,
              pressed && !voting && { opacity: 0.82 },
            ]}
          >
            <View style={[styles.pollProgress, { width: `${percent}%` }, mine && styles.pollProgressMine]} />
            <View style={styles.pollOptionContent}>
              <View style={[styles.pollChoice, mine && styles.pollChoiceMine, selected && styles.pollChoiceSelected, selected && mine && styles.pollChoiceSelectedMine]}>
                {selected ? <Ionicons name="checkmark" size={14} color={mine ? colors.brand : '#FFFFFF'} /> : null}
              </View>
              <Text style={[styles.pollOptionText, mine && styles.pollOptionTextMine]}>{option.text}</Text>
              <Text style={[styles.pollPercent, mine && styles.pollPercentMine]}>{percent}%</Text>
            </View>
          </Pressable>
        );
      })}
      <View style={styles.pollFooter}>
        <Text style={[styles.pollMeta, mine && styles.pollMetaMine]}>{participants} participant{participants === 1 ? '' : 's'} · {totalVotes} vote{totalVotes === 1 ? '' : 's'} · {answerLabel}</Text>
        {mine ? (
          <View style={styles.pollManage}>
            <Pressable onPress={() => onEdit(message)} accessibilityRole="button" accessibilityLabel="Edit poll"><Text style={[styles.pollManageText, mine && styles.pollManageTextMine]}>Edit</Text></Pressable>
            <Pressable onPress={() => onToggleClosed(message)} accessibilityRole="button" accessibilityLabel={poll.isClosed ? 'Reopen poll' : 'Close poll'}><Text style={[styles.pollManageText, mine && styles.pollManageTextMine]}>{poll.isClosed ? 'Reopen' : 'Close'}</Text></Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

// Memoised: typing in the composer no longer re-renders every bubble.
const MessageRow = React.memo(function MessageRow({
  message,
  mine,
  isFirst,
  showHeader,
  groupedNext,
  uid,
  isMember,
  styles,
  colors,
  onLongPress,
  onSwipeReply,
  onToggleReaction,
  onOpenReactions,
  onRetry,
  onOpenProfile,
  onOpenAttachment,
  onVotePoll,
  onViewPollVoters,
  onEditPoll,
  onTogglePollClosed,
  votingPollId,
  bubbleAppearance,
}) {
  const swipeX = useMemo(() => new Animated.Value(0), []);
  const scaleAnim = useMemo(() => new Animated.Value(1), []);
  const firedHaptic = useRef(false);

  const isDeleted = Boolean(message.deleted);
  const isLocal = Boolean(message.localStatus);
  const status = message.localStatus || (message.createdAt ? 'sent' : 'sending');
  const failed = status === 'failed';
  const sending = status === 'sending';
  const isSticker = message.type === 'sticker' && !isDeleted;
  const hasCbtResultCard = Boolean(message.cbtResultCard);
  const lightFooter = mine && !isSticker;
  const senderColor = useMemo(() => colorForName(message.senderName || 'Student'), [message.senderName]);
  const attachments = Array.isArray(message.attachments) ? message.attachments.filter((attachment) => attachment?.url) : [];

  // Role styling applies to the avatar always, and to the bubble for real text messages only.
  const senderRole = roleOf(message);
  const bubbleRole = senderRole && !isSticker && !isDeleted ? senderRole : null;
  const roleOnMine = Boolean(bubbleRole && mine);
  const tail = !groupedNext;
  const bubbleFill = resolveBubbleFill(bubbleAppearance);
  const bubbleInk = resolveBubbleInk(bubbleFill);
  const bubbleShape = BUBBLE_SHAPES.find((shape) => shape.key === bubbleAppearance?.shape) || BUBBLE_SHAPES[0];
  const radii = mine ? bubbleShape.radii : bubbleRadii(mine, tail);

  const reactionEntries = useMemo(
    () =>
      Object.entries(message.reactions || {})
        .filter(([, uids]) => Array.isArray(uids) && uids.length)
        .sort((a, b) => b[1].length - a[1].length),
    [message.reactions]
  );

  // The PanResponder is created once; it reads the latest props through this ref.
  const latest = useRef({});
  useEffect(() => {
    latest.current = { message, onSwipeReply, canSwipe: isMember && !isDeleted && !isLocal };
  }, [isDeleted, isLocal, isMember, message, onSwipeReply]);

  /* eslint-disable react-hooks/refs */
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          latest.current.canSwipe && Math.abs(g.dx) > 10 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderMove: (_, g) => {
          const dx = mine ? Math.min(0, g.dx) : Math.max(0, g.dx);
          const clamped = Math.max(-SWIPE_REPLY_MAX, Math.min(dx, SWIPE_REPLY_MAX));
          swipeX.setValue(clamped);
          const past = Math.abs(clamped) >= SWIPE_REPLY_THRESHOLD;
          if (past && !firedHaptic.current) {
            firedHaptic.current = true;
            Haptics.selectionAsync();
          } else if (!past) firedHaptic.current = false;
        },
        onPanResponderRelease: (_, g) => {
          const dx = mine ? Math.min(0, g.dx) : Math.max(0, g.dx);
          if (Math.abs(dx) >= SWIPE_REPLY_THRESHOLD) latest.current.onSwipeReply(latest.current.message);
          firedHaptic.current = false;
          Animated.spring(swipeX, { toValue: 0, useNativeDriver: true, bounciness: 8, speed: 16 }).start();
        },
        onPanResponderTerminate: () => {
          firedHaptic.current = false;
          Animated.spring(swipeX, { toValue: 0, useNativeDriver: true }).start();
        },
      }),
    [mine, swipeX]
  );
  /* eslint-enable react-hooks/refs */

  const replyIconOpacity = swipeX.interpolate({
    inputRange: mine ? [-SWIPE_REPLY_THRESHOLD, 0] : [0, SWIPE_REPLY_THRESHOLD],
    outputRange: mine ? [1, 0] : [0, 1],
    extrapolate: 'clamp',
  });

  const ms = getMillis(message);
  const timeText = isLocal ? timeLabel(ms) : message.createdAt ? formatShortTime(message.createdAt) : '';
  const dimColor = lightFooter ? 'rgba(255,255,255,0.75)' : colors.textTertiary;

  const footer = (
    <View style={[styles.bubbleFooter, hasCbtResultCard && { paddingHorizontal: 14, paddingBottom: 9 }]}>
      {failed ? (
        <Pressable onPress={() => onRetry(message)} hitSlop={8} style={styles.failedRow} accessibilityRole="button" accessibilityLabel="Retry sending message">
          <Ionicons name="alert-circle" size={14} color={colors.danger} />
          <Text style={styles.failedText}>Not sent · Tap to retry</Text>
        </Pressable>
      ) : (
        <>
          {message.edited && !isDeleted ? <Text style={[styles.messageTime, lightFooter && styles.messageTimeMine]}>Edited</Text> : null}
          <Text style={[styles.messageTime, lightFooter && styles.messageTimeMine]}>{sending ? 'Sending…' : timeText}</Text>
          {mine && !isDeleted ? (sending ? <PulsingClock color={dimColor} /> : <Ionicons name="checkmark" size={14} color={dimColor} />) : null}
        </>
      )}
    </View>
  );

  const showAuthorRow = (showHeader && !mine) || (isFirst && bubbleRole);

  return (
    <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs, !groupedNext && styles.rowEnd]} {...panResponder.panHandlers}>
      <Animated.View pointerEvents="none" style={[mine ? styles.swipeReplyIconMine : styles.swipeReplyIconTheirs, { opacity: replyIconOpacity }]}>
        <Ionicons name="arrow-undo" size={18} color={colors.brand} />
      </Animated.View>

      {!mine ? (
        <Pressable style={styles.avatarSlot} onPress={() => message.senderId && onOpenProfile(message.senderId)} disabled={!message.senderId} accessibilityRole="button" accessibilityLabel={`Open ${message.senderName || 'student'}'s profile`}>
          {showHeader ? (
            <View style={[styles.avatarRing, senderRole && { borderColor: senderRole.chipBg }]}>
              <View style={[styles.avatar, { backgroundColor: senderColor }]}>
                {message.senderAvatar ? (
                  <Image source={{ uri: message.senderAvatar }} style={styles.avatarImage} />
                ) : (
                  <Text style={styles.avatarText}>{initialsForName(message.senderName || 'S')}</Text>
                )}
              </View>
              {senderRole ? (
                <View style={[styles.avatarBadge, { backgroundColor: senderRole.chipBg }]}>
                  <Ionicons name={senderRole.icon} size={8} color={senderRole.chipText} />
                </View>
              ) : null}
            </View>
          ) : null}
        </Pressable>
      ) : null}

      <Animated.View style={[styles.bubbleColumn, hasCbtResultCard && styles.resultBubbleColumn, mine && bubbleAppearance?.width === 'wide' && { maxWidth: '90%' }, message.type === 'poll' && styles.pollBubbleColumn, { transform: [{ translateX: swipeX }, { scale: scaleAnim }] }]}>
        <Pressable
          onLongPress={() => onLongPress(message)}
          onPressIn={() => Animated.spring(scaleAnim, { toValue: 0.98, useNativeDriver: true, speed: 40, bounciness: 4 }).start()}
          onPressOut={() => Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true, speed: 30, bounciness: 4 }).start()}
          delayLongPress={250}
          accessibilityLabel={`${message.senderName || 'Student'}: ${messagePreview(message)}`}
          style={[
            styles.bubble,
            mine ? styles.bubbleMine : styles.bubbleTheirs,
            radii,
            mine && bubbleAppearance?.density === 'compact' && { paddingHorizontal: 10, paddingVertical: 6 },
            isSticker && styles.bubbleSticker,
            hasCbtResultCard && styles.resultBubble,
            bubbleRole && [
              styles.bubbleRole,
              { borderColor: bubbleRole.border, shadowColor: bubbleRole.glow },
              roleOnMine && bubbleRole.mineBg && { backgroundColor: bubbleRole.mineBg },
            ],
            mine && !isSticker && { backgroundColor: bubbleFill.gradient ? 'transparent' : bubbleFill.color },
            failed && styles.bubbleFailed,
            sending && styles.pendingDim,
          ]}
        >
          {mine && !isSticker && bubbleFill.gradient ? (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, radii, { overflow: 'hidden' }]}>
              <LinearGradient colors={bubbleFill.gradient} style={StyleSheet.absoluteFill} />
            </View>
          ) : null}
          {mine && !isSticker && bubbleShape.accents ? (
            <BubbleShapeAccents
              shape={bubbleShape.key}
              color={bubbleFill.gradient ? bubbleFill.gradient[0] : bubbleFill.color}
            />
          ) : null}
          {/* Tinted wash (theirs only) + top sheen make the role bubble read as a premium surface. */}
          {bubbleRole && !mine ? (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, radii, { backgroundColor: bubbleRole.tint }]} />
          ) : null}
          {bubbleRole ? <View pointerEvents="none" style={[styles.roleSheen, { backgroundColor: bubbleRole.sheen }]} /> : null}

          {showAuthorRow ? (
            <View style={[styles.authorRow, mine && styles.authorRowMine]}>
              {showHeader && !mine ? (
                <Text style={[styles.messageAuthor, { color: senderRole ? senderRole.accent : senderColor }]} numberOfLines={1}>
                  {message.senderName || 'Student'}
                </Text>
              ) : null}
              {bubbleRole && isFirst ? <RoleChip role={bubbleRole} styles={styles} /> : null}
            </View>
          ) : null}

          {message.replyTo ? (
            <View style={[styles.replyBlock, lightFooter ? styles.replyBlockMine : styles.replyBlockTheirs]}>
              <Text style={[styles.replyAuthor, lightFooter && styles.replyAuthorMine]}>{message.replyTo.senderName || 'Student'}</Text>
              <Text style={[styles.replyText, lightFooter && styles.replyTextMine]} numberOfLines={2}>{message.replyTo.text || ''}</Text>
            </View>
          ) : null}

          {isDeleted ? (
            <Text style={[styles.messageBody, mine && styles.messageBodyMine, mine && bubbleInk && { color: bubbleInk.text, fontSize: bubbleAppearance?.fontSize }, styles.messageDeleted]}>This message was deleted</Text>
          ) : message.type === 'sticker' ? (
            <View style={sending ? styles.pendingDim : null}>
              <StickerMessage message={message} isMine={mine} onLongPress={() => onLongPress(message)} onDelete={() => onLongPress(message)} />
            </View>
          ) : message.type === 'poll' && message.poll ? (
            <PollMessage message={message} mine={mine} uid={uid} styles={styles} colors={colors} voting={votingPollId === message.id} onVote={onVotePoll} onViewVoters={onViewPollVoters} onEdit={onEditPoll} onToggleClosed={onTogglePollClosed} />
          ) : (
            <>
            <Text style={[styles.messageBody, mine && styles.messageBodyMine, mine && bubbleInk && { color: bubbleInk.text }, mine && { fontSize: bubbleAppearance?.fontSize || DEFAULT_BUBBLE_APPEARANCE.fontSize }]}>
              {message.text ? renderLinkedText(message.text, mine, colors) : '📎 Attachment'}
            </Text>
            {message.cbtResultCard ? <CBTResultShareCard result={message.cbtResultCard} /> : null}
            </>
          )}

          {!isDeleted && message.type !== 'sticker' && message.type !== 'poll' ? attachments.map((attachment, index) => {
            const kind = attachmentKind(attachment);
            const media = { ...attachment, kind, authorName: message.senderName };
            if (kind === 'image') {
              return <Pressable key={`${attachment.url}-${index}`} onPress={() => onOpenAttachment(media)} onLongPress={() => onLongPress(message)} delayLongPress={220} style={styles.chatAttachment} accessibilityRole="imagebutton" accessibilityLabel="Open image attachment"><Image source={{ uri: attachment.url }} style={styles.chatAttachmentImage} resizeMode="cover" /></Pressable>;
            }
            if (kind === 'video') {
              return <Pressable key={`${attachment.url}-${index}`} onPress={() => onOpenAttachment(media)} onLongPress={() => onLongPress(message)} delayLongPress={220} style={[styles.chatAttachment, styles.chatAttachmentVideo]} accessibilityRole="button" accessibilityLabel="Play video attachment"><Ionicons name="play-circle" size={42} color={mine ? '#FFFFFF' : colors.brand} /><Text style={[styles.messageTime, mine && styles.messageTimeMine]} numberOfLines={1}>{attachment.name || 'Video'}</Text></Pressable>;
            }
            return <Pressable key={`${attachment.url}-${index}`} onPress={() => onOpenAttachment(media)} onLongPress={() => onLongPress(message)} delayLongPress={220} style={[styles.chatAttachment, styles.chatAttachmentDocument]} accessibilityRole="button" accessibilityLabel={`Open ${attachment.name || 'document'}`}><Ionicons name="document-text-outline" size={23} color={mine ? '#FFFFFF' : colors.brand} /><View style={{ flex: 1 }}><Text style={[styles.chatAttachmentName, mine && styles.messageBodyMine]} numberOfLines={1}>{attachment.name || 'Document'}</Text><Text style={[styles.chatAttachmentMeta, mine && styles.messageTimeMine]}>{formatFileSize(attachment.size) || 'Document'}</Text></View></Pressable>;
          }) : null}

          {footer}
        </Pressable>

        {reactionEntries.length ? (
          <View style={[styles.reactionsRow, mine && styles.reactionsRowMine]}>
            {reactionEntries.map(([emoji, uids]) => {
              const reactedByMe = uid ? uids.includes(uid) : false;
              return (
                <Pressable
                  key={emoji}
                  style={[styles.reactionPill, reactedByMe && styles.reactionPillActive]}
                  onPress={() => onToggleReaction(message, emoji)}
                  onLongPress={() => onOpenReactions(message.reactions, 'Message reactions')}
                  hitSlop={4}
                  accessibilityRole="button"
                  accessibilityLabel={`${emoji} ${uids.length}${reactedByMe ? ', you reacted' : ''}. Long press to see who reacted.`}
                >
                  <Text style={styles.reactionEmoji}>{emoji}</Text>
                  <Text style={[styles.reactionCount, reactedByMe && styles.reactionCountActive]}>{uids.length}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </Animated.View>
    </View>
  );
});

/* -------------------------------------------------------------------------- */
/*                                    Screen                                  */
/* -------------------------------------------------------------------------- */

export default function GroupDetailPage() {
  const { groupId: rawGroupId } = useLocalSearchParams();
  const groupId = Array.isArray(rawGroupId) ? rawGroupId[0] : rawGroupId;
  // Remount per group so no state leaks between groups.
  return <GroupDetailScreen key={groupId} groupId={groupId} />;
}

function GroupDetailScreen({ groupId }) {
  const { hubType: sharedHubType, hubId: sharedHubId } = useLocalSearchParams();
  const router = useRouter();
  const { user, profile, updateProfile } = useAuth();
  const { colors, isDark } = useTheme();
  const styles = useThemeStyles(createStyles);
  const uid = user?.uid;
  const cacheKey = `${uid || 'anon'}:${groupId}`;

  const cachedGroup = GROUP_CACHE.get(cacheKey);
  const cachedMessages = MESSAGE_CACHE.get(groupId);

  const [group, setGroup] = useState(cachedGroup?.group || null);
  const [membership, setMembership] = useState(cachedGroup?.membership || null);
  const [joinRequests, setJoinRequests] = useState(cachedGroup?.joinRequests || []);
  const [messages, setMessages] = useState(cachedMessages?.messages || []);
  const [pending, setPending] = useState([]); // optimistic outgoing messages
  const [messageCursor, setMessageCursor] = useState(cachedMessages?.cursor || null);
  const [hasMoreMessages, setHasMoreMessages] = useState(cachedMessages ? cachedMessages.hasMore : true);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(!cachedMessages);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(!cachedGroup);
  const [busy, setBusy] = useState(false);
  const [requestSent, setRequestSent] = useState(() => REQUESTED_CACHE.has(`${uid || 'anon'}:${groupId}`));
  const [processingRequestId, setProcessingRequestId] = useState(null);
  const [draft, setDraft] = useState(() => DRAFT_CACHE.get(groupId) || '');
  const [chatAttachment, setChatAttachment] = useState(null);
  const [chatUploading, setChatUploading] = useState(false);
  const [stickerPickerVisible, setStickerPickerVisible] = useState(false);
  const [reactionPickerMessage, setReactionPickerMessage] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [editingMessage, setEditingMessage] = useState(null);
  const [editText, setEditText] = useState('');
  const [toast, setToast] = useState('');
  const [pollVisible, setPollVisible] = useState(false);
  const [pollEditing, setPollEditing] = useState(null);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState(['', '']);
  const [pollMultiSelect, setPollMultiSelect] = useState(false);
  const [pollSubmitting, setPollSubmitting] = useState(false);
  const [votingPollId, setVotingPollId] = useState(null);
  const [pollVoterViewer, setPollVoterViewer] = useState(null);
  const [activeTab, setActiveTab] = useState('Chat');
  const [posts, setPosts] = useState([]);
  const [members, setMembers] = useState([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [mediaFilter, setMediaFilter] = useState('all');
  const [viewerMedia, setViewerMedia] = useState(null);
  const [postDraft, setPostDraft] = useState('');
  const [postAttachment, setPostAttachment] = useState(null);
  const [posting, setPosting] = useState(false);
  const [editingPost, setEditingPost] = useState(null);
  const [editPostText, setEditPostText] = useState('');
  const [savingPostEdit, setSavingPostEdit] = useState(false);
  const [composerToolsVisible, setComposerToolsVisible] = useState(false);
  const [hubSchedules, setHubSchedules] = useState([]);
  const [hubAnnouncements, setHubAnnouncements] = useState([]);
  const [hubAssignments, setHubAssignments] = useState([]);
  const [assignmentProgress, setAssignmentProgress] = useState([]);
  const [assignmentProgressUpdating, setAssignmentProgressUpdating] = useState({});
  const [attendanceSessions, setAttendanceSessions] = useState([]);
  const [attendanceRecords, setAttendanceRecords] = useState([]);
  const [attendanceIdentifiers, setAttendanceIdentifiers] = useState([]);
  const [hubTables, setHubTables] = useState([]);
  const [selectedHubTable, setSelectedHubTable] = useState(null);
  const [hubTableRows, setHubTableRows] = useState([]);
  const [hubPermissions, setHubPermissions] = useState([]);
  const [hubEditor, setHubEditor] = useState(null);
  const [hubEditing, setHubEditing] = useState(null);
  const [hubSubmitting, setHubSubmitting] = useState(false);
  const [scheduleCourseCode, setScheduleCourseCode] = useState('');
  const [scheduleTitle, setScheduleTitle] = useState('');
  const [scheduleVenue, setScheduleVenue] = useState('');
  const [scheduleStartDate, setScheduleStartDate] = useState(() => new Date(Date.now() + 86400000));
  const [scheduleStartTime, setScheduleStartTime] = useState(() => new Date(Date.now() + 86400000));
  const [scheduleEndTime, setScheduleEndTime] = useState(() => new Date(Date.now() + 86400000 + 60 * 60 * 1000));
  const [schedulePicker, setSchedulePicker] = useState(null);
  const [scheduleType, setScheduleType] = useState('Lecture');
  const [scheduleNotes, setScheduleNotes] = useState('');
  const [scheduleReminders, setScheduleReminders] = useState(true);
  const [announcementTitle, setAnnouncementTitle] = useState('');
  const [announcementDescription, setAnnouncementDescription] = useState('');
  const [announcementImportant, setAnnouncementImportant] = useState(false);
  const [announcementCategory, setAnnouncementCategory] = useState('General');
  const [assignmentTitle, setAssignmentTitle] = useState('');
  const [assignmentDescription, setAssignmentDescription] = useState('');
  const [assignmentDueAt, setAssignmentDueAt] = useState(() => new Date(Date.now() + 7 * 86400000));
  const [assignmentPriority, setAssignmentPriority] = useState('normal');
  const [assignmentPickerOpen, setAssignmentPickerOpen] = useState(false);
  const [assignmentAttachment, setAssignmentAttachment] = useState(null);
  const [assignmentAttachmentPreparing, setAssignmentAttachmentPreparing] = useState(false);
  const [attendanceTitle, setAttendanceTitle] = useState('');
  const [attendanceIdentifierLabel, setAttendanceIdentifierLabel] = useState('Matric number');
  const [attendanceDate, setAttendanceDate] = useState(() => new Date());
  const [attendancePickerOpen, setAttendancePickerOpen] = useState(false);
  const [attendanceCheckIn, setAttendanceCheckIn] = useState(null);
  const [attendanceIdentifierValue, setAttendanceIdentifierValue] = useState('');
  const [attendanceCheckingIn, setAttendanceCheckingIn] = useState(false);
  const [tableTitle, setTableTitle] = useState('');
  const [tableColumns, setTableColumns] = useState(['Item', 'Details']);
  const [tableFirstValue, setTableFirstValue] = useState('');
  const [tableSecondValue, setTableSecondValue] = useState('');
  const [tableColumnName, setTableColumnName] = useState('');
  const [tableRowValues, setTableRowValues] = useState({});

  const checkInToAttendance = (targetGroupId, sessionId) => {
    const session = attendanceSessions.find((item) => item.id === sessionId);
    if (!session) return;
    setAttendanceCheckIn(session);
    setAttendanceIdentifierValue('');
  };

  const chooseQuickScheduleTime = (hour) => {
    const start = new Date(scheduleStartTime);
    start.setHours(hour, 0, 0, 0);
    const end = new Date(start);
    end.setHours(hour + 1, 0, 0, 0);
    setScheduleStartTime(start);
    setScheduleEndTime(end);
  };

  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [newBelow, setNewBelow] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [activeMessage, setActiveMessage] = useState(null);
  const [reactionViewer, setReactionViewer] = useState(null);
  const [readReceiptViewer, setReadReceiptViewer] = useState(null);
  const [groupOptionsVisible, setGroupOptionsVisible] = useState(false);
  const [groupShareVisible, setGroupShareVisible] = useState(false);
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);
    const [shareFriendPickerVisible, setShareFriendPickerVisible] = useState(false);
    const [shareFriendSearch, setShareFriendSearch] = useState('');
    const [shareFriendRows, setShareFriendRows] = useState([]);
    const [shareFriendsLoading, setShareFriendsLoading] = useState(false);
    const [sharingFriendId, setSharingFriendId] = useState('');
    const [hubShareItem, setHubShareItem] = useState(null);
    const [shareFeedVisible, setShareFeedVisible] = useState(false);
    const [shareFeedCaption, setShareFeedCaption] = useState('');
    const [shareFeedAudience, setShareFeedAudience] = useState('friends');
    const [shareFeedSubmitting, setShareFeedSubmitting] = useState(false);
    const [shareTheme, setShareTheme] = useState('campus');
  const [bubbleCustomizerVisible, setBubbleCustomizerVisible] = useState(false);
  const [bubbleAppearanceDraft, setBubbleAppearanceDraft] = useState(() => normalizeBubbleAppearance(profile?.chatBubbleAppearance));
  const [appearanceSaving, setAppearanceSaving] = useState(false);

  const [editVisible, setEditVisible] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCategory, setEditCategory] = useState('Academics');
  const [editPrivacy, setEditPrivacy] = useState('public');
  const [editAllowMemberMessages, setEditAllowMemberMessages] = useState(true);
  const [editAllowMemberInvites, setEditAllowMemberInvites] = useState(true);
  const [editRequireApproval, setEditRequireApproval] = useState(true);
  const [editWelcomeMessage, setEditWelcomeMessage] = useState('');
  const [editPhotoUri, setEditPhotoUri] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [editMessage, setEditMessage] = useState('');
  const [editMessageType, setEditMessageType] = useState('success');

  const messageActionsSheet = useDraggableSheet(() => setActiveMessage(null));
  const groupOptionsSheet = useDraggableSheet(() => setGroupOptionsVisible(false));
  const editSheet = useDraggableSheet(() => setEditVisible(false));

  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const nearBottomRef = useRef(true);
  const loadingOlderRef = useRef(false);
  const lastKeyRef = useRef(null);
  const messagesRef = useRef(messages);
  const syncedAtRef = useRef(cachedMessages?.ts || 0);
  const cursorReadyRef = useRef(Boolean(cachedMessages)); // do we know where "older" starts?
  const editCloseTimer = useRef(null);
  const toastTimer = useRef(null);
  const scrollTimer = useRef(null);
  const olderTimer = useRef(null);
  const handleScrollRef = useRef(null);
  const viewedPostsRef = useRef(new Set());
  const readReceiptAttemptIdsRef = useRef(new Set());
  const toastOpacity = useMemo(() => new Animated.Value(0), []);
  const sendScale = useMemo(() => new Animated.Value(1), []);
  const scrollY = useMemo(() => new Animated.Value(0), []);

  /* ---------------------------- Derived values --------------------------- */

  const groupPhotoUrl = group?.photoURL || group?.avatarUrl || group?.coverUrl || group?.avatar?.url || group?.avatar?.secure_url || '';
  const isOwnerOrAdmin = computeIsAdmin(group, membership, uid);
  const isMember = Boolean(isOwnerOrAdmin || membership);
  const sharedHubNoticeRef = useRef('');

  useEffect(() => {
    if (!sharedHubType || !sharedHubId || !group?.id) return;
    if (!isMember) {
      const key = `${sharedHubType}:${sharedHubId}:join`;
      if (sharedHubNoticeRef.current !== key) {
        sharedHubNoticeRef.current = key;
        Alert.alert('Join this group first', 'This shared group item is for members only. Join the group to view it.');
      }
      return;
    }
    const tabs = { schedule: 'Schedule', announcement: 'Updates', assignment: 'Assignments', attendance: 'Attendance', table: 'Tables' };
    if (tabs[sharedHubType]) setActiveTab(tabs[sharedHubType]);
  }, [group?.id, isMember, sharedHubId, sharedHubType]);
  const isAdmin = isOwnerOrAdmin;
  const canInvite = Boolean(isAdmin || (isMember && group?.allowMemberInvites !== false));
  const canSendMessages = Boolean(isAdmin || (isMember && group?.allowMemberMessages !== false));
  const activeText = editingMessage ? editText : draft;
  const canSubmit = Boolean(activeText.trim() || chatAttachment) && canSendMessages && !chatUploading;
  const bubbleAppearance = normalizeBubbleAppearance(profile?.chatBubbleAppearance);
  const chatWallpaper = resolveChatBackground(bubbleAppearance);
  const nearLimit = activeText.length > MAX_LENGTH * 0.85;
  const pollHasVotes = Boolean(pollEditing?.poll?.options?.some((option) => (option.voterIds || []).length));
  const canSubmitPoll = Boolean(pollQuestion.trim() && pollOptions.filter((option) => option.trim()).length >= 2) && !pollSubmitting;
  const myHubPermissions = hubPermissions.find((item) => item.memberId === uid)?.permissions || [];
  const canManageSchedules = isOwnerOrAdmin || myHubPermissions.includes('schedules');
  const canManageAnnouncements = isOwnerOrAdmin || myHubPermissions.includes('announcements');
  const canManageAssignments = isOwnerOrAdmin || myHubPermissions.includes('assignments');
  const canManageAttendance = isOwnerOrAdmin || myHubPermissions.includes('attendance');
  const canManageTables = isOwnerOrAdmin || myHubPermissions.includes('tables');

  const groupTabs = useMemo(() => [
    { key: 'Updates', icon: 'megaphone-outline', label: 'Updates' },
    { key: 'Chat', icon: 'chatbubble-outline', label: 'Chat' },
    { key: 'Hub', icon: 'grid-outline', label: 'Group Hub' },
    { key: 'Schedule', icon: 'calendar-outline', label: 'Schedule' },
    { key: 'Assignments', icon: 'clipboard-outline', label: 'Tasks' },
    { key: 'Attendance', icon: 'checkbox-outline', label: 'Attendance' },
    { key: 'Tables', icon: 'grid-outline', label: 'Tables' },
    { key: 'Tools', icon: 'construct-outline', label: 'Tools' },
    { key: 'Members', icon: 'people-outline', label: 'Members', count: Number(group?.memberCount || members.length || 0) },
    { key: 'Media', icon: 'images-outline', label: 'Media' },
    { key: 'Files', icon: 'document-text-outline', label: 'Files' },
    { key: 'About', icon: 'information-circle-outline', label: 'About' },
  ], [group?.memberCount, members.length]);

  useEffect(() => {
    if (!groupId || !isMember) return undefined;
    const stopSchedules = listenGroupSchedules(groupId, setHubSchedules);
    const stopAnnouncements = listenGroupAnnouncements(groupId, setHubAnnouncements);
    const stopPermissions = listenGroupHubPermissions(groupId, setHubPermissions);
    const stopAssignments = listenGroupAssignments(groupId, setHubAssignments);
    const stopAssignmentProgress = listenAssignmentProgress(groupId, setAssignmentProgress);
    const stopAttendanceSessions = listenGroupAttendanceSessions(groupId, setAttendanceSessions);
    const stopAttendanceRecords = listenGroupAttendanceRecords(groupId, setAttendanceRecords);
    const stopAttendanceIdentifiers = canManageAttendance
      ? listenGroupAttendanceIdentifiers(groupId, setAttendanceIdentifiers)
      : () => setAttendanceIdentifiers([]);
    const stopTables = listenGroupTables(groupId, setHubTables);
    return () => { stopSchedules(); stopAnnouncements(); stopPermissions(); stopAssignments(); stopAssignmentProgress(); stopAttendanceSessions(); stopAttendanceRecords(); stopAttendanceIdentifiers(); stopTables(); };
  }, [groupId, isMember, canManageAttendance]);

  useEffect(() => {
    if (!groupId || !selectedHubTable?.id) { setHubTableRows([]); return undefined; }
    return listenGroupTableRows(groupId, selectedHubTable.id, setHubTableRows);
  }, [groupId, selectedHubTable?.id]);

  useEffect(() => {
    if (!hubTables.length) { setSelectedHubTable(null); return; }
    if (!selectedHubTable || !hubTables.some((item) => item.id === selectedHubTable.id)) setSelectedHubTable(hubTables[0]);
  }, [hubTables, selectedHubTable]);

  useEffect(() => {
    if (!groupId || !isMember || !['Media', 'Files'].includes(activeTab)) return undefined;
    return listenGroupPosts(groupId, setPosts);
  }, [groupId, isMember, activeTab]);

  useEffect(() => {
    viewedPostsRef.current = new Set();
  }, [groupId]);

  useEffect(() => {
    if (activeTab !== 'Feed' || !groupId || !uid || !isMember || !posts.length) return;
    posts.forEach((post) => {
      if (!post?.id || viewedPostsRef.current.has(post.id)) return;
      viewedPostsRef.current.add(post.id);
      recordGroupPostView(groupId, post.id, uid).catch(() => {
        viewedPostsRef.current.delete(post.id);
      });
    });
  }, [activeTab, groupId, isMember, posts, uid]);

  useEffect(() => {
    if (!groupId || !isMember || !['Members', 'Tools'].includes(activeTab)) return;
    listGroupMembers(groupId).then(setMembers).catch(() => setMembers([]));
  }, [groupId, isMember, activeTab]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Messages shown = server messages + optimistic ones that the server hasn't echoed back yet.
  const displayMessages = useMemo(() => {
    if (!pending.length) return messages;
    const live = pending.filter((p) => !hasServerEcho(p, messages));
    return live.length ? sortMessages([...messages, ...live]) : messages;
  }, [messages, pending]);

  const sharedMedia = useMemo(() => {
    const fromMessages = displayMessages.flatMap((message) =>
      (message.attachments || []).filter((attachment) => attachment?.url).map((attachment, index) => ({
        ...attachment,
        id: `message-${message.id}-${index}`,
        kind: attachmentKind(attachment),
        authorName: message.senderName || 'Student',
        createdAt: message.createdAt,
      }))
    );
    const fromPosts = posts.flatMap((post) =>
      (post.attachments || []).filter((attachment) => attachment?.url).map((attachment, index) => ({
        ...attachment,
        id: `post-${post.id}-${index}`,
        kind: attachmentKind(attachment),
        authorName: post.authorName || 'Student',
        createdAt: post.createdAt,
      }))
    );
    const links = displayMessages.flatMap((message) =>
      urlsInText(message.text).map((url, index) => ({
        id: `link-${message.id}-${index}`,
        url: /^https?:\/\//i.test(url) ? url : `https://${url}`,
        name: url,
        kind: 'link',
        authorName: message.senderName || 'Student',
        createdAt: message.createdAt,
      }))
    );
    return [...fromMessages, ...fromPosts, ...links].sort((left, right) => getMillis(right) - getMillis(left));
  }, [displayMessages, posts]);

  const listData = useMemo(() => {
    if (!isMember) return [];
    const out = [];
    let prevMs = 0;
    displayMessages.forEach((message, index) => {
      const ms = getMillis(message);
      if (ms && (!prevMs || !isSameDay(ms, prevMs))) {
        out.push({ kind: 'date', key: `date-${startOfDay(ms)}`, label: dayLabel(ms) });
      }
      if (ms) prevMs = ms;
      const mine = message.senderId === uid;
      const isFirst = !inSameGroup(displayMessages[index - 1], message);
      out.push({
        kind: 'message',
        key: message.id,
        message,
        mine,
        isFirst,
        showHeader: !mine && isFirst,
        groupedNext: inSameGroup(message, displayMessages[index + 1]),
      });
    });
    return out;
  }, [displayMessages, isMember, uid]);

  // A message is marked read only after it has reached this member's loaded
  // conversation view. The write is idempotent and never alters other users' receipts.
  useEffect(() => {
    if (!groupId || !uid || !isMember || !messages.length) return;
    const unread = messages.filter((message) => (
      message?.id &&
      !message.localStatus &&
      !message.deleted &&
      message.senderId !== uid &&
      !message.readBy?.[uid] &&
      !readReceiptAttemptIdsRef.current.has(message.id)
    ));
    if (!unread.length) return;
    unread.forEach((message) => readReceiptAttemptIdsRef.current.add(message.id));
    recordGroupMessageReads(groupId, unread, uid).catch(() => {
      unread.forEach((message) => readReceiptAttemptIdsRef.current.delete(message.id));
    });
  }, [groupId, isMember, messages, uid]);

  // Opening a group means its notification-level unread state has been seen.
  // Individual message receipts above still preserve the detailed read status.
  useEffect(() => {
    if (!groupId || !uid || !isMember || activeTab !== 'Chat') return;
    markGroupMessageNotificationsRead(groupId, uid).catch((error) => {
      console.warn('Could not clear group message notifications:', error?.message || error);
    });
  }, [activeTab, groupId, isMember, uid]);

  const reactionPeople = useMemo(() => {
    if (!reactionViewer) return [];
    const people = new Map();
    const addPerson = (id, person = {}) => {
      if (!id) return;
      people.set(String(id), {
        id: String(id),
        name: person.name || person.displayName || person.fullName || person.senderName || 'Group member',
        avatar: person.avatar || person.avatarUrl || person.photoURL || person.senderAvatar || '',
      });
    };
    addPerson(uid, { name: profile?.displayName || profile?.name || user?.displayName || 'You', avatar: profile?.avatar || profile?.photoURL || user?.photoURL });
    members.forEach((member) => addPerson(member.uid || member.id, member));
    messages.forEach((message) => addPerson(message.senderId, message));
    posts.forEach((post) => addPerson(post.authorId, post));

    return reactionViewer.reactorIds.map((id) => {
      const emojis = Object.entries(reactionViewer.reactions || {})
        .filter(([, ids]) => Array.isArray(ids) && ids.includes(id))
        .map(([emoji]) => emoji);
      return { ...(people.get(String(id)) || { id: String(id), name: 'Group member', avatar: '' }), emojis };
    });
  }, [reactionViewer, uid, profile, user, members, messages, posts]);

  const readReceiptPeople = useMemo(() => {
    if (!readReceiptViewer) return [];
    const directory = new Map(members.map((member) => [String(member.uid || member.id), member]));
    return readReceiptViewer.readerIds.map((readerId) => {
      const member = directory.get(String(readerId)) || {};
      const readAt = readReceiptViewer.readBy?.[readerId];
      return {
        id: String(readerId),
        name: String(readerId) === uid ? 'You' : member.name || member.displayName || member.username || 'Group member',
        avatar: member.avatar || member.avatarUrl || member.photoURL || '',
        readAt: formatShortTime(readAt),
      };
    });
  }, [readReceiptViewer, members, uid]);

  const pollVoterPeople = useMemo(() => {
    if (!pollVoterViewer) return [];
    const directory = new Map(members.map((member) => [String(member.uid || member.id), member]));
    return pollVoterViewer.voterIds.map((id) => {
      const member = directory.get(String(id)) || {};
      return {
        id: String(id),
        name: String(id) === uid ? 'You' : member.name || member.displayName || member.username || 'Group member',
        avatar: member.avatar || member.avatarUrl || member.photoURL || '',
      };
    });
  }, [pollVoterViewer, members, uid]);

  /* ------------------------------- Utilities ------------------------------ */

  const showToast = useCallback((text) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    Animated.timing(toastOpacity, { toValue: 1, duration: 160, useNativeDriver: true }).start();
    toastTimer.current = setTimeout(() => {
      Animated.timing(toastOpacity, { toValue: 0, duration: 220, useNativeDriver: true }).start(() => setToast(''));
    }, 2200);
  }, [toastOpacity]);

  const openBubbleCustomizer = () => {
    setBubbleAppearanceDraft(bubbleAppearance);
    setGroupOptionsVisible(false);
    setBubbleCustomizerVisible(true);
  };

  const saveBubbleCustomizer = async () => {
    if (appearanceSaving) return;
    if (bubbleAppearanceDraft.preset === 'custom' && !isHexColor(bubbleAppearanceDraft.customColor)) {
      Alert.alert('Invalid color', 'Enter a six-digit HEX color before saving.');
      return;
    }
    setAppearanceSaving(true);
    try {
      await updateProfile({ chatBubbleAppearance: normalizeBubbleAppearance(bubbleAppearanceDraft) });
      setBubbleCustomizerVisible(false);
      showToast('Chat appearance saved for all your chats');
    } catch (error) {
      Alert.alert('Appearance not saved', error?.message || 'Please try again when you are connected.');
    } finally {
      setAppearanceSaving(false);
    }
  };

  const scrollToLatest = useCallback((animated = true) => {
    clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => scrollRef.current?.scrollToEnd?.({ animated }), 60);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(editCloseTimer.current);
      clearTimeout(toastTimer.current);
      clearTimeout(scrollTimer.current);
      clearTimeout(olderTimer.current);
    },
    []
  );

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => {
      setKeyboardVisible(true);
      if (nearBottomRef.current) scrollToLatest(true);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [scrollToLatest]);

  // Little "pop" on the send button when it becomes active.
  useEffect(() => {
    Animated.spring(sendScale, { toValue: canSubmit ? 1 : 0.92, useNativeDriver: true, friction: 6, tension: 160 }).start();
  }, [canSubmit, sendScale]);

  /* -------------------------------- Loading ------------------------------- */

  // Group doc + membership (+ join requests for admins). Served from cache when fresh;
  // `force` is used after actions that really change membership.
  const load = useCallback(
    async (force = false) => {
      if (!groupId) return;
      const cached = GROUP_CACHE.get(cacheKey);
      if (!force && cached && Date.now() - cached.ts < GROUP_CACHE_TTL_MS) return;
      // No uid yet (auth still hydrating) -> don't pay for a membership read that can't succeed.
      const [groupData, memberData] = await Promise.all([getGroup(groupId), uid ? getMembership(groupId, uid) : null]);
      let requests = [];
      if (groupData && computeIsAdmin(groupData, memberData, uid)) {
        const result = await listGroupJoinRequests(groupId, 20);
        requests = Array.isArray(result?.items) ? result.items : Array.isArray(result) ? result : [];
      }
      putCache(GROUP_CACHE, cacheKey, { group: groupData, membership: memberData, joinRequests: requests, ts: Date.now() });
      setGroup(groupData);
      setMembership(memberData);
      setJoinRequests(requests);
    },
    [groupId, uid, cacheKey]
  );

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        await load();
      } catch {
        // keep the existing error states unchanged for the caller
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [load]);

  // Restore messages from local AsyncStorage when mounting if memory cache is empty
  useEffect(() => {
    if (!groupId || messages.length) return;
    AsyncStorage.getItem(`@unihelp_group_${groupId}`).then((raw) => {
      if (raw) {
        try {
          const stored = JSON.parse(raw);
          if (Array.isArray(stored) && stored.length) {
            setMessages((prev) => (prev.length ? prev : stored));
            setMessagesLoading(false);
          }
        } catch {}
      }
    }).catch(() => {});
  }, [groupId, messages.length]);

  // Keep the cache in sync with local changes (optimistic edits, approved requests) without extra reads.
  useEffect(() => {
    if (!group) return;
    const prev = GROUP_CACHE.get(cacheKey);
    putCache(GROUP_CACHE, cacheKey, { group, membership, joinRequests, ts: prev?.ts || Date.now() });
  }, [group, membership, joinRequests, cacheKey]);

  // Persist loaded messages so re-entering the group is instant.
  useEffect(() => {
    if (messagesLoading && !messages.length) return;
    if (messages.length > MESSAGE_CACHE_MAX) {
      MESSAGE_CACHE.delete(groupId);
      return;
    }
    putCache(MESSAGE_CACHE, groupId, { messages, cursor: messageCursor, hasMore: hasMoreMessages, ts: syncedAtRef.current });
    if (messages.length) {
      AsyncStorage.setItem(`@unihelp_group_${groupId}`, JSON.stringify(messages.slice(-80))).catch(() => {});
    }
  }, [messages, messageCursor, hasMoreMessages, messagesLoading, groupId]);

  const loadOlderMessages = useCallback(async () => {
    if (!groupId || !isMember || !hasMoreMessages || loadingOlderRef.current || !messageCursor) return;
    loadingOlderRef.current = true;
    setLoadingOlderMessages(true);
    try {
      const result = await loadOlderGroupMessages(groupId, messageCursor);
      const older = Array.isArray(result?.messages) ? result.messages : [];
      if (older.length) {
        setMessages((prev) => mergeMessages(prev, older));
        setMessageCursor(result.cursor || null);
      }
      setHasMoreMessages(Boolean(result?.hasMore));
    } catch (error) {
      console.log('Failed to fetch older group messages', error);
    } finally {
      setLoadingOlderMessages(false);
      // Hold the guard so auto-stick-to-bottom doesn't fight the prepend.
      clearTimeout(olderTimer.current);
      olderTimer.current = setTimeout(() => {
        loadingOlderRef.current = false;
      }, 350);
    }
  }, [groupId, hasMoreMessages, isMember, messageCursor]);

  // Live messages.
  //  - Cached messages are shown instantly and the listener revalidates them: NO separate page read.
  //  - A page is fetched only when nothing is cached (we need its cursor for "load older"),
  //    or when the listener's window doesn't overlap a very old cache (gap -> rebuild).
  useEffect(() => {
    if (!groupId || !isMember) return undefined;
    let cancelled = false;
    let firstSnapshot = true;

    const fetchFirstPage = async (rebuild = false) => {
      try {
        const result = await loadRecentGroupMessages(groupId, MESSAGE_PAGE_SIZE);
        if (cancelled) return;
        const next = Array.isArray(result?.messages) ? result.messages : [];
        syncedAtRef.current = Date.now();
        setMessages((prev) => mergeMessages(prev, next));
        if (rebuild || !cursorReadyRef.current) {
          cursorReadyRef.current = true;
          setMessageCursor(result?.cursor || null);
          setHasMoreMessages(Boolean(result?.hasMore));
        }
        setLoadError(false);
      } catch (error) {
        console.log('Failed to load group messages', error);
        if (!cancelled && !messagesRef.current.length) setLoadError(true);
      } finally {
        if (!cancelled) setMessagesLoading(false);
      }
    };

    if (messagesRef.current.length) setMessagesLoading(false);
    else fetchFirstPage();

    const unsubscribe = listenGroupMessages(groupId, (incoming) => {
      if (cancelled) return;
      const list = Array.isArray(incoming) ? incoming : [];
      syncedAtRef.current = Date.now();
      setMessagesLoading(false);

      if (firstSnapshot) {
        firstSnapshot = false;
        const current = messagesRef.current;
        if (current.length && list.length) {
          const known = new Set(current.map((m) => m.id));
          if (!list.some((m) => known.has(m.id))) {
            // Cache is older than the live window: drop it and rebuild the cursor.
            setMessages(mergeMessages([], list));
            fetchFirstPage(true);
            return;
          }
        }
      }
      setMessages((prev) => mergeMessages(prev, list));
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [groupId, isMember, reloadKey]);

  // Auto-follow new tail messages; otherwise count them for the jump button badge.
  const lastMessage = displayMessages[displayMessages.length - 1];
  const lastKey = lastMessage?.id || null;
  useEffect(() => {
    if (!lastKey) {
      lastKeyRef.current = null;
      return;
    }
    if (lastKeyRef.current === null) {
      lastKeyRef.current = lastKey;
      return;
    }
    if (lastKeyRef.current === lastKey) return;
    lastKeyRef.current = lastKey;
    if (lastMessage?.senderId === uid || nearBottomRef.current) scrollToLatest(true);
    else setNewBelow((count) => count + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastKey]);

  /* ------------------------------ List behavior --------------------------- */

  const handleScroll = useCallback(
    (event) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      const distance = contentSize.height - (contentOffset.y + layoutMeasurement.height);
      const near = distance < NEAR_BOTTOM_PX;
      nearBottomRef.current = near;
      setShowJumpToLatest((prev) => (prev === !near ? prev : !near));
      if (near) setNewBelow((count) => (count === 0 ? count : 0));
      if (contentOffset.y <= 48) loadOlderMessages();
    },
    [loadOlderMessages]
  );

  useEffect(() => {
    handleScrollRef.current = handleScroll;
  }, [handleScroll]);

  // Stable Animated.event (header collapse) that forwards to the latest handler.
  /* eslint-disable react-hooks/refs */
  const onScroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], {
        useNativeDriver: false,
        listener: (event) => {
          handleScrollRef.current?.(event);
        },
      }),
    [scrollY]
  );
  /* eslint-enable react-hooks/refs */

  const handleContentSizeChange = useCallback(() => {
    // Only follow new content if the reader is already at the bottom.
    if (nearBottomRef.current && !loadingOlderRef.current) scrollRef.current?.scrollToEnd?.({ animated: false });
  }, []);

  /* -------------------------------- Actions ------------------------------- */

  const handleDraftChange = (text) => {
    if (editingMessage) {
      setEditText(text);
      return;
    }
    setDraft(text);
    if (text) DRAFT_CACHE.set(groupId, text);
    else DRAFT_CACHE.delete(groupId);
  };

  const insertMention = (name) => {
    if (!name) return;
    const mention = `@${name.replace(/\s+/g, '')} `;
    const prefix = draft.trimEnd();
    handleDraftChange(prefix ? `${prefix} ${mention}` : mention);
    setTimeout(() => inputRef.current?.focus(), 150);
  };

  const openProfile = useCallback((senderId) => router.navigate(`/view-user-profile/${senderId}`), [router]);

  const groupShareUrl = useMemo(() => groupId ? buildShareUrl(`/community/${groupId}`) : '', [groupId]);
  const groupShareCard = useMemo(() => ({
    id: groupId,
    name: group?.name || 'UniHelp group',
    description: group?.description || '',
    category: group?.category || 'Study group',
    privacy: group?.privacy || 'public',
    memberCount: group?.memberCount || members.length || 0,
    avatarUrl: groupPhotoUrl,
    coverUrl: group?.coverUrl || '',
    shareTheme,
  }), [groupId, group?.name, group?.description, group?.category, group?.privacy, group?.memberCount, group?.coverUrl, groupPhotoUrl, members.length, shareTheme]);
  const shareableFriends = useMemo(() => shareFriendRows.map((row) => {
    const friendId = (row.users || row.memberIds || []).find((id) => id !== uid);
    if (!friendId) return null;
    const summary = row.profiles?.[friendId] || {};
    return {
      uid: friendId,
      name: summary.name || summary.displayName || summary.username || 'UniHelp student',
      username: summary.username || '',
      email: summary.email || '',
      avatar: summary.avatar || summary.photoURL || summary.photo || '',
      university: summary.university || summary.school || '',
      department: summary.department || '',
    };
  }).filter(Boolean), [shareFriendRows, uid]);

  useEffect(() => {
    if (!shareFriendPickerVisible || !uid) return undefined;
    return listenFriends(uid, (rows) => {
      setShareFriendRows(rows);
      setShareFriendsLoading(false);
    }, 80);
  }, [shareFriendPickerVisible, uid]);

  const groupJoinDescription = group?.privacy === 'private' && group?.requireApproval !== false
    ? 'Scanning opens this private group and lets students request access. An admin still approves each request.'
    : 'Scanning opens this group so eligible students can join directly.';
  const qrCodeUrl = useMemo(() => groupShareUrl
    ? `https://api.qrserver.com/v1/create-qr-code/?size=420x420&format=png&data=${encodeURIComponent(groupShareUrl)}`
    : '', [groupShareUrl]);

  const copyGroupLink = useCallback(async () => {
    if (!groupShareUrl) return;
    try {
      await Clipboard.setStringAsync(groupShareUrl);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setInviteLinkCopied(true);
      setTimeout(() => setInviteLinkCopied(false), 1800);
      showToast('Invite link copied');
    } catch (error) {
      Alert.alert('Could not copy link', 'Please try again.');
    }
  }, [groupShareUrl]);

  const shareGroupLink = useCallback(async () => {
    if (!groupShareUrl || !group) return;
    const result = await shareContent({
      title: group.name || 'UniHelp group',
      text: `Join ${group.name || 'this group'} on UniHelp.`,
      url: groupShareUrl,
    });
    if (result !== 'dismissed' && result !== 'cancelled') showToast(result === 'shared' ? 'Ready to share' : 'Group link copied');
  }, [group, groupShareUrl]);

  const openGroupChatShare = () => {
    if (!canInvite) return;
    setGroupShareVisible(false);
    setShareFriendSearch('');
    setShareFriendsLoading(true);
    setShareFriendPickerVisible(true);
  };

  const shareGroupToFriend = async (friend) => {
    if ((!canInvite && !hubShareItem) || !friend?.uid || !user || sharingFriendId) return;
    setSharingFriendId(friend.uid);
    try {
      const conversationId = await startConversation(user, {
        id: friend.uid,
        username: friend.name,
        photo: friend.avatar,
        email: friend.email || '',
      }, profile || {});
      await sendDirectMessage({ id: conversationId, memberIds: [user.uid, friend.uid] }, user, profile || {}, hubShareItem
        ? { type: 'group_hub', sharedHubItem: { groupId, itemType: hubShareItem.itemType, itemId: hubShareItem.itemId } }
        : { type: 'group', sharedGroup: { id: groupId, shareTheme } });
      setShareFriendPickerVisible(false);
      setHubShareItem(null);
      showToast(`Shared with ${friend.name}`);
    } catch (error) {
      Alert.alert('Could not share group', error?.message || 'Please try again.');
    } finally {
      setSharingFriendId('');
    }
  };

  const shareGroupToFeed = async () => {
    if (!canInvite || !groupId || shareFeedSubmitting) return;
    setShareFeedSubmitting(true);
    try {
      await postJson('/api/feed/posts', {
        type: 'group',
        content: shareFeedCaption.trim(),
        audience: shareFeedAudience,
        sharedGroup: { id: groupId, shareTheme },
      });
      setShareFeedVisible(false);
      setGroupShareVisible(false);
      setShareFeedCaption('');
      showToast('Group shared to your feed');
      router.push('/newsfeed');
    } catch (error) {
      Alert.alert('Could not share group', error?.message || 'Please try again.');
    } finally {
      setShareFeedSubmitting(false);
    }
  };

  const openDm = async (message) => {
    if (!user || !message?.senderId || message.senderId === uid) return;
    showToast('Opening chat…');
    try {
      const conversationId = await startConversation(
        user,
        { id: message.senderId, username: message.senderName, photo: message.senderAvatar, email: message.senderEmail || '' },
        profile || {}
      );
      router.navigate(`/messages/${conversationId}`);
    } catch (error) {
      Alert.alert('Could not open chat', error?.message || 'Unable to start a private conversation.');
    }
  };

  const join = async () => {
    if (!group || !user || isOwnerOrAdmin || requestSent) return;
    setBusy(true);
    try {
      if (group.privacy === 'private' && group.requireApproval !== false) {
        await requestJoinGroup(group, user, profile || {});
        REQUESTED_CACHE.add(cacheKey);
        setRequestSent(true);
        showToast('Request sent. An admin will review it.');
      } else {
        await joinPublicGroup(group, user, profile || {});
        await load(true);
        showToast('You joined the group');
      }
    } catch (error) {
      Alert.alert('Could not join', error?.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  // Optimistic: the request disappears immediately; it is restored if the call fails. No full reload.
  const handleJoinRequestAction = async (request, action) => {
    const requestUserId = request?.uid;
    if (!groupId || !uid || !requestUserId || processingRequestId) return;
    setProcessingRequestId(requestUserId);
    setJoinRequests((prev) => prev.filter((r) => r.uid !== requestUserId));
    try {
      if (action === 'approve') {
        await approveGroupJoinRequest(groupId, requestUserId, uid);
        setGroup((g) => (g ? { ...g, memberCount: Number(g.memberCount || 0) + 1 } : g));
        showToast(`${request.name || 'Student'} was approved`);
      } else {
        await rejectGroupJoinRequest(groupId, requestUserId, uid);
        showToast('Request declined');
      }
    } catch (error) {
      setJoinRequests((prev) => (prev.some((r) => r.uid === requestUserId) ? prev : [request, ...prev]));
      showToast(error?.message || 'Unable to process this request right now.');
    } finally {
      setProcessingRequestId(null);
    }
  };

  /* -------------------------------- Sending ------------------------------- */

  const buildReplyPayload = () =>
    replyTo
      ? { id: replyTo.id, senderId: replyTo.senderId || '', senderName: replyTo.senderName || 'Student', text: messagePreview(replyTo) }
      : null;

  // Role fields are mirrored on the optimistic copy so a premium/admin bubble looks right
  // the instant it is sent, instead of "popping" into its styling when the server echoes it.
  const buildLocal = (fields, payload) => {
    const localId = createLocalId();
    return {
      id: localId,
      localId,
      localStatus: 'sending',
      senderId: uid,
      senderName: profile?.name || user?.displayName || 'Student',
      senderAvatar: profile?.photo || profile?.avatar || user?.photoURL || '',
      senderRole: profile?.role || undefined,
      senderPremium: Boolean(profile?.isPremium ?? profile?.premium),
      createdAt: new Date(),
      replyTo: payload.replyTo || null,
      payload,
      ...fields,
    };
  };

  const deliver = async (local) => {
    setPending((prev) => prev.map((p) => (p.localId === local.localId ? { ...p, localStatus: 'sending' } : p)));
    try {
      const result = await sendGroupMessage(groupId, user, profile || {}, { ...local.payload, clientTempId: local.localId });
      const serverId = (typeof result === 'string' ? result : result?.id || result?.message?.id) || null;
      setPending((prev) => prev.map((p) => (p.localId === local.localId ? { ...p, localStatus: 'sent', serverId } : p)));
    } catch (error) {
      setPending((prev) => prev.map((p) => (p.localId === local.localId ? { ...p, localStatus: 'failed' } : p)));
      showToast(error?.message || 'Message not sent. Tap it to retry.');
    }
  };

  const queueMessage = (fields, payload) => {
    const local = buildLocal(fields, payload);
    setPending((prev) => [...prev, local]);
    setReplyTo(null);
    nearBottomRef.current = true;
    scrollToLatest(true);
    deliver(local);
  };

  const send = async () => {
    const text = sanitizeMessageText(draft);
    if ((!text && !chatAttachment) || !group || !isMember || !canSendMessages || chatUploading) return;
    const replyPayload = buildReplyPayload();
    let attachments = [];
    if (chatAttachment) {
      setChatUploading(true);
      try {
        const uploaded = await uploadChatAttachment(chatAttachment, { targetType: 'group', targetId: groupId });
        const url = uploaded?.secure_url || uploaded?.url;
        if (!url) throw new Error('Attachment upload failed. Please try again.');
        attachments = [{
          url,
          fileName: chatAttachment.name,
          name: chatAttachment.name,
          type: chatAttachment.kind,
          mimeType: chatAttachment.mimeType || chatAttachment.type,
          originalSize: chatAttachment.originalSize || chatAttachment.size || 0,
          uploadedSize: uploaded.uploadedSize || chatAttachment.uploadedSize || chatAttachment.size || 0,
          size: uploaded.uploadedSize || chatAttachment.uploadedSize || chatAttachment.size || 0,
          compressionStatus: chatAttachment.compressionStatus || 'original',
          key: uploaded.key || '',
        }];
      } catch (error) {
        showToast(error?.message || 'Could not upload the attachment.');
        setChatUploading(false);
        return;
      }
      setChatUploading(false);
      setChatAttachment(null);
    }
    setDraft('');
    DRAFT_CACHE.delete(groupId);
    queueMessage({ type: 'text', text, attachments }, { text, attachments, replyTo: replyPayload });
  };

  const sendSticker = (sticker) => {
    if (!sticker || !group || !user || !isMember || !canSendMessages) return;
    const replyPayload = buildReplyPayload();
    const stickerFields = { id: sticker.id, type: sticker.type, assetUrl: sticker.assetUrl, thumbnailUrl: sticker.thumbnailUrl, name: sticker.name, editor: sticker.editor || null };
    queueMessage(
      { type: 'sticker', stickerId: sticker.id, sticker: stickerFields },
      { type: 'sticker', stickerId: sticker.id, sticker: stickerFields, replyTo: replyPayload && { ...replyPayload, text: replyPayload.text || 'Sticker' } }
    );
  };

  const sendGif = (gif) => {
    if (!gif?.url || !group || !user || !isMember || !canSendMessages) return;
    const replyPayload = buildReplyPayload();
    const attachments = [{
      url: gif.url,
      previewUrl: gif.previewUrl || gif.url,
      fileName: `${gif.title || 'GIF'}.gif`,
      name: gif.title || 'GIF',
      type: 'image',
      mimeType: 'image/gif',
      size: 0,
      uploadedSize: 0,
      originalSize: 0,
      compressionStatus: 'original',
      storageProvider: 'giphy',
    }];
    queueMessage(
      { type: 'image', text: '', attachments },
      { type: 'image', text: '', attachments, replyTo: replyPayload }
    );
  };

  const submitPoll = async () => {
    if (!canSubmitPoll) return;
    setPollSubmitting(true);
    try {
      if (pollEditing) await editGroupPoll(groupId, pollEditing.id, uid, { question: pollQuestion, options: pollOptions, multiSelect: pollMultiSelect });
      else await createGroupPoll(groupId, user, profile || {}, { question: pollQuestion, options: pollOptions, multiSelect: pollMultiSelect });
      setPollVisible(false); setPollEditing(null); setPollQuestion(''); setPollOptions(['', '']); setPollMultiSelect(false);
    } catch (error) { showToast(error?.message || 'Could not create poll.'); }
    finally { setPollSubmitting(false); }
  };

  const votePoll = useCallback(async (message, optionId) => {
    if (!message?.id || votingPollId || !message?.poll) return;
    const previousPoll = message.poll;
    setVotingPollId(message.id);
    setMessages((prev) => prev.map((item) => {
      if (item.id !== message.id || !item.poll) return item;
      const nextOptions = (item.poll.options || []).map((option) => {
        if (option.id !== optionId) {
          if (!item.poll.multiSelect) return { ...option, voterIds: (option.voterIds || []).filter((id) => id !== uid) };
          return option;
        }
        const voterIds = option.voterIds || [];
        const alreadySelected = voterIds.includes(uid);
        return { ...option, voterIds: alreadySelected ? voterIds.filter((id) => id !== uid) : [...voterIds, uid] };
      });
      return { ...item, poll: { ...item.poll, options: nextOptions } };
    }));

    try {
      await voteGroupPoll(groupId, message.id, optionId, uid);
    } catch (error) {
      setMessages((prev) => prev.map((item) => (item.id === message.id ? { ...item, poll: previousPoll } : item)));
      showToast(error?.message || 'Could not record your vote.');
    } finally {
      setVotingPollId(null);
    }
  }, [groupId, showToast, uid, votingPollId]);

  const openPollVoters = useCallback((option) => {
    Haptics.selectionAsync();
    setPollVoterViewer({ optionText: option?.text || 'Option', voterIds: [...new Set(option?.voterIds || [])] });
  }, []);

  const openPollEditor = useCallback((message = null) => {
    setPollEditing(message);
    setPollQuestion(message?.poll?.question || '');
    setPollOptions(message?.poll?.options?.map((option) => option.text) || ['', '']);
    setPollMultiSelect(Boolean(message?.poll?.multiSelect));
    setPollVisible(true);
  }, []);
  const togglePollClosed = useCallback(async (message) => {
    try { await setGroupPollClosed(groupId, message.id, uid, !message.poll?.isClosed); }
    catch (error) { showToast(error?.message || 'Could not update poll.'); }
  }, [groupId, showToast, uid]);

  const retryPending = useCallback((message) => {
    if (message?.localStatus !== 'failed') return;
    deliver(message);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, user, profile]);

  const discardPending = (message) => setPending((prev) => prev.filter((p) => p.localId !== message.localId));

  /* ----------------------------- Message actions -------------------------- */

  const openActions = useCallback((message) => {
    Haptics.selectionAsync();
    setActiveMessage(message);
  }, []);

  const setReplyFromSwipe = useCallback((message) => {
    if (!message || message.deleted) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setEditingMessage(null);
    setReplyTo(message);
    setTimeout(() => inputRef.current?.focus(), 100);
  }, []);

  // Optimistic reaction: the pill shows instantly; on failure the toggle is undone.
  const toggleReaction = useCallback(
    async (message, emoji) => {
      if (!uid || !groupId || !isMember || message?.localStatus) return;
      const apply = (m) => (m.id === message.id ? { ...m, reactions: toggleReactionLocal(m.reactions, emoji, uid) } : m);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setMessages((prev) => prev.map(apply));
      try {
        await toggleMessageReaction(groupId, message.id, emoji, uid);
      } catch (err) {
        setMessages((prev) => prev.map(apply));
        showToast(err?.message || "Couldn't add that reaction.");
      }
    },
    [groupId, isMember, showToast, uid]
  );

  const openReactionViewer = useCallback(async (reactions = {}, title = 'Reactions') => {
    // Messages store emoji -> user IDs; feed posts store user ID -> selected emoji.
    const normalizedReactions = Object.values(reactions).some(Array.isArray)
      ? reactions
      : Object.entries(reactions).reduce((result, [reactorId, emoji]) => {
        if (!emoji) return result;
        result[emoji] = [...(result[emoji] || []), reactorId];
        return result;
      }, {});
    const reactorIds = [...new Set(Object.values(normalizedReactions).flatMap((ids) => (Array.isArray(ids) ? ids : [])))];
    if (!reactorIds.length) return;
    setReactionViewer({ title, reactions: normalizedReactions, reactorIds });
    if (!members.length) {
      try {
        const groupMembers = await listGroupMembers(groupId);
        setMembers(groupMembers || []);
      } catch {
        // The reaction list still has a private fallback while the directory is unavailable.
      }
    }
  }, [groupId, members.length]);

  const openReadReceiptViewer = useCallback(async (message) => {
    if (!message || message.senderId !== uid || message.localStatus) return;
    const readBy = message.readBy && typeof message.readBy === 'object' ? message.readBy : {};
    const readerIds = Object.keys(readBy).filter((readerId) => readerId && readerId !== uid);
    setActiveMessage(null);
    setReadReceiptViewer({ readerIds, readBy });
    if (!members.length) {
      try {
        setMembers(await listGroupMembers(groupId));
      } catch {
        // The receipt list can still render safely while member details load later.
      }
    }
  }, [groupId, members.length, uid]);

  const startEditingMessage = (message) => {
    if (!message || message.senderId !== uid || message.type === 'sticker' || !withinEditWindow(message)) return;
    setReplyTo(null);
    setEditingMessage(message);
    setEditText(message.text || '');
    setActiveMessage(null);
    setTimeout(() => inputRef.current?.focus(), 200);
  };

  const cancelEditingMessage = () => {
    setEditingMessage(null);
    setEditText('');
  };

  // Optimistic edit: new text + "Edited" appear immediately; reverted if the server rejects it.
  const saveEditedMessage = async () => {
    const nextText = editText.trim();
    if (!editingMessage || !nextText) return;
    if (nextText === String(editingMessage.text || '').trim()) {
      cancelEditingMessage();
      return;
    }
    const target = editingMessage;
    const previous = { text: target.text, edited: target.edited };
    setMessages((prev) => prev.map((m) => (m.id === target.id ? { ...m, text: nextText, edited: true } : m)));
    cancelEditingMessage();
    try {
      await updateGroupMessage(groupId, target.id, nextText, uid);
    } catch (error) {
      setMessages((prev) => prev.map((m) => (m.id === target.id ? { ...m, ...previous } : m)));
      showToast(error?.message || 'Unable to edit this message.');
    }
  };

  const removeGroupMessage = (message) => {
    if (!message || message.senderId !== uid || !withinEditWindow(message)) return;
    Alert.alert('Delete message?', 'It will be replaced with “This message was deleted” for everyone in the group.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, deleted: true } : m)));
          try {
            await deleteGroupMessage(groupId, message.id, uid);
          } catch (error) {
            setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, deleted: false } : m)));
            showToast(error?.message || 'Unable to delete this message.');
          }
        },
      },
    ]);
  };

  const copyMessage = async (message) => {
    if (message?.text) {
      await Clipboard.setStringAsync(message.text);
      showToast('Copied to clipboard');
    }
  };

  const setSelectedChatAttachment = async (asset, fallbackName) => {
    const candidate = {
      uri: asset?.uri,
      name: asset?.name || asset?.fileName || fallbackName,
      type: asset?.mimeType || asset?.type || 'application/octet-stream',
      mimeType: asset?.mimeType || asset?.type || 'application/octet-stream',
      size: Number(asset?.size || asset?.fileSize || 0),
    };
    if (!candidate.uri) return;
    if (!isSafeAttachment(candidate)) {
      Alert.alert('Unsupported attachment', 'Use an image, video, PDF, Office document, or plain text file under 20 MB.');
      return;
    }
    try {
      setChatAttachment(await prepareChatAttachment({ ...candidate, fileName: candidate.name }));
    } catch (error) {
      Alert.alert('Unsupported attachment', error?.message || 'Unable to prepare this file.');
    }
  };

  const pickChatMedia = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Permission needed', 'Allow photo library access to share photos and videos in this group.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: chatMediaTypes(), quality: 0.82 });
    const asset = result.assets?.[0];
    if (!result.canceled && asset?.uri) await setSelectedChatAttachment(asset, `group-media-${Date.now()}`);
  };

  const pickChatDocument = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      type: DOCUMENT_MIME_TYPES,
      copyToCacheDirectory: true,
      multiple: false,
    });
    const asset = result.assets?.[0];
    if (!result.canceled && asset?.uri) await setSelectedChatAttachment(asset, `group-file-${Date.now()}`);
  };

  const pickPostImage = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return Alert.alert('Permission needed', 'Allow photo library access to add an image to the group feed.');
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: imageMediaTypes(), quality: 0.82 });
    const asset = result.assets?.[0];
    if (!result.canceled && asset?.uri) {
      setPostAttachment({ uri: asset.uri, name: asset.fileName || `group-image-${Date.now()}.jpg`, type: asset.mimeType || 'image/jpeg', kind: 'image' });
    }
  };

  const pickPostFile = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true, multiple: false });
    const asset = result.assets?.[0];
    if (!result.canceled && asset?.uri) {
      setPostAttachment({ uri: asset.uri, name: asset.name || `group-file-${Date.now()}`, type: asset.mimeType || 'application/octet-stream', size: asset.size || 0, kind: 'file' });
    }
  };

  const submitGroupPost = async () => {
    if ((!postDraft.trim() && !postAttachment) || posting || !user || !isMember) return;
    setPosting(true);
    try {
      let attachments = [];
      if (postAttachment) {
        const uploaded = await uploadFeatureMedia(postAttachment, {
          feature: 'groups',
          resourceType: postAttachment.kind === 'image' ? 'image' : 'raw',
        });
        const url = uploaded?.url || uploaded?.secure_url;
        if (!url) throw new Error('Attachment upload failed. Please try again.');
        attachments = [{
          type: postAttachment.kind,
          url,
          key: uploaded?.key || uploaded?.publicId || '',
          name: postAttachment.name,
          mimeType: postAttachment.type,
          size: postAttachment.size || 0,
        }];
      }
      await createGroupPost(groupId, user, profile, { text: postDraft, attachments });
      setPostDraft('');
      setPostAttachment(null);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (error) {
      Alert.alert('Could not publish post', error?.message || 'Please try again.');
    } finally {
      setPosting(false);
    }
  };

  const togglePostReaction = async (post) => {
    if (!uid || !isMember) return;
    try {
      await reactToGroupPost(groupId, post.id, '👍', uid);
    } catch (error) {
      showToast(error?.message || 'Could not react to that post.');
    }
  };

  const openPostEditor = (post) => {
    if (!post || post.authorId !== uid) return;
    setEditingPost(post);
    setEditPostText(post.text || '');
  };

  const savePostEdit = async () => {
    const text = sanitizeMessageText(editPostText);
    if (!editingPost || savingPostEdit) return;
    if (!text && !(editingPost.attachments || []).length) {
      showToast('Add text or keep an attachment on the post.');
      return;
    }
    setSavingPostEdit(true);
    try {
      await updateGroupPost(groupId, editingPost.id, uid, { text });
      setEditingPost(null);
      setEditPostText('');
      showToast('Post updated');
    } catch (error) {
      showToast(error?.message || 'Unable to update this post.');
    } finally {
      setSavingPostEdit(false);
    }
  };

  const confirmDeletePost = (post) => {
    if (!post || (post.authorId !== uid && !isAdmin)) return;
    Alert.alert('Delete post?', 'This will permanently remove the post and its shared media.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteGroupPost(groupId, post.id);
            showToast('Post deleted');
          } catch (error) {
            showToast(error?.message || 'Unable to delete this post.');
          }
        },
      },
    ]);
  };

  const openPostActions = (post) => {
    const canEditPost = post?.authorId === uid;
    const canDeletePost = canEditPost || isAdmin;
    if (!canDeletePost) return;
    const options = [];
    if (canEditPost) options.push({ text: 'Edit post', onPress: () => openPostEditor(post) });
    options.push({ text: 'Delete post', style: 'destructive', onPress: () => confirmDeletePost(post) });
    options.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert('Manage post', 'Choose an action for this post.', options);
  };

  /* ------------------------------ Group editing --------------------------- */

  const openEdit = () => {
    if (!group) return;
    setEditName(group.name || '');
    setEditDescription(group.description || '');
    setEditCategory(group.category || 'Academics');
    setEditPrivacy(group.privacy || 'public');
    setEditAllowMemberMessages(group.allowMemberMessages !== false);
    setEditAllowMemberInvites(group.allowMemberInvites !== false);
    setEditRequireApproval(group.requireApproval !== false);
    setEditWelcomeMessage(group.welcomeMessage || '');
    setEditPhotoUri(null);
    setEditMessage('');
    setGroupOptionsVisible(false);
    setEditVisible(true);
  };

  const pickPhoto = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setEditMessageType('error');
      setEditMessage('Photo library permission is needed to change the picture.');
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: imageMediaTypes(),
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (!result.canceled && result.assets?.[0]?.uri) setEditPhotoUri(result.assets[0].uri);
  };

  const saveEdit = async () => {
    if (!editName.trim()) {
      setEditMessageType('error');
      setEditMessage('Give the group a name.');
      return;
    }
    setSavingEdit(true);
    setEditMessage('');
    const oldPhotoUrl = groupPhotoUrl;
    try {
      const nextPayload = {
        name: editName.trim(),
        description: editDescription.trim(),
        category: editCategory,
        privacy: editPrivacy,
        allowMemberMessages: editAllowMemberMessages,
        allowMemberInvites: editAllowMemberInvites,
        requireApproval: editRequireApproval,
        welcomeMessage: editWelcomeMessage.trim(),
      };

      // Upload the new photo FIRST, so a failed upload never leaves the group without a picture.
      if (editPhotoUri) {
        setUploadingPhoto(true);
        const uploaded = await uploadFeatureMedia(
          { uri: editPhotoUri, name: `${editName.trim().replace(/\s+/g, '-').toLowerCase() || 'group'}-photo.jpg`, type: 'image/jpeg' },
          { feature: 'groups', resourceType: 'image' }
        );
        const secureUrl = uploaded?.secure_url || uploaded?.url || '';
        if (!secureUrl) throw new Error('Photo upload failed. Please try again.');
        nextPayload.photoURL = secureUrl;
        setUploadingPhoto(false);
      }

      await updateGroup(groupId, nextPayload);
      // Merge locally instead of re-reading the group, membership and join requests.
      setGroup((g) => ({ ...g, ...nextPayload }));

      // Clean up the old Cloudinary asset only after everything succeeded (non-blocking).
      if (editPhotoUri && oldPhotoUrl && oldPhotoUrl.includes('res.cloudinary.com')) {
        import('../../services/mediaCleanup')
          .then(({ deleteCloudinaryAssets }) => deleteCloudinaryAssets({ urls: [oldPhotoUrl] }))
          .catch((cleanupError) => console.log('Group photo cleanup (non-blocking):', cleanupError?.message));
      }

      setEditMessageType('success');
      setEditMessage('Group updated.');
      clearTimeout(editCloseTimer.current);
      editCloseTimer.current = setTimeout(() => setEditVisible(false), 700);
    } catch (error) {
      setUploadingPhoto(false);
      setEditMessageType('error');
      setEditMessage(error?.message || 'Unable to update group.');
    } finally {
      setSavingEdit(false);
    }
  };

  const confirmLeaveGroup = () => {
    setGroupOptionsVisible(false);
    Alert.alert('Leave group', 'Are you sure you want to leave this group?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Leave',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          try {
            await leaveGroup(group, uid);
            GROUP_CACHE.delete(cacheKey);
            MESSAGE_CACHE.delete(groupId);
            DRAFT_CACHE.delete(groupId);
            router.replace('/groups');
          } catch (error) {
            Alert.alert('Error', error?.message || 'Unable to leave group.');
          } finally {
            setBusy(false);
          }
        },
      },
    ]);
  };

  const confirmRemoveMember = (member) => {
    const memberId = member?.uid || member?.id;
    if (!isOwnerOrAdmin || !memberId || memberId === group?.ownerId || memberId === uid) return;
    Alert.alert(
      'Remove member',
      `Remove ${member.name || 'this member'} from ${group?.name || 'the group'}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await removeGroupMember(group, memberId);
              setMembers((current) => current.filter((item) => (item.uid || item.id) !== memberId));
              setGroup((current) => current ? { ...current, memberCount: Math.max(0, Number(current.memberCount || 1) - 1) } : current);
              showToast(`${member.name || 'Member'} was removed`);
            } catch (error) {
              Alert.alert('Could not remove member', error?.message || 'Please try again.');
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  };

  /* -------------------------------- Rendering ----------------------------- */

  const renderItem = useCallback(
    ({ item }) => {
      if (item.kind === 'date') {
        return (
          <View style={styles.dateDividerWrap}>
            <View style={styles.dateDividerPill}>
              <Text style={styles.dateDividerText}>{item.label}</Text>
            </View>
          </View>
        );
      }
      return (
        <MessageRow
          message={item.message}
          mine={item.mine}
          isFirst={item.isFirst}
          showHeader={item.showHeader}
          groupedNext={item.groupedNext}
          uid={uid}
          isMember={isMember}
          styles={styles}
          colors={colors}
          onLongPress={openActions}
          onSwipeReply={setReplyFromSwipe}
          onToggleReaction={toggleReaction}
          onOpenReactions={openReactionViewer}
          onRetry={retryPending}
          onOpenProfile={openProfile}
          onOpenAttachment={setViewerMedia}
          onVotePoll={votePoll}
          onViewPollVoters={openPollVoters}
          onEditPoll={openPollEditor}
          onTogglePollClosed={togglePollClosed}
          votingPollId={votingPollId}
          bubbleAppearance={bubbleAppearance}
        />
      );
    },
    [styles, colors, uid, isMember, openActions, setReplyFromSwipe, toggleReaction, openReactionViewer, retryPending, openProfile, votePoll, openPollVoters, openPollEditor, togglePollClosed, votingPollId, bubbleAppearance]
  );

  const renderPostCard = (post) => {
    const attachment = post.attachments?.[0];
    const cbtResult = post.attachments?.find((item) => item?.type === 'cbt_result')?.result;
    const reacted = post.userReactions?.[uid] === '👍';
    return (
      <View key={post.id} style={styles.postCard}>
        <View style={styles.postAuthor}>
          <View style={styles.postAvatar}>
            {post.authorAvatar ? <Image source={{ uri: post.authorAvatar }} style={styles.postAvatarImage} /> : <Text style={styles.postAvatarText}>{initialsForName(post.authorName)}</Text>}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.postAuthorName}>{post.authorName || 'Student'}</Text>
            <Text style={styles.postTime}>{formatShortTime(post.createdAt) || 'Just now'}</Text>
          </View>
          {post.authorId === uid || isAdmin ? <Pressable style={styles.postManageButton} onPress={() => openPostActions(post)} accessibilityRole="button" accessibilityLabel="Manage post"><Ionicons name="ellipsis-horizontal" size={18} color={colors.textSecondary} /></Pressable> : null}
        </View>
        {post.text ? <Text style={styles.postText}>{post.text}</Text> : null}
        {cbtResult ? <CBTResultShareCard result={cbtResult} /> : null}
        {post.edited ? <Text style={styles.editedPostLabel}>Edited</Text> : null}
        {attachment?.type === 'image' ? <Image source={{ uri: attachment.url }} style={styles.postImage} resizeMode="cover" /> : null}
        {attachment?.type === 'file' ? (
          <Pressable style={styles.postFile} onPress={() => Linking.openURL(attachment.url)} accessibilityRole="link">
            <Ionicons name="document-text-outline" size={20} color={colors.brand} />
            <Text style={styles.postFileName} numberOfLines={1}>{attachment.name || 'Download file'}</Text>
            <Ionicons name="download-outline" size={18} color={colors.textSecondary} />
          </Pressable>
        ) : null}
        <View style={styles.postFooter}>
          <Pressable
            style={[styles.postReaction, reacted && styles.postReactionActive]}
            onPress={() => togglePostReaction(post)}
            onLongPress={() => openReactionViewer(post.userReactions || {}, 'Post reactions')}
            accessibilityRole="button"
            accessibilityLabel={`Like post, ${post.reactionCount || 0} reactions. Long press to see who reacted.`}
          >
            <Text>👍</Text><Text style={styles.postReactionText}>{post.reactionCount || 0}</Text>
          </Pressable>
          <View style={styles.postStat} accessibilityLabel={`${post.viewCount || 0} views`}>
            <Ionicons name="eye-outline" size={15} color={colors.textTertiary} />
            <Text style={styles.postStatText}>{post.viewCount || 0}</Text>
          </View>
        </View>
      </View>
    );
  };

  const openHubEditorForEdit = (type, item) => {
    setHubEditing({ ...item, type });
    if (type === 'schedule') {
      const start = new Date(getMillis({ createdAt: item.startAt }));
      const end = item.endAt ? new Date(getMillis({ createdAt: item.endAt })) : new Date(start.getTime() + 3600000);
      setScheduleCourseCode(item.courseCode || ''); setScheduleTitle(item.title || ''); setScheduleVenue(item.venue || ''); setScheduleStartDate(start); setScheduleStartTime(start); setScheduleEndTime(Number.isNaN(end.getTime()) ? new Date(start.getTime() + 3600000) : end); setScheduleType(item.classType || 'Lecture'); setScheduleNotes(item.description || ''); setScheduleReminders((item.reminderMinutes || []).length > 0);
    } else if (type === 'assignment') {
      setAssignmentTitle(item.title || ''); setAssignmentDescription(item.description || ''); setAssignmentDueAt(getValidHubDate(item.dueAt, new Date(Date.now() + 7 * 86400000))); setAssignmentPriority(item.priority || 'normal'); setAssignmentAttachment(item.attachment || null);
    } else if (type === 'attendance') {
      setAttendanceTitle(item.title || ''); setAttendanceDate(new Date(getMillis({ createdAt: item.date })));
    } else if (type === 'table') {
      setTableTitle(item.title || ''); setTableColumns(item.columns?.length ? item.columns : [item.firstColumn || 'Item', item.secondColumn || 'Details']);
    } else if (type === 'tableRow') {
      setTableFirstValue(item.firstValue || item.values?.[selectedHubTable?.firstColumn] || ''); setTableSecondValue(item.secondValue || item.values?.[selectedHubTable?.secondColumn] || ''); setTableRowValues(item.values || {});
    } else if (type === 'announcement') {
      setAnnouncementTitle(item.title || ''); setAnnouncementDescription(item.description || ''); setAnnouncementImportant(item.priority === 'important'); setAnnouncementCategory(item.category || 'General');
    }
    setHubEditor(type);
  };

  const openNewHubEditor = (type) => {
    setHubEditing(null);
    if (type === 'table') { setTableTitle(''); setTableColumns(['Item', 'Details']); }
    if (type === 'tableRow') { setTableFirstValue(''); setTableSecondValue(''); setTableRowValues({}); }
    if (type === 'assignment') setAssignmentAttachment(null);
    setHubEditor(type);
  };

  const prepareAssignmentAsset = async (asset) => {
    const prepared = await prepareChatAttachment(asset, { preservePng: false });
    if (!['image', 'document'].includes(prepared.kind) || (prepared.kind === 'document' && prepared.mimeType !== 'application/pdf')) {
      throw new Error('Choose a PDF or image attachment.');
    }
    if (prepared.kind === 'document' && prepared.uploadedSize > 20 * 1024 * 1024) {
      throw new Error('PDF attachments must be under 20 MB.');
    }
    setAssignmentAttachment(prepared);
  };

  const pickAssignmentAttachment = async () => {
    setAssignmentAttachmentPreparing(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true, multiple: false });
      if (!result.canceled) await prepareAssignmentAsset(result.assets?.[0]);
    } catch (error) {
      Alert.alert('Could not add PDF', error?.message || 'Choose a PDF attachment under 20 MB.');
    } finally {
      setAssignmentAttachmentPreparing(false);
    }
  };

  const pickAssignmentPhoto = async () => {
    setAssignmentAttachmentPreparing(true);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission needed', 'Allow photo-library access to attach a picture.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
      if (!result.canceled) await prepareAssignmentAsset(result.assets?.[0]);
    } catch (error) {
      Alert.alert('Could not add picture', error?.message || 'Choose an image under 10 MB after optimization.');
    } finally {
      setAssignmentAttachmentPreparing(false);
    }
  };

  const openHubItemShare = (itemType, item) => {
    if (!item?.id || !groupId) return;
    const labels = { schedule: 'Class update', announcement: 'Group update', assignment: 'Assignment', attendance: 'Attendance', table: 'Shared table' };
    const entry = { itemType, itemId: item.id, label: labels[itemType] || 'Group item', title: item.title || labels[itemType] || 'Group item', description: item.description || item.venue || '' };
    setHubShareItem(entry);
    Alert.alert(`Share ${entry.label}`, 'Send a clickable card to a friend or share a protected link outside UniHelp.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Share outside', onPress: () => { const url = buildShareUrl(`/community/${groupId}`, { hubType: entry.itemType, hubId: entry.itemId }); shareContent({ title: entry.title, text: `${entry.label} from ${group?.name || 'a UniHelp group'}. Join the group to view it.`, url }); } },
      { text: 'Send to friend', onPress: () => { setShareFriendSearch(''); setShareFriendsLoading(true); setShareFriendPickerVisible(true); } },
    ]);
  };


  const viewAssignmentAttachment = async (attachment) => {
    if (!attachment?.url) return;
    if (String(attachment.mimeType || '').startsWith('image/')) {
      setViewerMedia({ kind: 'image', url: attachment.url, name: attachment.fileName, size: attachment.size });
      return;
    }
    try {
      const supported = await Linking.canOpenURL(attachment.url);
      if (!supported) throw new Error('No app is available to view this file.');
      await Linking.openURL(attachment.url);
    } catch (error) {
      Alert.alert('Could not open attachment', error?.message || 'Please try downloading it instead.');
    }
  };

  const downloadAssignmentAttachment = async (attachment) => {
    const sourceUrl = String(attachment?.url || '').trim();
    if (!sourceUrl) return;
    try {
      const safeName = String(attachment.fileName || 'assignment-attachment')
        .replace(/[^a-zA-Z0-9._-]/g, '_');
      const destination = `${FileSystem.cacheDirectory}assignment-${Date.now()}-${safeName}`;
      const result = await FileSystem.downloadAsync(sourceUrl, destination);
      if (result?.status && result.status >= 400) throw new Error('The attachment could not be downloaded.');
      const canShare = await Sharing.isAvailableAsync().catch(() => false);
      if (canShare) {
        await Sharing.shareAsync(destination, {
          mimeType: attachment.mimeType || 'application/octet-stream',
          dialogTitle: 'Download assignment attachment',
        });
      } else {
        await Linking.openURL(destination);
      }
    } catch (error) {
      Alert.alert('Could not download attachment', error?.message || 'Please try again.');
    }
  };

  const submitHubEditor = async () => {
    if (hubSubmitting || !groupId || !isMember) return;
    if (hubEditor === 'schedule') {
      const courseCode = scheduleCourseCode.trim();
      const title = scheduleTitle.trim();
      const venue = scheduleVenue.trim();
      const startAt = new Date(scheduleStartDate);
      startAt.setHours(scheduleStartTime.getHours(), scheduleStartTime.getMinutes(), 0, 0);
      const endAt = new Date(scheduleStartDate);
      endAt.setHours(scheduleEndTime.getHours(), scheduleEndTime.getMinutes(), 0, 0);
      if (!courseCode || !title || !venue) {
        Alert.alert('Complete the class details', 'Add the course code, class title, venue, date and start time.');
        return;
      }
      if (startAt.getTime() <= Date.now() || endAt.getTime() <= startAt.getTime()) {
        Alert.alert('Check the class time', 'Choose a future start time and an end time after it.');
        return;
      }
    } else if (hubEditor === 'assignment' && (!assignmentTitle.trim() || !getValidHubDate(assignmentDueAt) || getValidHubDate(assignmentDueAt).getTime() <= Date.now())) {
      Alert.alert('Check the assignment', 'Add a title and choose a future due date.');
      return;
    } else if (hubEditor === 'attendance' && !attendanceTitle.trim()) {
      Alert.alert('Name the session', 'Add a clear class or activity name.');
      return;
    } else if (hubEditor === 'attendance' && !attendanceIdentifierLabel.trim()) {
      Alert.alert('Add an identifier', 'Tell members which ID to enter when checking in.');
      return;
    } else if (hubEditor === 'table' && (!tableTitle.trim() || tableColumns.filter((column) => column.trim()).length < 2 || tableColumns.length > 12 || new Set(tableColumns.map((column) => column.trim().toLowerCase()).filter(Boolean)).size !== tableColumns.filter((column) => column.trim()).length)) {
      Alert.alert('Set up the table', 'Add a name, at least two unique column labels, and no more than 12 columns.');
      return;
    } else if (hubEditor === 'tableRow' && (!tableFirstValue.trim() || !tableSecondValue.trim())) {
      Alert.alert('Complete the row', 'Add a value in both columns.');
      return;
    } else if (hubEditor === 'tableColumn' && !tableColumnName.trim()) {
      Alert.alert('Name the column', 'Add a short column name.');
      return;
    } else if (hubEditor === 'announcement' && (!announcementTitle.trim() || !announcementDescription.trim())) {
      Alert.alert('Complete the announcement', 'Add both a title and the announcement details.');
      return;
    }

    setHubSubmitting(true);
    try {
      if (hubEditor === 'schedule') {
        const startAt = new Date(scheduleStartDate); startAt.setHours(scheduleStartTime.getHours(), scheduleStartTime.getMinutes(), 0, 0);
        const endAt = new Date(scheduleStartDate); endAt.setHours(scheduleEndTime.getHours(), scheduleEndTime.getMinutes(), 0, 0);
        const scheduleChanges = { courseCode: scheduleCourseCode.trim(), title: scheduleTitle.trim(), venue: scheduleVenue.trim(), startAt, endAt, classType: scheduleType, description: scheduleNotes, reminderMinutes: scheduleReminders ? [30, 0] : [] };
        if (hubEditing?.type === 'schedule') { await updateGroupSchedule(groupId, hubEditing.id, scheduleChanges); await notifyGroupHubMembers(groupId, { title: 'Class schedule updated', body: `${scheduleChanges.courseCode}: ${scheduleChanges.title}`, tool: 'schedule', targetId: hubEditing.id }); }
        else await createGroupSchedule(groupId, { ...scheduleChanges, remindersEnabled: scheduleReminders });
        await writeGroupHubAudit(groupId, hubEditing?.type === 'schedule' ? 'schedule_updated' : 'schedule_created', hubEditing?.id || '');
        setScheduleCourseCode(''); setScheduleTitle(''); setScheduleVenue(''); setScheduleNotes(''); setScheduleType('Lecture'); setScheduleReminders(true);
      } else if (hubEditor === 'assignment') {
        const existingAttachment = hubEditing?.attachment || null;
        let uploadedAttachment = assignmentAttachment;
        let didUpload = false;
        if (assignmentAttachment?.uri) {
          const uploaded = await uploadAssignmentAttachment(assignmentAttachment, { groupId });
          uploadedAttachment = { url: uploaded.url || uploaded.secure_url, key: uploaded.key, fileName: assignmentAttachment.name, mimeType: assignmentAttachment.mimeType, size: uploaded.uploadedSize || assignmentAttachment.uploadedSize };
          didUpload = true;
        }
        try {
          if (hubEditing?.type === 'assignment') { await updateGroupAssignment(groupId, hubEditing.id, { title: assignmentTitle.trim(), description: assignmentDescription.trim(), dueAt: assignmentDueAt, priority: assignmentPriority, attachment: uploadedAttachment || null }); await notifyGroupHubMembers(groupId, { title: 'Assignment updated', body: assignmentTitle.trim(), tool: 'assignment', targetId: hubEditing.id }); }
          else await createGroupAssignment(groupId, { title: assignmentTitle, description: assignmentDescription, dueAt: assignmentDueAt, priority: assignmentPriority, attachment: uploadedAttachment || null });
        } catch (error) {
          if (didUpload && uploadedAttachment?.key) await deleteAssignmentAttachment(uploadedAttachment.key).catch(() => {});
          throw error;
        }
        if (existingAttachment?.key && existingAttachment.key !== uploadedAttachment?.key) await deleteAssignmentAttachment(existingAttachment.key).catch(() => {});
        await writeGroupHubAudit(groupId, hubEditing?.type === 'assignment' ? 'assignment_updated' : 'assignment_created', hubEditing?.id || '');
        setAssignmentTitle(''); setAssignmentDescription(''); setAssignmentPriority('normal'); setAssignmentAttachment(null);
      } else if (hubEditor === 'attendance') {
        if (hubEditing?.type === 'attendance') { await updateAttendanceSession(groupId, hubEditing.id, { title: attendanceTitle.trim(), date: attendanceDate }); await notifyGroupHubMembers(groupId, { title: 'Attendance session updated', body: attendanceTitle.trim(), tool: 'attendance', targetId: hubEditing.id }); }
        else await createAttendanceSession(groupId, { title: attendanceTitle, date: attendanceDate, identifierLabel: attendanceIdentifierLabel });
        await writeGroupHubAudit(groupId, hubEditing?.type === 'attendance' ? 'attendance_session_updated' : 'attendance_session_created', hubEditing?.id || '');
        setAttendanceTitle(''); setAttendanceIdentifierLabel('Matric number');
      } else if (hubEditor === 'table') {
        const columns = tableColumns.map((column) => column.trim()).filter(Boolean);
        if (hubEditing?.type === 'table') await updateGroupTable(groupId, hubEditing.id, { title: tableTitle.trim(), columns });
        else await createGroupTable(groupId, { title: tableTitle, columns });
        await writeGroupHubAudit(groupId, hubEditing?.type === 'table' ? 'table_updated' : 'table_created', hubEditing?.id || '');
        setTableTitle(''); setTableColumns(['Item', 'Details']);
      } else if (hubEditor === 'tableRow') {
        const values = { ...tableRowValues, [selectedHubTable.firstColumn]: tableFirstValue, [selectedHubTable.secondColumn]: tableSecondValue };
        if (hubEditing?.type === 'tableRow') await updateGroupTableRow(groupId, selectedHubTable.id, hubEditing.id, { firstValue: tableFirstValue, secondValue: tableSecondValue, values });
        else await addGroupTableRow(groupId, selectedHubTable.id, { firstValue: tableFirstValue, secondValue: tableSecondValue, values });
        await writeGroupHubAudit(groupId, hubEditing?.type === 'tableRow' ? 'table_row_updated' : 'table_row_added', selectedHubTable.id);
        setTableFirstValue(''); setTableSecondValue(''); setTableRowValues({});
      } else if (hubEditor === 'tableColumn') {
        await addGroupTableColumn(groupId, selectedHubTable.id, tableColumnName);
        await writeGroupHubAudit(groupId, 'table_column_added', selectedHubTable.id);
        setTableColumnName('');
      } else {
        if (hubEditing?.type === 'announcement') { await updateGroupAnnouncement(groupId, hubEditing.id, { title: announcementTitle.trim(), description: announcementDescription.trim(), priority: announcementImportant ? 'important' : 'normal', category: announcementCategory }); await notifyGroupHubMembers(groupId, { title: announcementImportant ? `Important update: ${announcementTitle.trim()}` : 'Group update edited', body: announcementDescription.trim(), tool: 'announcement', targetId: hubEditing.id }); }
        else await createGroupAnnouncement(groupId, { title: announcementTitle.trim(), description: announcementDescription.trim(), priority: announcementImportant ? 'important' : 'normal', category: announcementCategory });
        await writeGroupHubAudit(groupId, hubEditing?.type === 'announcement' ? 'announcement_updated' : 'announcement_published', hubEditing?.id || '');
        setAnnouncementTitle(''); setAnnouncementDescription(''); setAnnouncementImportant(false); setAnnouncementCategory('General');
      }
      setHubEditor(null);
      setHubEditing(null);
      showToast(hubEditor === 'schedule' ? 'Class added to schedule' : hubEditor === 'assignment' ? 'Assignment added' : hubEditor === 'attendance' ? 'Attendance session created' : hubEditor === 'table' ? 'Shared table created' : hubEditor === 'tableRow' ? 'Table row added' : 'Announcement published');
    } catch (error) {
      Alert.alert('Could not save', error?.message || 'Please check your details and try again.');
    } finally { setHubSubmitting(false); }
  };

  const confirmScheduleCancellation = (schedule) => Alert.alert('Cancel class', `Cancel ${schedule.courseCode || schedule.title}? Members will see that it is cancelled.`, [
    { text: 'Keep class', style: 'cancel' },
    { text: 'Cancel class', style: 'destructive', onPress: async () => {
      try { await updateGroupSchedule(groupId, schedule.id, { status: 'cancelled' }); await writeGroupHubAudit(groupId, 'schedule_cancelled', schedule.id); await notifyGroupHubMembers(groupId, { title: 'Class cancelled', body: `${schedule.courseCode || schedule.title} has been cancelled.`, tool: 'schedule', targetId: schedule.id }); } catch (error) { Alert.alert('Could not cancel', error?.message || 'Please try again.'); }
    } },
  ]);

  const confirmHubDelete = (type, item) => Alert.alert(`Delete ${type}`, 'This cannot be undone.', [
    { text: 'Keep', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: async () => {
      try {
        if (type === 'assignment') { if (item.attachment?.key) await deleteAssignmentAttachment(item.attachment.key); await deleteGroupAssignment(groupId, item.id); }
        else if (type === 'announcement') await deleteGroupAnnouncement(groupId, item.id);
        else if (type === 'schedule') await deleteGroupSchedule(groupId, item.id);
        else if (type === 'attendance session') await deleteAttendanceSession(groupId, item.id);
        else if (type === 'table') await deleteGroupTable(groupId, item.id);
        else if (type === 'table row') await deleteGroupTableRow(groupId, selectedHubTable.id, item.id);
        await writeGroupHubAudit(groupId, `${type.replace(/ /g, '_')}_deleted`, item.id);
        if (type === 'table') setSelectedHubTable(null);
      } catch (error) { Alert.alert('Could not delete', error?.message || 'Please try again.'); }
    } },
  ]);

  const toggleMemberHubPermission = async (memberId, permission) => {
    const existing = hubPermissions.find((item) => item.memberId === memberId)?.permissions || [];
    const next = existing.includes(permission) ? existing.filter((item) => item !== permission) : [...existing, permission];
    try { await setGroupHubPermissions(groupId, memberId, next); await writeGroupHubAudit(groupId, `permission_${next.includes(permission) ? 'granted' : 'revoked'}:${permission}`, memberId); }
    catch (error) { Alert.alert('Could not update permission', error?.message || 'Please try again.'); }
  };

  const renderWorkspaceTab = () => {
    if (!isMember) return <View style={styles.tabContentInner}><EmptyState title="Join to unlock the group workspace" description="Members can use the feed, chat, directory, media, and files." /></View>;

    const now = Date.now();
    const upcomingSchedules = [...hubSchedules]
      .filter((item) => item.status !== 'cancelled' && getMillis({ createdAt: item.endAt || item.startAt }) >= now)
      .sort((a, b) => getMillis({ createdAt: a.startAt }) - getMillis({ createdAt: b.startAt }));
    const cancelledSchedules = hubSchedules.filter((item) => item.status === 'cancelled');
    const finishedSchedules = hubSchedules.filter((item) => item.status !== 'cancelled' && getMillis({ createdAt: item.endAt || item.startAt }) < now && getMillis({ createdAt: item.endAt || item.startAt }) >= now - 24 * 60 * 60 * 1000);
    const nextSchedule = upcomingSchedules[0] || null;
    const upcomingAssignments = [...hubAssignments].filter((item) => getMillis({ createdAt: item.dueAt }) >= now).sort((a, b) => getMillis({ createdAt: a.dueAt }) - getMillis({ createdAt: b.dueAt }));
    const importantAnnouncements = hubAnnouncements.filter((item) => item.priority === 'important');
    const recentAnnouncements = [...hubAnnouncements].sort((a, b) => getMillis({ createdAt: b.publishedAt }) - getMillis({ createdAt: a.publishedAt }));

    const openTool = (tab) => setActiveTab(tab);
    const renderToolCard = ({ icon, title, description, tab, onPress, available = true }) => (
      <Pressable
        key={title}
        style={[styles.hubToolCard, !available && styles.hubToolCardDisabled]}
        onPress={() => available && (onPress || (() => openTool(tab)))()}
        disabled={!available}
        accessibilityRole="button"
        accessibilityState={{ disabled: !available }}
      >
        <View style={styles.hubToolIcon}><Ionicons name={icon} size={19} color={colors.brand} /></View>
        <Text style={styles.hubToolTitle}>{title}</Text>
        <Text style={styles.hubToolDescription}>{description}</Text>
        {!available ? <Text style={styles.hubComingSoon}>Coming soon</Text> : null}
      </Pressable>
    );

    const renderScheduleCard = (item, showActions = true) => {
      const millis = getMillis({ createdAt: item.startAt });
      const date = millis ? new Date(millis) : null;
      return (
        <View key={item.id} style={styles.hubEventCard}>
          <View style={styles.hubDateBadge}>
            <Text style={styles.hubDateDay}>{date ? date.getDate() : '—'}</Text>
            <Text style={styles.hubDateMonth}>{date ? date.toLocaleDateString([], { month: 'short' }) : 'Date'}</Text>
          </View>
          <View style={styles.hubEventBody}>
            <Text style={styles.hubEventCode} numberOfLines={1}>{item.courseCode || 'CLASS'} · {item.status === 'cancelled' ? 'CANCELLED' : date ? date.toLocaleDateString([], { weekday: 'short' }) : 'SCHEDULED'}</Text>
            <Text style={styles.hubEventTitle} numberOfLines={2}>{item.title || 'Class session'}</Text>
            <Text style={styles.hubEventMeta}>{date ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : hubDateTime(item.startAt)}{item.endAt ? `–${timeLabel(getMillis({ createdAt: item.endAt }))}` : ''}{item.venue ? ` · ${item.venue}` : ''}</Text>
            {item.classType ? <Text style={styles.postTime}>{item.classType}</Text> : null}
            <Pressable onPress={() => openHubItemShare('schedule', item)} hitSlop={8} accessibilityRole="button"><Text style={styles.hubTextLink}>Share class</Text></Pressable>
            {showActions && canManageSchedules ? <View style={{ flexDirection: 'row', gap: 14, paddingTop: 5 }}><Pressable onPress={() => openHubEditorForEdit('schedule', item)} hitSlop={8} accessibilityRole="button"><Text style={{ color: colors.brand, fontSize: 11, fontWeight: '800' }}>Edit</Text></Pressable>{item.status !== 'cancelled' ? <Pressable onPress={() => confirmScheduleCancellation(item)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Cancel ${item.courseCode || item.title}`}><Text style={{ color: colors.danger, fontSize: 11, fontWeight: '800' }}>Cancel</Text></Pressable> : null}<Pressable onPress={() => confirmHubDelete('schedule', item)} hitSlop={8} accessibilityRole="button"><Text style={{ color: colors.danger, fontSize: 11, fontWeight: '800' }}>Delete</Text></Pressable></View> : null}
          </View>
          {item.status === 'cancelled' ? <Ionicons name="close-circle" size={18} color={colors.danger} /> : <Ionicons name="chevron-forward" size={17} color={colors.textTertiary} />}
        </View>
      );
    };

    const renderFinishedScheduleCard = (item) => (
      <View key={`finished-${item.id}`} style={styles.hubNoticeCard}>
        <Text style={styles.hubNoticeTitle}>{item.courseCode || 'CLASS'} · {item.title || 'Class session'}</Text>
        <Text style={styles.postTime}>Finished {hubDateTime(item.endAt || item.startAt)}</Text>
        {canManageSchedules ? <Pressable onPress={() => confirmHubDelete('schedule', item)} hitSlop={8} accessibilityRole="button"><Text style={{ color: colors.danger, fontSize: 12, fontWeight: '800' }}>Delete</Text></Pressable> : null}
      </View>
    );

    if (activeTab === 'Hub') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubHero}>
          <View style={styles.hubHeroTop}>
            <View style={styles.hubHeroIcon}><Ionicons name="school-outline" size={23} color={colors.brand} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={styles.hubEyebrow}>Your academic workspace</Text>
              <Text style={styles.hubHeading}>Group Hub</Text>
            </View>
          </View>
          <Text style={styles.hubSubtitle}>Keep classes, important updates and group activities organized in one place.</Text>
        </View>

        <View style={styles.hubStatsRow}>
          <View style={styles.hubStatCard}>
            <Text style={styles.hubStatValue}>{upcomingSchedules.length}</Text>
            <Text style={styles.hubStatLabel}>Upcoming classes</Text>
          </View>
          <View style={styles.hubStatCard}>
            <Text style={styles.hubStatValue}>{upcomingAssignments.length}</Text>
            <Text style={styles.hubStatLabel}>Open assignments</Text>
          </View>
          <View style={styles.hubStatCard}>
            <Text style={styles.hubStatValue}>{importantAnnouncements.length}</Text>
            <Text style={styles.hubStatLabel}>Important</Text>
          </View>
        </View>

        <View style={styles.hubSectionHeader}>
          <Text style={styles.hubSectionTitle}>Next on your schedule</Text>
          <Pressable onPress={() => setActiveTab('Schedule')} hitSlop={8}><Text style={styles.hubTextLink}>View all</Text></Pressable>
        </View>
        {nextSchedule ? renderScheduleCard(nextSchedule, false) : (
          <View style={styles.hubEmptyPanel}>
            <Ionicons name="calendar-clear-outline" size={25} color={colors.textTertiary} />
            <Text style={styles.hubToolTitle}>Nothing scheduled yet</Text>
            <Text style={[styles.hubSubtitle, { textAlign: 'center' }]}>New classes and activities added by your group will appear here.</Text>
            {canManageSchedules ? <Pressable style={[styles.publishButton, { marginTop: 3 }]} onPress={() => openNewHubEditor('schedule')}><Text style={styles.publishText}>Add class schedule</Text></Pressable> : null}
          </View>
        )}

        {upcomingAssignments.length ? <><View style={styles.hubSectionHeader}><Text style={styles.hubSectionTitle}>Upcoming assignment</Text><Pressable onPress={() => setActiveTab('Assignments')} hitSlop={8}><Text style={styles.hubTextLink}>View all</Text></Pressable></View><View style={styles.hubNoticeCard}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}><View style={styles.hubToolIcon}><Ionicons name="clipboard-outline" size={18} color={colors.brand} /></View><View style={{ flex: 1 }}><Text style={styles.hubNoticeTitle}>{upcomingAssignments[0].title}</Text><Text style={styles.postTime}>Due {hubDateTime(upcomingAssignments[0].dueAt)}</Text></View></View>{upcomingAssignments[0].description ? <Text style={styles.hubNoticeBody} numberOfLines={2}>{upcomingAssignments[0].description}</Text> : null}</View></> : null}

        <View style={styles.hubSectionHeader}>
          <Text style={styles.hubSectionTitle}>Quick access</Text>
          <Pressable onPress={() => setActiveTab('Tools')} hitSlop={8}><Text style={styles.hubTextLink}>All tools</Text></Pressable>
        </View>
        <View style={styles.hubToolGrid}>
          {renderToolCard({ icon: 'calendar-outline', title: 'Class schedule', description: 'View upcoming classes', tab: 'Schedule' })}
          {renderToolCard({ icon: 'megaphone-outline', title: 'Announcements', description: 'Important group updates', tab: 'Updates' })}
          {renderToolCard({ icon: 'clipboard-outline', title: 'Assignments', description: 'Track academic deadlines', tab: 'Assignments' })}
          {renderToolCard({ icon: 'grid-outline', title: 'Shared tables', description: 'Organize group information', tab: 'Tables' })}
        </View>

        {recentAnnouncements.length ? (
          <>
            <View style={styles.hubSectionHeader}>
              <Text style={styles.hubSectionTitle}>Recent updates</Text>
              <Pressable onPress={() => setActiveTab('Updates')} hitSlop={8}><Text style={styles.hubTextLink}>See all</Text></Pressable>
            </View>
            {recentAnnouncements.slice(0, 2).map((item) => (
              <View key={item.id} style={[styles.hubNoticeCard, item.priority === 'important' && styles.hubNoticeImportant]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name={item.priority === 'important' ? 'alert-circle' : 'megaphone-outline'} size={17} color={item.priority === 'important' ? colors.danger : colors.brand} />
                  <Text style={styles.hubNoticeTitle} numberOfLines={1}>{item.title}</Text>
                  {item.priority === 'important' ? <Text style={styles.hubComingSoon}>Important</Text> : null}
                </View>
                <Text style={styles.hubNoticeBody} numberOfLines={2}>{item.description}</Text>
                <Text style={styles.postTime}>{hubDateTime(item.publishedAt)}</Text>
              </View>
            ))}
          </>
        ) : null}
      </ScrollView>
    );

    if (activeTab === 'Schedule') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubSectionHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hubHeading}>Class schedule</Text>
            <Text style={styles.hubSubtitle}>Stay ahead of lectures and group activities.</Text>
          </View>
          {canManageSchedules ? <Pressable style={styles.publishButton} onPress={() => openNewHubEditor('schedule')}><Text style={styles.publishText}>＋ Add class</Text></Pressable> : null}
        </View>
        {upcomingSchedules.length ? upcomingSchedules.map((item) => renderScheduleCard(item)) : (
          <View style={styles.hubEmptyPanel}>
            <Ionicons name="calendar-outline" size={27} color={colors.textTertiary} />
            <Text style={styles.hubToolTitle}>No upcoming classes</Text>
            <Text style={[styles.hubSubtitle, { textAlign: 'center' }]}>When an admin schedules a class, members will find the date, time and venue here.</Text>
            {canManageSchedules ? <Pressable style={[styles.publishButton, { marginTop: 3 }]} onPress={() => openNewHubEditor('schedule')}><Text style={styles.publishText}>Create first schedule</Text></Pressable> : null}
          </View>
        )}
        {finishedSchedules.length ? <>
          <View style={styles.hubSectionHeader}><Text style={styles.hubSectionTitle}>Recently finished</Text></View>
          {finishedSchedules.map((item) => renderFinishedScheduleCard(item))}
        </> : null}
        {cancelledSchedules.length ? <>
          <View style={styles.hubSectionHeader}><Text style={styles.hubSectionTitle}>Cancelled classes</Text></View>
          {cancelledSchedules.map((item) => renderScheduleCard(item))}
        </> : null}
      </ScrollView>
    );

    if (activeTab === 'Assignments') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubSectionHeader}><View><Text style={styles.hubHeading}>Assignments</Text><Text style={styles.hubSubtitle}>Deadlines your group can plan around.</Text></View>{canManageAssignments ? <Pressable style={styles.publishButton} onPress={() => openNewHubEditor('assignment')}><Text style={styles.publishText}>＋ Add</Text></Pressable> : null}</View>
        {hubAssignments.length ? hubAssignments.map((item) => {
          const complete = assignmentProgress.some((progress) => progress.assignmentId === item.id && progress.userId === uid);
          const progressKey = `${item.id}_${uid}`;
          const progressSaving = Boolean(assignmentProgressUpdating[progressKey]);
          const dueAtMs = getMillis({ createdAt: item.dueAt });
          const overdue = !complete && dueAtMs > 0 && dueAtMs < Date.now();
          return (
            <View key={item.id} style={[styles.hubNoticeCard, complete && { borderColor: colors.teal }]}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                <View style={styles.hubToolIcon}><Ionicons name={complete ? 'checkmark-done-outline' : 'clipboard-outline'} size={19} color={complete ? colors.teal : colors.brand} /></View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={styles.hubNoticeTitle}>{item.title}</Text>
                  <Text style={styles.postTime}>{overdue ? 'Overdue' : 'Due'} {hubDateTime(item.dueAt)} · {item.priority || 'normal'} priority</Text>
                </View>
                <View style={{ borderWidth: 1, borderColor: complete ? colors.teal : colors.borderDefault, borderRadius: 5, paddingHorizontal: 8, paddingVertical: 4 }}>
                  <Text style={{ color: complete ? colors.teal : colors.textSecondary, fontSize: 10, fontWeight: '800' }}>{complete ? 'DONE' : overdue ? 'LATE' : 'OPEN'}</Text>
                </View>
              </View>
              {item.description ? <Text style={[styles.hubNoticeBody, { marginTop: 10 }]} numberOfLines={3}>{item.description}</Text> : null}
              {item.attachment?.url ? <View style={[styles.linkCard, { marginTop: 10 }]}><Pressable onPress={() => viewAssignmentAttachment(item.attachment)} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }} accessibilityRole="button" accessibilityLabel={`View ${item.attachment.fileName || 'assignment attachment'}`}><Ionicons name={String(item.attachment.mimeType || '').startsWith('image/') ? 'image-outline' : 'document-text-outline'} size={18} color={colors.brand} /><View style={{ flex: 1 }}><Text style={styles.linkText} numberOfLines={1}>{item.attachment.fileName || 'Assignment attachment'}</Text><Text style={styles.postTime}>Tap to view</Text></View></Pressable><Pressable onPress={() => downloadAssignmentAttachment(item.attachment)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Download ${item.attachment.fileName || 'assignment attachment'}`}><Ionicons name="download-outline" size={21} color={colors.brand} /></Pressable></View> : null}
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
                <Pressable onPress={() => openHubItemShare('assignment', item)} accessibilityRole="button"><Text style={styles.hubTextLink}>Share</Text></Pressable>
                <Pressable
                  disabled={progressSaving}
                  onPress={async () => {
                    if (assignmentProgressUpdating[progressKey]) return;
                    setAssignmentProgressUpdating((current) => ({ ...current, [progressKey]: true }));
                    try {
                      await saveAssignmentProgress(groupId, item.id, !complete);
                    } catch (error) {
                      Alert.alert('Could not update progress', error.message);
                    } finally {
                      setAssignmentProgressUpdating((current) => ({ ...current, [progressKey]: false }));
                    }
                  }}
                  style={[styles.mediaFilter, complete && styles.mediaFilterActive, { flexDirection: 'row', alignItems: 'center', gap: 6, opacity: progressSaving ? 0.65 : 1 }]}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: progressSaving }}
                >
                  {progressSaving ? <ActivityIndicator size="small" color={complete ? colors.teal : colors.brand} /> : <Ionicons name={complete ? 'arrow-undo-outline' : 'checkmark-circle-outline'} size={16} color={complete ? colors.teal : colors.brand} />}
                  <Text style={[styles.mediaFilterText, complete && styles.mediaFilterTextActive]}>{progressSaving ? 'Saving...' : complete ? 'Undo completion' : 'Mark complete'}</Text>
                </Pressable>
                {canManageAssignments ? <><Pressable onPress={() => openHubEditorForEdit('assignment', item)}><Text style={styles.hubTextLink}>Edit</Text></Pressable><Pressable onPress={() => confirmHubDelete('assignment', item)}><Text style={{ color: colors.danger, fontSize: 12, fontWeight: '800' }}>Delete</Text></Pressable></> : null}
              </View>
            </View>
          );
        }) : <View style={styles.hubEmptyPanel}><Ionicons name="clipboard-outline" size={27} color={colors.textTertiary} /><Text style={styles.hubToolTitle}>No assignments yet</Text><Text style={[styles.hubSubtitle, { textAlign: 'center' }]}>Assignments created by your group will appear here.</Text></View>}
      </ScrollView>
    );

    if (activeTab === 'Attendance') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubSectionHeader}><View><Text style={styles.hubHeading}>Attendance</Text><Text style={styles.hubSubtitle}>Check in to class sessions and activities.</Text></View>{canManageAttendance ? <Pressable style={styles.publishButton} onPress={() => openNewHubEditor('attendance')}><Text style={styles.publishText}>＋ Session</Text></Pressable> : null}</View>
        {attendanceSessions.length ? attendanceSessions.map((item) => {
          const sessionRecords = attendanceRecords.filter((record) => record.sessionId === item.id);
          const checkedIn = sessionRecords.some((record) => record.userId === uid);
          const identifiersByUser = new Map(
            attendanceIdentifiers
              .filter((entry) => entry.sessionId === item.id)
              .map((entry) => [entry.userId, entry])
          );
          const memberById = new Map(members.map((member) => [String(member.uid || member.id), member]));
          return (
            <View key={item.id} style={styles.hubNoticeCard}>
              <Text style={styles.hubNoticeTitle}>{item.title}</Text>
              <Text style={styles.postTime}>{hubDateTime(item.date)} · {sessionRecords.length} checked in</Text>
              <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
                <Pressable onPress={() => openHubItemShare('attendance', item)}><Text style={styles.hubTextLink}>Share</Text></Pressable>
                <Pressable disabled={checkedIn} onPress={() => checkInToAttendance(groupId, item.id)} style={[styles.mediaFilter, checkedIn && styles.mediaFilterActive]}><Text style={[styles.mediaFilterText, checkedIn && styles.mediaFilterTextActive]}>{checkedIn ? 'Checked in' : 'Check in'}</Text></Pressable>
                {canManageAttendance ? <><Pressable onPress={() => openHubEditorForEdit('attendance', item)}><Text style={styles.hubTextLink}>Edit</Text></Pressable><Pressable onPress={() => confirmHubDelete('attendance session', item)}><Text style={{ color: colors.danger, fontSize: 12, fontWeight: '800' }}>Delete</Text></Pressable></> : null}
              </View>
              {canManageAttendance ? (
                <View style={{ marginTop: 14, gap: 8 }}>
                  <Text style={styles.fieldLabel}>Checked-in students</Text>
                  {sessionRecords.length ? sessionRecords.map((record) => {
                    const member = memberById.get(String(record.userId)) || {};
                    const identifier = identifiersByUser.get(record.userId);
                    return (
                      <View key={record.id || `${item.id}_${record.userId}`} style={{ padding: 10, borderRadius: 12, backgroundColor: colors.surfaceSecondary }}>
                        <Text style={styles.memberName}>{member.name || member.displayName || member.username || 'Group member'}</Text>
                        <Text style={styles.postTime}>{identifier?.label || item.identifierLabel || 'Identifier'}: {identifier?.value || 'Details unavailable'}</Text>
                        <Text style={styles.postTime}>Checked in {hubDateTime(record.checkedInAt)}</Text>
                      </View>
                    );
                  }) : <Text style={styles.postTime}>No one has checked in yet.</Text>}
                </View>
              ) : null}
            </View>
          );
        }) : <View style={styles.hubEmptyPanel}><Ionicons name="checkbox-outline" size={27} color={colors.textTertiary} /><Text style={styles.hubToolTitle}>No attendance sessions</Text><Text style={[styles.hubSubtitle, { textAlign: 'center' }]}>Your admin can create a session when attendance is needed.</Text></View>}
      </ScrollView>
    );

    if (activeTab === 'Tables') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubSectionHeader}><View><Text style={styles.hubHeading}>Shared tables</Text><Text style={styles.hubSubtitle}>Keep group information simple and visible.</Text></View><View style={{ flexDirection: 'row', gap: 10 }}>{selectedHubTable ? <Pressable onPress={() => openHubItemShare('table', selectedHubTable)}><Text style={styles.hubTextLink}>Share</Text></Pressable> : null}{canManageTables ? <Pressable style={styles.publishButton} onPress={() => openNewHubEditor('table')}><Text style={styles.publishText}>＋ Table</Text></Pressable> : null}</View></View>
        {hubTables.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>{hubTables.map((item) => <Pressable key={item.id} onPress={() => setSelectedHubTable(item)} style={[styles.mediaFilter, selectedHubTable?.id === item.id && styles.mediaFilterActive]}><Text style={[styles.mediaFilterText, selectedHubTable?.id === item.id && styles.mediaFilterTextActive]}>{item.title}</Text></Pressable>)}</ScrollView> : <View style={styles.hubEmptyPanel}><Ionicons name="grid-outline" size={27} color={colors.textTertiary} /><Text style={styles.hubToolTitle}>No shared tables</Text><Text style={[styles.hubSubtitle, { textAlign: 'center' }]}>Create a table for resources, roles, or study plans.</Text></View>}
        {selectedHubTable ? (() => { const columns = selectedHubTable.columns?.length ? selectedHubTable.columns : [selectedHubTable.firstColumn, selectedHubTable.secondColumn].filter(Boolean); return <View style={styles.hubNoticeCard}><View style={styles.hubSectionHeader}><Text style={styles.hubNoticeTitle}>{selectedHubTable.title}</Text>{canManageTables ? <View style={{ flexDirection: 'row', gap: 12 }}><Pressable onPress={() => { setHubEditing(null); setTableRowValues({}); setTableFirstValue(''); setTableSecondValue(''); setHubEditor('tableRow'); }}><Text style={styles.hubTextLink}>Add row</Text></Pressable><Pressable onPress={() => { setHubEditing(null); setHubEditor('tableColumn'); }}><Text style={styles.hubTextLink}>Column</Text></Pressable></View> : null}</View>{canManageTables ? <View style={{ flexDirection: 'row', gap: 13, flexWrap: 'wrap' }}><Pressable onPress={() => openHubEditorForEdit('table', selectedHubTable)}><Text style={styles.hubTextLink}>Edit table</Text></Pressable><Pressable onPress={() => confirmHubDelete('table', selectedHubTable)}><Text style={{ color: colors.danger, fontSize: 12, fontWeight: '800' }}>Delete table</Text></Pressable>{columns.length > 2 ? columns.slice(2).map((column) => <Pressable key={column} onPress={() => Alert.alert('Remove column', `Remove “${column}” from this table?`, [{ text: 'Keep', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => removeGroupTableColumn(groupId, selectedHubTable.id, column).catch((error) => Alert.alert('Could not remove column', error.message)) }])}><Text style={{ color: colors.danger, fontSize: 12, fontWeight: '800' }}>Remove {column}</Text></Pressable>) : null}</View> : null}<ScrollView horizontal showsHorizontalScrollIndicator={false}><View style={{ minWidth: Math.max(280, columns.length * 135) }}><View style={{ flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.borderDefault, paddingBottom: 8, marginTop: 10 }}>{columns.map((column) => <Text key={column} style={[styles.postTime, { width: 135, fontWeight: '900' }]}>{column}</Text>)}{canManageTables ? <View style={{ width: 85 }} /> : null}</View>{hubTableRows.length ? hubTableRows.map((row) => <View key={row.id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.borderDefault }}>{columns.map((column, index) => <Text key={column} style={[styles.hubNoticeBody, { width: 135 }]} numberOfLines={2}>{row.values?.[column] || (index === 0 ? row.firstValue : index === 1 ? row.secondValue : '—')}</Text>)}{canManageTables ? <View style={{ width: 85, flexDirection: 'row', gap: 9 }}><Pressable onPress={() => openHubEditorForEdit('tableRow', row)}><Ionicons name="create-outline" size={17} color={colors.brand} /></Pressable><Pressable onPress={() => confirmHubDelete('table row', row)}><Ionicons name="trash-outline" size={17} color={colors.danger} /></Pressable></View> : null}</View>) : <Text style={[styles.hubSubtitle, { textAlign: 'center', paddingTop: 12 }]}>No rows yet.</Text>}</View></ScrollView></View>; })() : null}
      </ScrollView>
    );

    if (activeTab === 'Updates') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubSectionHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.hubHeading}>Group updates</Text>
            <Text style={styles.hubSubtitle}>Important notices shared by your group admins.</Text>
          </View>
          {canManageAnnouncements ? <Pressable style={styles.publishButton} onPress={() => openNewHubEditor('announcement')}><Text style={styles.publishText}>＋ Publish</Text></Pressable> : null}
        </View>
        {recentAnnouncements.length ? recentAnnouncements.map((item) => (
          <View key={item.id} style={[styles.hubNoticeCard, item.priority === 'important' && styles.hubNoticeImportant]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
              <View style={styles.hubToolIcon}><Ionicons name={item.priority === 'important' ? 'alert-circle' : 'megaphone-outline'} size={18} color={item.priority === 'important' ? colors.danger : colors.brand} /></View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.hubNoticeTitle}>{item.title}</Text>
                <Text style={styles.postTime}>{hubDateTime(item.publishedAt)}</Text>
              </View>
              {item.priority === 'important' ? <Text style={[styles.hubComingSoon, { color: colors.danger }]}>Important</Text> : null}
            </View>
            <Text style={styles.hubNoticeBody}>{item.description}</Text>
            <Pressable onPress={() => openHubItemShare('announcement', item)}><Text style={styles.hubTextLink}>Share update</Text></Pressable>
            {canManageAnnouncements ? <View style={{ flexDirection: 'row', gap: 14 }}><Pressable onPress={() => openHubEditorForEdit('announcement', item)}><Text style={styles.hubTextLink}>Edit</Text></Pressable><Pressable onPress={() => confirmHubDelete('announcement', item)}><Text style={{ color: colors.danger, fontSize: 12, fontWeight: '800' }}>Delete</Text></Pressable></View> : null}
          </View>
        )) : <EmptyState title="No updates yet" description="Important announcements from your group will appear here." />}
      </ScrollView>
    );

    if (activeTab === 'Tools') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} showsVerticalScrollIndicator={false}>
        <View style={styles.hubHero}>
          <Text style={styles.hubEyebrow}>Group productivity</Text>
          <Text style={styles.hubHeading}>Academic tools</Text>
          <Text style={styles.hubSubtitle}>A focused academic workspace for schedules, deadlines, check-ins, decisions, and shared information.</Text>
        </View>
        <Text style={styles.hubSectionTitle}>Academic</Text>
        <View style={styles.hubToolGrid}>
          {renderToolCard({ icon: 'calendar-outline', title: 'Class schedule', description: 'View class times and venues', tab: 'Schedule' })}
          {renderToolCard({ icon: 'clipboard-outline', title: 'Assignments', description: 'Track tasks and due dates', tab: 'Assignments' })}
          {renderToolCard({ icon: 'checkbox-outline', title: 'Attendance', description: 'Record class attendance', tab: 'Attendance' })}
        </View>
        <Text style={styles.hubSectionTitle}>Collaboration</Text>
        <View style={styles.hubToolGrid}>
          {renderToolCard({ icon: 'grid-outline', title: 'Shared tables', description: 'Build shared class tables', tab: 'Tables' })}
          {renderToolCard({ icon: 'stats-chart-outline', title: 'Polls', description: 'Collect group decisions', onPress: () => { setActiveTab('Chat'); setPollVisible(true); } })}
          {renderToolCard({ icon: 'folder-open-outline', title: 'Shared resources', description: 'Open group files', tab: 'Files' })}
        </View>
        <Text style={styles.hubSectionTitle}>Communication</Text>
        <View style={styles.hubToolGrid}>
          {renderToolCard({ icon: 'megaphone-outline', title: 'Announcements', description: 'Publish important updates', tab: 'Updates' })}
          {renderToolCard({ icon: 'chatbubble-ellipses-outline', title: 'Group chat', description: 'Talk with your class', tab: 'Chat' })}
        </View>

        {isAdmin ? (
          <>
            <View style={styles.hubSectionHeader}>
              <Text style={styles.hubSectionTitle}>Delegated access</Text>
              <Text style={styles.hubComingSoon}>Admin only</Text>
            </View>
            <Text style={styles.hubSubtitle}>Give trusted members permission to manage specific Group Hub features without making them full group admins.</Text>
            {members.filter((member) => member.uid !== group?.ownerId).map((member) => {
              const assigned = hubPermissions.find((item) => item.memberId === member.uid)?.permissions || [];
              return (
                <View key={member.uid} style={styles.hubPermissionCard}>
                  <View style={styles.hubPermissionHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.hubToolTitle}>{member.name || 'Group member'}</Text>
                      <Text style={styles.postTime}>{assigned.length ? `${assigned.length} permission${assigned.length === 1 ? '' : 's'} assigned` : 'No delegated permissions'}</Text>
                    </View>
                    <Ionicons name="person-circle-outline" size={23} color={colors.brand} />
                  </View>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7 }}>
                    {HUB_PERMISSIONS.map((permission) => (
                      <Pressable key={permission} onPress={() => toggleMemberHubPermission(member.uid, permission)} style={[styles.mediaFilter, assigned.includes(permission) && styles.mediaFilterActive]} accessibilityRole="button" accessibilityState={{ selected: assigned.includes(permission) }}>
                        <Text style={[styles.mediaFilterText, assigned.includes(permission) && styles.mediaFilterTextActive]}>{permission.replace(/s$/, '').replace(/^./, (letter) => letter.toUpperCase())}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              );
            })}
            {!members.length ? <EmptyState title="No members to manage" description="Group members will appear here when they join." /> : null}
          </>
        ) : null}
      </ScrollView>
    );

    if (activeTab === 'Feed') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner} keyboardShouldPersistTaps="handled">
        <View style={styles.postComposer}>
          <TextInput value={postDraft} onChangeText={setPostDraft} placeholder="Share something with the group" placeholderTextColor={colors.textTertiary} style={styles.postInput} multiline maxLength={2000} />
          {postAttachment ? <Text style={styles.postAttachmentChip} numberOfLines={1}>{postAttachment.kind === 'image' ? 'Image: ' : 'File: '}{postAttachment.name}</Text> : null}
          <View style={styles.postComposerActions}>
            <Pressable style={styles.postMediaButton} onPress={pickPostImage} accessibilityLabel="Add image"><Ionicons name="image-outline" size={19} color={colors.brand} /></Pressable>
            <Pressable style={styles.postMediaButton} onPress={pickPostFile} accessibilityLabel="Add file"><Ionicons name="attach-outline" size={19} color={colors.brand} /></Pressable>
            {postAttachment ? <Pressable onPress={() => setPostAttachment(null)}><Ionicons name="close-circle" size={20} color={colors.textTertiary} /></Pressable> : <View style={{ flex: 1 }} />}
            <Pressable style={[styles.publishButton, posting && { opacity: 0.65 }]} onPress={submitGroupPost} disabled={posting || (!postDraft.trim() && !postAttachment)}>
              {posting ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.publishText}>Publish</Text>}
            </Pressable>
          </View>
        </View>
        {posts.length ? posts.map(renderPostCard) : <EmptyState title="No posts yet" description="Start the group feed with an update, image, or file." />}
      </ScrollView>
    );
    if (activeTab === 'Members') return (
      <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner}>
        <TextInput value={memberSearch} onChangeText={setMemberSearch} placeholder="Search members" placeholderTextColor={colors.textTertiary} style={styles.memberSearch} accessibilityLabel="Search group members" />
        {members.filter((member) => `${member.name || ''} ${member.email || ''}`.toLowerCase().includes(memberSearch.trim().toLowerCase())).length ? members.filter((member) => `${member.name || ''} ${member.email || ''}`.toLowerCase().includes(memberSearch.trim().toLowerCase())).map((member) => (
          <Pressable key={member.id || member.uid} style={styles.memberRow} onPress={() => openProfile(member.uid)}>
            <View style={styles.memberAvatar}>
              {member.avatar ? <Image source={{ uri: member.avatar }} style={styles.postAvatarImage} /> : <Text style={styles.postAvatarText}>{initialsForName(member.name)}</Text>}
            </View>
            <View style={styles.memberCopy}>
              <Text style={styles.memberName}>{member.uid === uid ? `${member.name || 'Student'} (You)` : member.name || 'Student'}</Text>
              <Text style={styles.memberRole}>{member.role === 'owner' ? 'Group owner' : member.role === 'admin' ? 'Admin' : member.role === 'moderator' ? 'Moderator' : 'Member'}</Text>
            </View>
            {isOwnerOrAdmin && member.uid !== uid && member.uid !== group?.ownerId ? (
              <Pressable onPress={(event) => { event.stopPropagation?.(); confirmRemoveMember(member); }} style={styles.removeMemberButton} disabled={busy} accessibilityRole="button" accessibilityLabel={`Remove ${member.name || 'member'}`}>
                {busy ? <ActivityIndicator size="small" color={colors.red} /> : <Ionicons name="person-remove-outline" size={17} color={colors.red} />}
              </Pressable>
            ) : null}
          </Pressable>
        )) : <EmptyState title={memberSearch ? 'No matching members' : 'No members found'} description={memberSearch ? 'Try a different name or email.' : 'Members will appear here.'} />}
      </ScrollView>
    );
    if (activeTab === 'Media' || activeTab === 'Files') {
      const availableFilters = activeTab === 'Media' ? ['all', 'image', 'video', 'document', 'link'] : ['document'];
      const items = sharedMedia.filter((item) => activeTab === 'Files' ? item.kind === 'document' : mediaFilter === 'all' || item.kind === mediaFilter);
      return (
        <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner}>
          {activeTab === 'Media' ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.mediaFilters}>{availableFilters.map((filter) => <Pressable key={filter} onPress={() => setMediaFilter(filter)} style={[styles.mediaFilter, mediaFilter === filter && styles.mediaFilterActive]}><Text style={[styles.mediaFilterText, mediaFilter === filter && styles.mediaFilterTextActive]}>{filter[0].toUpperCase() + filter.slice(1)}</Text></Pressable>)}</ScrollView> : null}
          {items.length ? <View style={styles.mediaGrid}>{items.map((item) => item.kind === 'image' ? (
            <Pressable key={item.id} style={styles.mediaTile} onPress={() => setViewerMedia(item)} accessibilityRole="imagebutton" accessibilityLabel={`Open ${item.name || 'image'}`}><Image source={{ uri: item.url }} style={styles.mediaTileImage} /><View style={styles.mediaTileOverlay}><Ionicons name="expand-outline" size={20} color="#FFFFFF" /></View></Pressable>
          ) : item.kind === 'video' ? (
            <Pressable key={item.id} style={styles.mediaTile} onPress={() => setViewerMedia(item)} accessibilityRole="button" accessibilityLabel={`Play ${item.name || 'video'}`}><View style={styles.mediaTileDoc}><Ionicons name="play-circle-outline" size={34} color={colors.brand} /><Text style={styles.mediaTileName} numberOfLines={2}>{item.name || 'Video'}</Text></View></Pressable>
          ) : (
            <Pressable key={item.id} style={styles.postFile} onPress={() => setViewerMedia(item)} accessibilityRole="button"><Ionicons name="document-text-outline" size={21} color={colors.brand} /><Text style={styles.postFileName} numberOfLines={1}>{item.name || 'Document'}</Text><Text style={styles.chatAttachmentMeta}>{formatFileSize(item.size)}</Text></Pressable>
          ))}</View> : <EmptyState title={`No ${activeTab.toLowerCase()} yet`} description={`Shared ${activeTab.toLowerCase()} will appear here.`} />}
        </ScrollView>
      );
    }
    return <ScrollView style={styles.tabContent} contentContainerStyle={styles.tabContentInner}><View style={styles.aboutCard}><Text style={styles.aboutTitle}>About {group.name}</Text><Text style={styles.aboutText}>{group.description || 'No description has been added yet.'}</Text><Text style={styles.aboutText}>{group.privacy === 'private' ? 'Private group — join approval may be required.' : 'Public group — students can join and participate.'}</Text><Text style={styles.aboutText}>{pluralize(Number(group.memberCount || 0), 'member')} · {group.category || 'Community'}</Text></View></ScrollView>;
  };

  const am = activeMessage;
  const activeMine = Boolean(am && uid && am.senderId === uid);
  const activeLocal = Boolean(am?.localStatus);
  const activeFailed = am?.localStatus === 'failed';
  const activeCanModify = activeMine && !am?.deleted && !activeLocal && withinEditWindow(am);
  const canReactActive = Boolean(am && isMember && !am.deleted && !activeLocal);
  const sheetOpt = { styles, colors };

  const requestsCard =
    isAdmin && joinRequests.length ? (
      <View style={styles.requestsCard}>
        <Text style={styles.requestsTitle}>Pending requests ({joinRequests.length})</Text>
        {joinRequests.map((request) => {
          const processing = processingRequestId === request.uid;
          return (
            <View key={request.id || request.uid} style={styles.requestRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.requestName} numberOfLines={1}>{request.name || 'Student'}</Text>
                <Text style={styles.requestMeta} numberOfLines={1}>{request.email || 'Awaiting review'}</Text>
              </View>
              <View style={styles.requestActions}>
                <Pressable style={[styles.requestApprove, processing && styles.requestButtonDisabled]} onPress={() => handleJoinRequestAction(request, 'approve')} disabled={processing}>
                  {processing ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.requestActionText}>Approve</Text>}
                </Pressable>
                <Pressable style={[styles.requestReject, processing && styles.requestButtonDisabled]} onPress={() => handleJoinRequestAction(request, 'reject')} disabled={processing}>
                  <Text style={styles.requestActionText}>Decline</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
      </View>
    ) : null;

  const listHeader = group ? (
    <>
      {requestsCard}

      {!isMember ? (
        <>
          <Pressable style={[styles.joinButton, requestSent && styles.joinButtonMuted]} onPress={join} disabled={busy || requestSent} accessibilityRole="button">
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : requestSent ? (
              <>
                <Ionicons name="time-outline" size={16} color={colors.textSecondary} />
                <Text style={[styles.joinText, styles.joinTextMuted]}>Request sent · waiting for approval</Text>
              </>
            ) : (
              <>
                <Ionicons name={group.privacy === 'private' ? 'lock-closed-outline' : 'add-circle-outline'} size={16} color="#fff" />
                <Text style={styles.joinText}>{group.privacy === 'private' ? 'Request access' : 'Join group'}</Text>
              </>
            )}
          </Pressable>
          <EmptyState title="Join to see the conversation" description="Members can read and send messages in this group." />
        </>
      ) : loadingOlderMessages ? (
        <View style={styles.listHeaderLoading}><ActivityIndicator size="small" color={colors.brand} /></View>
      ) : null}
    </>
  ) : null;

  const listEmpty = isMember ? (
    messagesLoading ? (
      <MessageSkeleton styles={styles} />
    ) : loadError ? (
      <View style={styles.centerFill}>
        <EmptyState title="Couldn't load messages" description="Check your connection and try again." />
        <Pressable
          style={styles.retryButton}
          onPress={() => {
            setLoadError(false);
            setMessagesLoading(true);
            setReloadKey((key) => key + 1);
          }}
          accessibilityRole="button"
        >
          <Ionicons name="refresh" size={16} color="#fff" />
          <Text style={styles.retryButtonText}>Try again</Text>
        </Pressable>
      </View>
    ) : (
      <EmptyState
        title="No messages yet"
        description={group?.welcomeMessage?.trim() || (canSendMessages ? 'Say hello to get the conversation started.' : 'Admins will post here.')}
      />
    )
  ) : null;

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom']}>
      {group ? (
        <View style={styles.screen}>
          <View style={styles.conversationHeader}>
            <Pressable style={styles.conversationBack} onPress={() => router.back()} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={25} color={colors.textPrimary} />
            </Pressable>
            <Pressable style={styles.conversationAvatar} onPress={() => setActiveTab('About')} accessibilityRole="button" accessibilityLabel="View group information">
              {groupPhotoUrl ? <Image source={{ uri: groupPhotoUrl }} style={styles.conversationAvatarImage} /> : <Text style={styles.conversationAvatarText}>{initialsForName(group.name)}</Text>}
            </Pressable>
            <Pressable style={styles.conversationIdentity} onPress={() => setActiveTab('About')} accessibilityRole="button" accessibilityLabel="View group information">
              <Text style={styles.conversationName} numberOfLines={1}>{group.name}</Text>
              <Text style={styles.conversationStatus} numberOfLines={1}>{group.allowMemberMessages === false ? 'Announcements' : `${pluralize(Number(group.memberCount || 0), 'member')} · Group chat`}</Text>
            </Pressable>

            {isAdmin ? (
              <Pressable style={styles.conversationAction} onPress={openEdit} hitSlop={8} accessibilityRole="button" accessibilityLabel="Edit group">
                <Ionicons name="create-outline" size={18} color={colors.brand} />
              </Pressable>
            ) : null}
            {isMember ? (
              <Pressable style={styles.conversationAction} onPress={() => setGroupOptionsVisible(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel="Group options">
                <Ionicons name="ellipsis-vertical" size={19} color={colors.brand} />
              </Pressable>
            ) : null}
          </View>
          <View style={styles.flex}>
            {activeTab === 'Chat' && isMember ? null : listHeader}
            <View style={styles.groupTabs}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.groupTabsContent}>
                {groupTabs.map((tab) => {
                  const active = activeTab === tab.key;
                  return <Pressable key={tab.key} onPress={() => setActiveTab(tab.key)} style={[styles.groupTab, active && styles.groupTabActive]} accessibilityRole="tab" accessibilityState={{ selected: active }}><Ionicons name={tab.icon} size={17} color={active ? colors.brand : colors.textSecondary} /><Text style={[styles.groupTabText, active && styles.groupTabTextActive]}>{tab.label}</Text>{tab.count ? <Text style={styles.tabCount}>{tab.count}</Text> : null}</Pressable>;
                })}
              </ScrollView>
            </View>
            {activeTab === 'Chat' ? <>
            <KeyboardAvoidingView
              // Android already resizes the app window (see app.config.js). Applying
              // `height` here as well makes the composer avoid the keyboard twice.
              behavior={Platform.OS === 'ios' ? 'padding' : undefined}
              style={styles.chatKeyboardAvoiding}
            >
            <View style={styles.chatArea}>
              {chatWallpaper.gradient ? (
                <LinearGradient
                  colors={isDark && chatWallpaper.darkGradient ? chatWallpaper.darkGradient : chatWallpaper.gradient}
                  style={styles.chatAppearanceBackground}
                  pointerEvents="none"
                />
              ) : null}
              <FlatList
                ref={scrollRef}
                style={styles.flex}
                contentContainerStyle={styles.chatContent}
                showsVerticalScrollIndicator={false}
                onScroll={onScroll}
                scrollEventThrottle={16}
                onContentSizeChange={handleContentSizeChange}
                maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                data={listData}
                keyExtractor={(item) => item.key}
                renderItem={renderItem}
                initialNumToRender={20}
                maxToRenderPerBatch={12}
                windowSize={11}
                ListEmptyComponent={listEmpty}
              />

              {showJumpToLatest && isMember ? (
                <Pressable
                  style={styles.jumpButton}
                  onPress={() => {
                    nearBottomRef.current = true;
                    setNewBelow(0);
                    scrollToLatest(true);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Jump to latest message"
                >
                  <Ionicons name="chevron-down" size={20} color={colors.brand} />
                  {newBelow > 0 ? (
                    <View style={styles.jumpBadge}>
                      <Text style={styles.jumpBadgeText}>{newBelow > 99 ? '99+' : newBelow}</Text>
                    </View>
                  ) : null}
                </Pressable>
              ) : null}

              {toast ? (
                <Animated.View pointerEvents="none" style={[styles.toast, { opacity: toastOpacity }]}>
                  <Text style={styles.toastText}>{toast}</Text>
                </Animated.View>
              ) : null}
            </View>

            {isMember ? (
              <View style={styles.composerOuter}>
                {editingMessage ? (
                  <View style={styles.replyPreview}>
                    <View style={[styles.replyPreviewBar, { backgroundColor: colors.brand }]} />
                    <View style={styles.replyPreviewBody}>
                      <Text style={styles.replyPreviewLabel}>Editing message</Text>
                      <Text style={styles.replyPreviewText} numberOfLines={2}>{editingMessage.text || ''}</Text>
                    </View>
                    <Pressable onPress={cancelEditingMessage} hitSlop={8} accessibilityLabel="Cancel editing">
                      <Ionicons name="close-circle" size={20} color={colors.textTertiary} />
                    </Pressable>
                  </View>
                ) : replyTo ? (
                  <View style={styles.replyPreview}>
                    <View style={[styles.replyPreviewBar, { backgroundColor: colorForName(replyTo.senderName || 'S') }]} />
                    <View style={styles.replyPreviewBody}>
                      <Text style={styles.replyPreviewLabel}>Replying to {replyTo.senderName || 'Student'}</Text>
                      <Text style={styles.replyPreviewText} numberOfLines={1}>{messagePreview(replyTo)}</Text>
                    </View>
                    <Pressable onPress={() => setReplyTo(null)} hitSlop={8} accessibilityLabel="Cancel reply">
                      <Ionicons name="close-circle" size={20} color={colors.textTertiary} />
                    </Pressable>
                  </View>
                ) : null}

                <View style={[styles.composer, { paddingBottom: keyboardVisible ? 10 : Platform.OS === 'ios' ? 24 : 12 }]}>
                  {!canSendMessages ? (
                    <View style={styles.permissionNotice}>
                      <Ionicons name="lock-closed-outline" size={14} color={colors.brandDark} />
                      <Text style={styles.permissionNoticeText}>Only admins can send messages in this group.</Text>
                    </View>
                  ) : (
                    <>
                    {chatAttachment ? (
                      <View style={styles.attachmentPreview}>
                        <View style={styles.attachmentPreviewThumb}>
                          {chatAttachment.kind === 'image' ? <Image source={{ uri: chatAttachment.uri }} style={styles.attachmentPreviewImage} /> : <Ionicons name={chatAttachment.kind === 'video' ? 'videocam-outline' : 'document-text-outline'} size={18} color={colors.brand} />}
                        </View>
                        <Text style={styles.attachmentPreviewName} numberOfLines={1}>{chatAttachment.name}</Text>
                        <Pressable onPress={() => setChatAttachment(null)} accessibilityRole="button" accessibilityLabel="Remove attachment"><Ionicons name="close-circle" size={21} color={colors.textTertiary} /></Pressable>
                      </View>
                    ) : null}
                    <View style={styles.composerInputRow}>
                      <Pressable accessibilityRole="button" accessibilityLabel="Open message tools" style={styles.stickerButton} onPress={() => setComposerToolsVisible(true)} disabled={Boolean(editingMessage) || chatUploading}>
                        <Ionicons name="add" size={24} color={editingMessage || chatUploading ? colors.textTertiary : colors.brand} />
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Open sticker picker"
                        style={styles.stickerButton}
                        onPress={() => setStickerPickerVisible(true)}
                        disabled={Boolean(editingMessage)}
                      >
                        <Ionicons name="happy-outline" size={22} color={editingMessage ? colors.textTertiary : colors.brand} />
                      </Pressable>
                      <View style={[styles.inputPill, editingMessage && styles.inputPillEditing]}>
                        <TextInput
                          ref={inputRef}
                          value={activeText}
                          onChangeText={handleDraftChange}
                          placeholder={editingMessage ? 'Edit your message' : 'Write a message'}
                          placeholderTextColor={colors.textTertiary}
                          style={styles.input}
                          multiline
                          maxLength={MAX_LENGTH}
                          accessibilityLabel="Message input"
                        />
                        {nearLimit ? (
                          <Text style={[styles.counter, activeText.length >= MAX_LENGTH && styles.counterLimit]}>
                            {activeText.length}/{MAX_LENGTH}
                          </Text>
                        ) : null}
                      </View>
                      <Animated.View style={{ transform: [{ scale: sendScale }] }}>
                        <Pressable
                          style={[styles.sendButton, !canSubmit && styles.sendButtonDisabled]}
                          onPress={editingMessage ? saveEditedMessage : send}
                          disabled={!canSubmit}
                          accessibilityRole="button"
                          accessibilityLabel={editingMessage ? 'Save edit' : 'Send message'}
                        >
                          {chatUploading ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name={editingMessage ? 'checkmark' : 'send'} size={18} color="#fff" />}
                        </Pressable>
                      </Animated.View>
                    </View>
                    </>
                  )}
                </View>
              </View>
            ) : null}
            </KeyboardAvoidingView>
            </> : <View style={styles.flex}>{renderWorkspaceTab()}</View>}
          </View>

          <StickerPicker
            visible={stickerPickerVisible}
            onClose={() => setStickerPickerVisible(false)}
            onSelect={sendSticker}
            onSelectGif={sendGif}
            onSelectEmoji={(emoji) => handleDraftChange(`${draft || ''}${emoji}`)}
            onBackspace={() => {
              const chars = Array.from(draft || '');
              chars.pop();
              handleDraftChange(chars.join(''));
            }}
            composerValue={activeText}
            onComposerChange={handleDraftChange}
            composerDisabled={!canSubmit}
            onComposerSend={() => { setStickerPickerVisible(false); send(); }}
          />
          <StickerPicker
            visible={Boolean(reactionPickerMessage)}
            onClose={() => setReactionPickerMessage(null)}
            initialMode="emoji"
            emojiOnly
            onSelectEmoji={(emoji) => {
              const target = reactionPickerMessage;
              setReactionPickerMessage(null);
              if (target) toggleReaction(target, emoji);
            }}
          />
          <Modal visible={Boolean(viewerMedia)} transparent animationType="fade" statusBarTranslucent onRequestClose={() => setViewerMedia(null)}>
            <GroupMediaViewer media={viewerMedia} onClose={() => setViewerMedia(null)} />
          </Modal>
          <Modal visible={composerToolsVisible} transparent animationType="slide" onRequestClose={() => setComposerToolsVisible(false)}>
            <Pressable style={styles.actionSheetBackdrop} onPress={() => setComposerToolsVisible(false)}>
              <Pressable style={styles.composerToolsCard} onPress={(event) => event.stopPropagation()}>
                <View style={styles.actionSheetHandleWrap}><View style={styles.actionSheetHandle} /></View>
                <SheetRow styles={styles} colors={colors} icon="image-outline" label="Photo or video" onPress={() => { setComposerToolsVisible(false); pickChatMedia(); }} />
                <SheetRow styles={styles} colors={colors} icon="document-attach-outline" label="Document" onPress={() => { setComposerToolsVisible(false); pickChatDocument(); }} />
                <SheetRow styles={styles} colors={colors} icon="bar-chart-outline" label="Create poll" onPress={() => { setComposerToolsVisible(false); openPollEditor(); }} />
              </Pressable>
            </Pressable>
          </Modal>
          <Modal visible={Boolean(editingPost)} transparent animationType="fade" onRequestClose={() => setEditingPost(null)}>
            <Pressable style={styles.actionSheetBackdrop} onPress={() => setEditingPost(null)}>
              <Pressable style={styles.actionSheetCard} onPress={(event) => event.stopPropagation()}>
                <Text style={{ color: colors.textPrimary, fontSize: 18, fontWeight: '800', marginBottom: 12 }}>Edit post</Text>
                <TextInput value={editPostText} onChangeText={setEditPostText} style={[styles.fieldInput, styles.fieldTextArea]} multiline maxLength={2000} placeholder="Share an update" placeholderTextColor={colors.textTertiary} accessibilityLabel="Edit group post" />
                <View style={{ flexDirection: 'row', gap: 10 }}>
                  <Pressable style={[styles.saveButton, { flex: 1, backgroundColor: colors.surfaceSecondary }]} onPress={() => setEditingPost(null)}><Text style={[styles.saveButtonText, { color: colors.textPrimary }]}>Cancel</Text></Pressable>
                  <Pressable style={[styles.saveButton, { flex: 1 }, savingPostEdit && styles.saveButtonDisabled]} onPress={savePostEdit} disabled={savingPostEdit}>{savingPostEdit ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.saveButtonText}>Save</Text>}</Pressable>
                </View>
              </Pressable>
            </Pressable>
          </Modal>
          <Modal visible={pollVisible} transparent animationType="fade" onRequestClose={() => setPollVisible(false)}>
            <Pressable style={styles.actionSheetBackdrop} onPress={() => setPollVisible(false)}>
              <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ width: '100%', justifyContent: 'flex-end' }}>
                <Pressable style={[styles.actionSheetCard, styles.pollEditorCard]} onPress={(event) => event.stopPropagation()}>
                  <View style={styles.actionSheetHandleWrap}><View style={styles.actionSheetHandle} /></View>
                  <ScrollView style={styles.pollEditorScroll} contentContainerStyle={styles.pollEditorContent} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
                    <Text style={{ color: colors.textPrimary, fontSize: 19, fontWeight: '800' }}>{pollEditing ? 'Edit poll' : 'Create poll'}</Text>
                    <Text style={styles.pollEditorSubtitle}>{pollEditing ? 'Update the question or manage your poll.' : 'Ask your group and let everyone vote.'}</Text>
                    {pollHasVotes ? <View style={styles.pollLockedNotice}><Ionicons name="lock-closed-outline" size={16} color={colors.textSecondary} /><Text style={styles.pollLockedNoticeText}>Voting has started, so options and answer mode are locked. You can still edit the question.</Text></View> : null}
                    <TextInput value={pollQuestion} onChangeText={setPollQuestion} style={[styles.fieldInput, { marginBottom: 0 }]} placeholder="Ask a question" placeholderTextColor={colors.textTertiary} maxLength={200} accessibilityLabel="Poll question" />
                    {pollOptions.map((option, index) => (
                      <View key={index} style={styles.pollOptionField}>
                        <TextInput value={option} editable={!pollHasVotes} onChangeText={(value) => setPollOptions((items) => items.map((item, i) => i === index ? value : item))} style={[styles.fieldInput, styles.pollOptionInput, pollHasVotes && { opacity: 0.62 }]} placeholder={`Option ${index + 1}`} placeholderTextColor={colors.textTertiary} maxLength={120} accessibilityLabel={`Poll option ${index + 1}`} />
                        {pollOptions.length > 2 && !pollHasVotes ? <Pressable onPress={() => setPollOptions((items) => items.filter((_, i) => i !== index))} style={styles.pollRemoveOption} accessibilityRole="button" accessibilityLabel={`Remove option ${index + 1}`}><Ionicons name="close" size={18} color={colors.danger} /></Pressable> : null}
                      </View>
                    ))}
                    {pollOptions.length < 6 && !pollHasVotes ? <Pressable onPress={() => setPollOptions((items) => [...items, ''])} style={styles.pollAddOption} accessibilityRole="button"><Ionicons name="add" size={18} color={colors.brand} /><Text style={styles.pollAddOptionText}>Add option</Text></Pressable> : null}
                    <Pressable disabled={pollHasVotes} onPress={() => setPollMultiSelect((value) => !value)} style={[styles.pollMode, pollHasVotes && { opacity: 0.62 }]} accessibilityRole="checkbox" accessibilityState={{ checked: pollMultiSelect, disabled: pollHasVotes }} accessibilityLabel="Allow multiple answers">
                      <View style={styles.pollModeCopy}><Text style={styles.pollModeTitle}>Allow multiple answers</Text><Text style={styles.pollModeHint}>Members can choose more than one option.</Text></View>
                      <Ionicons name={pollMultiSelect ? 'checkbox' : 'square-outline'} size={24} color={colors.brand} />
                    </Pressable>
                    <Pressable style={[styles.saveButton, !canSubmitPoll && styles.saveButtonDisabled]} onPress={submitPoll} disabled={!canSubmitPoll} accessibilityRole="button">
                      {pollSubmitting ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.saveButtonText}>{pollEditing ? 'Save changes' : 'Post poll'}</Text>}
                    </Pressable>
                  </ScrollView>
                </Pressable>
              </KeyboardAvoidingView>
            </Pressable>
          </Modal>
        </View>
      ) : (
        <View style={styles.centerFill}>
          {loading ? <ActivityIndicator size="large" color={colors.brand} /> : <EmptyState title="Group not found" description="This group may have been deleted or is unavailable." />}
        </View>
      )}

      <Modal visible={Boolean(reactionViewer)} transparent animationType="fade" onRequestClose={() => setReactionViewer(null)}>
        <Pressable style={styles.actionSheetBackdrop} onPress={() => setReactionViewer(null)}>
          <Pressable style={styles.reactionViewerCard} onPress={(event) => event.stopPropagation()}>
            <View style={styles.actionSheetHandleWrap}>
              <View style={styles.actionSheetHandle} />
            </View>
            <Text style={styles.reactionViewerTitle}>{reactionViewer?.title || 'Reactions'} · {reactionPeople.length}</Text>
            <ScrollView showsVerticalScrollIndicator={false}>
              {reactionPeople.map((person) => (
                <Pressable key={person.id} style={styles.reactorRow} onPress={() => { setReactionViewer(null); openProfile(person.id); }} accessibilityRole="button" accessibilityLabel={`Open ${person.name}'s profile`}>
                  <View style={styles.reactorAvatar}>
                    {person.avatar ? <Image source={{ uri: person.avatar }} style={styles.reactorAvatarImage} /> : <Text style={styles.reactorAvatarText}>{initialsForName(person.name)}</Text>}
                  </View>
                  <Text style={styles.reactorName} numberOfLines={1}>{person.id === uid ? 'You' : person.name}</Text>
                  <Text style={styles.reactorEmojis}>{person.emojis.join(' ')}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Only the message sender can open this. Readers are derived from each member's own receipt. */}
      <Modal visible={Boolean(readReceiptViewer)} transparent animationType="fade" onRequestClose={() => setReadReceiptViewer(null)}>
        <Pressable style={styles.actionSheetBackdrop} onPress={() => setReadReceiptViewer(null)}>
          <Pressable style={styles.reactionViewerCard} onPress={(event) => event.stopPropagation()}>
            <View style={styles.actionSheetHandleWrap}>
              <View style={styles.actionSheetHandle} />
            </View>
            <Text style={styles.reactionViewerTitle}>Read by · {readReceiptPeople.length}</Text>
            {readReceiptPeople.length ? (
              <ScrollView showsVerticalScrollIndicator={false}>
                {readReceiptPeople.map((person) => (
                  <Pressable key={person.id} style={styles.reactorRow} onPress={() => { setReadReceiptViewer(null); openProfile(person.id); }} accessibilityRole="button" accessibilityLabel={`Open ${person.name}'s profile`}>
                    <View style={styles.reactorAvatar}>
                      {person.avatar ? <Image source={{ uri: person.avatar }} style={styles.reactorAvatarImage} /> : <Text style={styles.reactorAvatarText}>{initialsForName(person.name)}</Text>}
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.reactorName} numberOfLines={1}>{person.name}</Text>
                      {person.readAt ? <Text style={styles.pollMeta}>Read {person.readAt}</Text> : null}
                    </View>
                    <Ionicons name="checkmark-done" size={20} color={colors.brand} />
                  </Pressable>
                ))}
              </ScrollView>
            ) : (
              <View style={{ alignItems: 'center', paddingVertical: 22, gap: 8 }}>
                <Ionicons name="time-outline" size={28} color={colors.textTertiary} />
                <Text style={[styles.pollMeta, { textAlign: 'center' }]}>No one has read this message yet.</Text>
              </View>
            )}
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={Boolean(pollVoterViewer)} transparent animationType="fade" onRequestClose={() => setPollVoterViewer(null)}>
        <Pressable style={styles.actionSheetBackdrop} onPress={() => setPollVoterViewer(null)}>
          <Pressable style={styles.reactionViewerCard} onPress={(event) => event.stopPropagation()}>
            <View style={styles.actionSheetHandleWrap}>
              <View style={styles.actionSheetHandle} />
            </View>
            <Text style={styles.reactionViewerTitle} numberOfLines={1}>{pollVoterViewer?.optionText || 'Option'} · {pollVoterPeople.length} vote{pollVoterPeople.length === 1 ? '' : 's'}</Text>
            {pollVoterPeople.length ? (
              <ScrollView showsVerticalScrollIndicator={false}>
                {pollVoterPeople.map((person) => (
                  <Pressable key={person.id} style={styles.reactorRow} onPress={() => { setPollVoterViewer(null); openProfile(person.id); }} accessibilityRole="button" accessibilityLabel={`Open ${person.name}'s profile`}>
                    <View style={styles.reactorAvatar}>
                      {person.avatar ? <Image source={{ uri: person.avatar }} style={styles.reactorAvatarImage} /> : <Text style={styles.reactorAvatarText}>{initialsForName(person.name)}</Text>}
                    </View>
                    <Text style={styles.reactorName} numberOfLines={1}>{person.name}</Text>
                    <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
                  </Pressable>
                ))}
              </ScrollView>
            ) : <Text style={[styles.pollMeta, { textAlign: 'center', paddingVertical: 18 }]}>No one has voted for this option yet.</Text>}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Message actions: reactions + actions, opened with a long-press */}
      <Modal visible={Boolean(activeMessage)} transparent animationType="fade" onRequestClose={() => setActiveMessage(null)}>
        <Pressable style={styles.actionSheetBackdrop} onPress={() => setActiveMessage(null)}>
          <Animated.View
            style={[styles.actionSheetCard, { transform: [{ translateY: messageActionsSheet.translateY }] }]}
            onStartShouldSetResponder={() => true}
          >
            <View style={styles.actionSheetHandleWrap} {...messageActionsSheet.panHandlers}>
              <View style={styles.actionSheetHandle} />
            </View>

            {canReactActive ? (
              <View style={styles.sheetReactions}>
                {QUICK_REACTIONS.map((emoji) => {
                  const active = Boolean(uid && Array.isArray(am?.reactions?.[emoji]) && am.reactions[emoji].includes(uid));
                  return (
                    <Pressable
                      key={emoji}
                      style={[styles.sheetReactionBtn, active && styles.sheetReactionBtnActive]}
                      onPress={() => {
                        const target = am;
                        setActiveMessage(null);
                        toggleReaction(target, emoji);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`React with ${emoji}`}
                    >
                      <Text style={styles.sheetReactionEmoji}>{emoji}</Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  style={styles.sheetReactionBtn}
                  onPress={() => { const target = am; setActiveMessage(null); setReactionPickerMessage(target); }}
                  accessibilityRole="button"
                  accessibilityLabel="Choose another reaction"
                >
                  <Ionicons name="add-circle-outline" size={25} color={colors.textSecondary} />
                </Pressable>
              </View>
            ) : null}

            {am ? <Text style={styles.sheetPreview} numberOfLines={2}>{messagePreview(am)}</Text> : null}

            {activeFailed ? (
              <>
                <SheetRow {...sheetOpt} icon="refresh" label="Retry sending" onPress={() => { const m = am; setActiveMessage(null); retryPending(m); }} />
                <SheetRow {...sheetOpt} icon="trash-outline" label="Discard message" danger onPress={() => { discardPending(am); setActiveMessage(null); }} />
              </>
            ) : am && !am.deleted && !activeLocal ? (
              <>
                {isMember ? (
                  <SheetRow
                    {...sheetOpt}
                    icon="arrow-undo-outline"
                    label="Reply"
                    onPress={() => {
                      setEditingMessage(null);
                      setReplyTo(am);
                      setActiveMessage(null);
                      setTimeout(() => inputRef.current?.focus(), 200);
                    }}
                  />
                ) : null}
                {am.text ? <SheetRow {...sheetOpt} icon="copy-outline" label="Copy text" onPress={() => { const m = am; setActiveMessage(null); copyMessage(m); }} /> : null}
                {am.senderName && canSendMessages && !activeMine ? (
                  <SheetRow {...sheetOpt} icon="at-outline" label={`Tag ${am.senderName}`} onPress={() => { insertMention(am.senderName); setActiveMessage(null); }} />
                ) : null}
                {am.senderId && !activeMine ? (
                  <SheetRow {...sheetOpt} icon="chatbubble-ellipses-outline" label="Message privately" onPress={() => { const m = am; setActiveMessage(null); openDm(m); }} />
                ) : null}
                {activeMine ? (
                  <SheetRow
                    {...sheetOpt}
                    icon="eye-outline"
                    label={`Read by ${Object.keys(am.readBy || {}).filter((readerId) => readerId !== uid).length}`}
                    onPress={() => openReadReceiptViewer(am)}
                  />
                ) : null}
                {activeCanModify && am.type !== 'sticker' ? (
                  <SheetRow {...sheetOpt} icon="create-outline" label="Edit message" onPress={() => startEditingMessage(am)} />
                ) : null}
                {activeCanModify ? (
                  <SheetRow {...sheetOpt} icon="trash-outline" label="Delete message" danger onPress={() => { const m = am; setActiveMessage(null); removeGroupMessage(m); }} />
                ) : null}
              </>
            ) : null}
          </Animated.View>
        </Pressable>
      </Modal>

      {/* Group options */}
      <Modal visible={groupOptionsVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setGroupOptionsVisible(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setGroupOptionsVisible(false)} />
        <View style={styles.sheetWrap}>
          <Animated.View style={[styles.sheet, { transform: [{ translateY: groupOptionsSheet.translateY }] }]}>
            <View style={styles.sheetHandleWrap} {...groupOptionsSheet.panHandlers}>
              <View style={styles.sheetHandle} />
            </View>
            <View style={styles.groupOptionsPreview}>
              <View style={styles.groupOptionsAvatar}>
                {groupPhotoUrl ? <Image source={{ uri: groupPhotoUrl }} style={styles.groupOptionsAvatarImage} /> : <Text style={styles.groupOptionsAvatarText}>{initialsForName(group?.name)}</Text>}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.groupOptionsName} numberOfLines={1}>{group?.name}</Text>
                <Text style={styles.groupOptionsMeta}>{pluralize(Number(group?.memberCount || 0), 'member')}</Text>
              </View>
            </View>

            {[
              ...(canInvite ? [{ icon: 'share-social-outline', label: 'Share group invite', onPress: () => { setGroupOptionsVisible(false); setGroupShareVisible(true); } }] : []),
              { icon: 'color-palette-outline', label: 'Customize chat bubbles', onPress: openBubbleCustomizer },
              { icon: 'mail-outline', label: 'Open messages', onPress: () => { setGroupOptionsVisible(false); router.navigate('/messages'); } },
              { icon: 'settings-outline', label: isAdmin ? 'Members and settings' : 'Group settings', onPress: () => { setGroupOptionsVisible(false); router.navigate({ pathname: '/community-settings', params: { groupId } }); } },
              ...(isAdmin ? [{ icon: 'create-outline', label: 'Edit group details', onPress: openEdit }] : []),
              ...(membership && !isAdmin ? [{ icon: 'exit-outline', label: 'Leave group', danger: true, onPress: confirmLeaveGroup, disabled: busy }] : []),
            ].map((row) => (
              <Pressable key={row.label} style={styles.linkCard} onPress={row.onPress} disabled={row.disabled} accessibilityRole="button" accessibilityLabel={row.label}>
                <View style={[styles.linkIconWrap, row.danger && styles.dangerIconWrap]}>
                  <Ionicons name={row.icon} size={16} color={row.danger ? colors.danger : colors.brand} />
                </View>
                <Text style={[styles.linkText, row.danger && styles.dangerLinkText]}>{row.label}</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
              </Pressable>
            ))}
          </Animated.View>
        </View>
      </Modal>

      {/* Group invite: native share for destinations, clipboard for quick reuse,
          and a scannable code for in-person sharing. Private groups still keep
          their approval rule; the code never bypasses group settings. */}
      <Modal visible={groupShareVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setGroupShareVisible(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setGroupShareVisible(false)} />
        <View style={styles.sheetWrap}>
          <View style={styles.sheet}>
            <ScrollView style={styles.groupShareScroll} contentContainerStyle={styles.groupShareScrollContent} showsVerticalScrollIndicator={false}>
              <View style={styles.sheetHandleWrap}><View style={styles.sheetHandle} /></View>
              <View style={styles.groupShareHeading}>
                <View style={styles.groupShareIcon}><Ionicons name="person-add-outline" size={21} color={colors.brand} /></View>
                <View style={{ flex: 1 }}><Text style={styles.groupShareTitle}>Invite people to {group?.name || 'your group'}</Text><Text style={styles.groupShareHint}>Choose how you want to share this invite.</Text></View>
              </View>
              <GroupShareCard group={groupShareCard} disabled />
              <View style={styles.inviteAccessNote}>
                <Ionicons name={group?.privacy === 'private' ? 'shield-checkmark-outline' : 'globe-outline'} size={18} color={colors.brand} />
                <Text style={styles.inviteAccessText}>{groupJoinDescription}</Text>
              </View>
              <Text style={styles.groupShareThemeTitle}>Invite card style</Text>
              <View style={styles.groupShareThemeRow}>
                {GROUP_SHARE_THEMES.map((theme) => (
                  <Pressable key={theme.key} style={[styles.groupShareThemeOption, shareTheme === theme.key && styles.groupShareThemeSelected]} onPress={() => setShareTheme(theme.key)} accessibilityRole="button" accessibilityState={{ selected: shareTheme === theme.key }} accessibilityLabel={`${theme.label} group invite style`}>
                    <View style={[styles.groupShareThemeSwatch, { backgroundColor: theme.surface }]}><View style={{ flex: 1, margin: 4, borderRadius: 8, backgroundColor: theme.colors[0] }} /></View>
                    <Text style={styles.groupShareThemeLabel}>{theme.label}</Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.groupShareActions}>
                <Pressable style={styles.shareInviteButton} onPress={shareGroupLink} accessibilityRole="button" accessibilityLabel="Share group invite with another app"><Ionicons name="share-social-outline" size={18} color="#FFFFFF" /><Text style={styles.shareInviteText}>Share invite</Text><Ionicons name="arrow-forward" size={16} color="#FFFFFF" /></Pressable>
                <View style={styles.groupShareActionRow}>
                  <Pressable style={styles.copyInviteButton} onPress={copyGroupLink} accessibilityRole="button" accessibilityLabel="Copy group invite link"><Ionicons name={inviteLinkCopied ? 'checkmark-circle' : 'copy-outline'} size={17} color={colors.brandText} /><Text style={styles.copyInviteText}>{inviteLinkCopied ? 'Copied' : 'Copy link'}</Text></Pressable>
                  <Pressable style={styles.copyInviteButton} onPress={openGroupChatShare} accessibilityRole="button" accessibilityLabel="Send group invite in a chat"><Ionicons name="chatbubble-ellipses-outline" size={17} color={colors.brandText} /><Text style={styles.copyInviteText}>Send in chat</Text></Pressable>
                </View>
                <Pressable style={styles.groupShareTargetButton} onPress={() => { setGroupShareVisible(false); setShareFeedCaption(''); setShareFeedVisible(true); }} accessibilityRole="button" accessibilityLabel="Post group invite to feed"><Ionicons name="newspaper-outline" size={17} color={colors.brandText} /><Text style={styles.copyInviteText}>Post to feed</Text></Pressable>
              </View>
              <View style={styles.inviteLinkSection}>
                <Text style={styles.groupShareThemeTitle}>Invite link</Text>
                <View style={styles.inviteLinkRow}>
                  <Ionicons name="link-outline" size={18} color={colors.textSecondary} />
                  <Text style={styles.inviteLink} numberOfLines={1}>{groupShareUrl}</Text>
                  <Ionicons name={inviteLinkCopied ? 'checkmark' : 'lock-closed-outline'} size={16} color={inviteLinkCopied ? colors.brand : colors.textTertiary} />
                </View>
              </View>
              {qrCodeUrl ? <View style={styles.qrWrap}><Image source={{ uri: qrCodeUrl }} style={styles.qrCode} accessibilityLabel="QR code for this group invite" /><Text style={styles.qrCaption}>In person? Scan this code to open the group.</Text></View> : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal visible={shareFriendPickerVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setShareFriendPickerVisible(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => !sharingFriendId && setShareFriendPickerVisible(false)} />
        <View style={styles.sheetWrap}>
          <View style={[styles.sheet, { maxHeight: '82%' }]}>
            <View style={styles.sheetHandleWrap}><View style={styles.sheetHandle} /></View>
            <Text style={styles.sheetTitle}>Send this group to a friend</Text>
            <View style={styles.forwardSearchWrap}>
              <Ionicons name="search-outline" size={18} color={colors.textTertiary} />
              <TextInput value={shareFriendSearch} onChangeText={setShareFriendSearch} placeholder="Search friends" placeholderTextColor={colors.placeholder} style={styles.forwardSearchInput} accessibilityLabel="Search friends to share this group" />
            </View>
            <FlatList
              style={styles.shareRecipientList}
              data={shareableFriends.filter((friend) => friend.name.toLowerCase().includes(shareFriendSearch.trim().toLowerCase()) || friend.username.toLowerCase().includes(shareFriendSearch.trim().toLowerCase()))}
              keyExtractor={(item) => item.uid}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={(
                <View style={styles.forwardEmpty}>
                  {shareFriendsLoading ? <ActivityIndicator size="small" color={colors.brand} /> : <Text style={styles.forwardEmptyText}>{shareFriendSearch ? 'No friends match that search.' : 'No friends to invite yet.'}</Text>}
                </View>
              )}
              renderItem={({ item }) => (
                <Pressable style={styles.shareFriendRow} onPress={() => shareGroupToFriend(item)} disabled={Boolean(sharingFriendId)} accessibilityRole="button" accessibilityLabel={`Send ${group?.name || 'group'} to ${item.name}`}>
                  <View style={styles.shareFriendAvatar}>
                    {item.avatar ? <Image source={{ uri: item.avatar }} style={styles.shareFriendAvatarImage} /> : <Text style={styles.shareFriendInitial}>{item.name.slice(0, 1).toUpperCase()}</Text>}
                  </View>
                  <Text style={styles.shareFriendName} numberOfLines={1}>{item.name}</Text>
                  {sharingFriendId === item.uid ? <ActivityIndicator size="small" color={colors.brand} /> : <Ionicons name="paper-plane-outline" size={18} color={colors.brand} />}
                </Pressable>
              )}
            />
            <Pressable style={styles.sheetCancel} onPress={() => setShareFriendPickerVisible(false)} disabled={Boolean(sharingFriendId)} accessibilityRole="button"><Text style={styles.sheetCancelText}>Cancel</Text></Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={shareFeedVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => !shareFeedSubmitting && setShareFeedVisible(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => !shareFeedSubmitting && setShareFeedVisible(false)} />
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.sheetWrap}>
          <View style={[styles.sheet, { maxHeight: '92%' }]}>
            <View style={styles.sheetHandleWrap}><View style={styles.sheetHandle} /></View>
            <Text style={styles.sheetTitle}>Share group to feed</Text>
            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <GroupShareCard group={groupShareCard} disabled />
              <TextInput value={shareFeedCaption} onChangeText={setShareFeedCaption} style={styles.shareCaptionInput} placeholder="Add a note for your friends (optional)" placeholderTextColor={colors.textTertiary} multiline maxLength={280} accessibilityLabel="Add a note to the group feed share" />
              <Text style={styles.shareAudienceTitle}>Who can see this post?</Text>
              <View style={styles.shareAudienceRow}>
                {[
                  { value: 'friends', label: 'Friends', icon: 'people-outline' },
                  { value: 'everyone', label: 'Everyone', icon: 'globe-outline' },
                ].map((option) => {
                  const active = shareFeedAudience === option.value;
                  return <Pressable key={option.value} style={[styles.shareAudienceOption, active && styles.shareAudienceOptionActive]} onPress={() => setShareFeedAudience(option.value)} accessibilityRole="button" accessibilityState={{ selected: active }}><Ionicons name={option.icon} size={15} color={active ? colors.brandText : colors.textSecondary} /><Text style={[styles.shareAudienceText, active && styles.shareAudienceTextActive]}>{option.label}</Text></Pressable>;
                })}
              </View>
              <Pressable style={[styles.shareFeedSubmit, shareFeedSubmitting && { opacity: 0.65 }]} onPress={shareGroupToFeed} disabled={shareFeedSubmitting} accessibilityRole="button">
                {shareFeedSubmitting ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Ionicons name="paper-plane" size={16} color="#FFFFFF" />}
                <Text style={styles.shareFeedSubmitText}>{shareFeedSubmitting ? 'Sharing...' : 'Share to feed'}</Text>
              </Pressable>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={bubbleCustomizerVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setBubbleCustomizerVisible(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setBubbleCustomizerVisible(false)} />
        <View style={styles.sheetWrap}>
          <View style={styles.sheet}>
            <View style={styles.sheetHandleWrap}>
              <View style={styles.sheetHandle} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View>
                <Text style={styles.sheetTitle}>Chat appearance</Text>
                <Text style={[styles.requestMeta, { marginTop: -12, marginBottom: 8 }]}>Saved to your profile for all chats</Text>
              </View>
              <Pressable
                onPress={saveBubbleCustomizer}
                disabled={appearanceSaving}
                style={[styles.sendButton, appearanceSaving && { opacity: 0.6 }]}
                accessibilityRole="button"
                accessibilityLabel="Save chat appearance"
              >
                {appearanceSaving ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Ionicons name="checkmark" size={20} color="#FFFFFF" />}
              </Pressable>
            </View>
            <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetScrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <View style={styles.appearanceSection}>
                <Text style={styles.appearanceSectionTitle}>Bubble color</Text>
                <View style={styles.appearanceChoices}>
                  {BUBBLE_PRESETS.map((preset) => (
                    <Pressable
                      key={preset.key}
                      onPress={() => setBubbleAppearanceDraft((current) => ({ ...current, preset: preset.key }))}
                      style={[styles.appearanceChoice, bubbleAppearanceDraft.preset === preset.key && styles.appearanceChoiceSelected]}
                      accessibilityRole="button"
                      accessibilityLabel={`Use ${preset.label} bubble color`}
                    >
                      <View style={[styles.appearanceSwatch, { backgroundColor: preset.color || preset.gradient?.[0] }]}>
                        {preset.gradient ? <LinearGradient colors={preset.gradient} style={StyleSheet.absoluteFill} /> : null}
                      </View>
                      <Text style={styles.appearanceChoiceText}>{preset.label}</Text>
                    </Pressable>
                  ))}
                  <View style={[styles.appearanceChoice, bubbleAppearanceDraft.preset === 'custom' && styles.appearanceChoiceSelected]}>
                    <Pressable
                      onPress={() => setBubbleAppearanceDraft((current) => ({ ...current, preset: 'custom' }))}
                      style={[styles.appearanceSwatch, { backgroundColor: bubbleAppearanceDraft.customColor || '#5B5CE2' }]}
                      accessibilityRole="button"
                      accessibilityLabel="Use custom bubble color"
                    />
                    <TextInput
                      value={String(bubbleAppearanceDraft.customColor || '').replace(/^#/, '')}
                      onChangeText={(value) => setBubbleAppearanceDraft((current) => ({
                        ...current,
                        preset: 'custom',
                        customColor: `#${value.replace(/[^0-9a-f]/gi, '').slice(0, 6).toUpperCase()}`,
                      }))}
                      placeholder="HEX"
                      placeholderTextColor={colors.textTertiary}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      maxLength={6}
                      style={styles.appearanceColorInput}
                      accessibilityLabel="Custom bubble HEX color"
                    />
                  </View>
                </View>
              </View>

              <View style={styles.appearanceSection}>
                <Text style={styles.appearanceSectionTitle}>Bubble shape</Text>
                <View style={styles.appearanceChoices}>
                  {BUBBLE_SHAPES.map((shape) => {
                    const selected = bubbleAppearanceDraft.shape === shape.key;
                    const fill = resolveBubbleFill(bubbleAppearanceDraft);
                    const color = fill.gradient?.[0] || fill.color;
                    return (
                      <Pressable
                        key={shape.key}
                        onPress={() => setBubbleAppearanceDraft((current) => ({ ...current, shape: shape.key }))}
                        style={[styles.appearanceChoice, selected && styles.appearanceChoiceSelected]}
                        accessibilityRole="button"
                        accessibilityLabel={`Use ${shape.label} bubble shape`}
                      >
                        <View style={[styles.appearanceShape, shape.radii, { backgroundColor: color }]}>
                          <BubbleShapeAccents shape={shape.key} color={color} compact />
                        </View>
                        <Text style={styles.appearanceChoiceText}>{shape.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.appearanceSection}>
                <Text style={styles.appearanceSectionTitle}>Reading comfort</Text>
                <View style={styles.appearanceChoices}>
                  {[14, 15.5, 17].map((size) => (
                    <Pressable
                      key={size}
                      onPress={() => setBubbleAppearanceDraft((current) => ({ ...current, fontSize: size }))}
                      style={[styles.appearanceOptionTile, bubbleAppearanceDraft.fontSize === size && styles.appearanceChoiceSelected]}
                      accessibilityRole="button"
                      accessibilityLabel={`Use ${size === 14 ? 'small' : size === 17 ? 'large' : 'standard'} message text`}
                    >
                      <Text style={styles.appearanceOptionText}>{size === 14 ? 'Small type' : size === 17 ? 'Large type' : 'Standard type'}</Text>
                    </Pressable>
                  ))}
                  <Pressable
                    onPress={() => setBubbleAppearanceDraft((current) => ({ ...current, density: current.density === 'compact' ? 'comfortable' : 'compact' }))}
                    style={styles.appearanceOptionTile}
                    accessibilityRole="button"
                  >
                    <Text style={styles.appearanceOptionText}>{bubbleAppearanceDraft.density === 'compact' ? 'Compact spacing' : 'Comfortable spacing'}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setBubbleAppearanceDraft((current) => ({
                      ...current,
                      width: current.width === 'standard' ? 'wide' : current.width === 'wide' ? 'compact' : 'standard',
                    }))}
                    style={styles.appearanceOptionTile}
                    accessibilityRole="button"
                  >
                    <Text style={styles.appearanceOptionText}>
                      {bubbleAppearanceDraft.width === 'wide' ? 'Wide bubbles' : bubbleAppearanceDraft.width === 'compact' ? 'Narrow bubbles' : 'Standard width'}
                    </Text>
                  </Pressable>
                </View>
              </View>

              <View style={styles.appearanceSection}>
                <Text style={styles.appearanceSectionTitle}>Chat background</Text>
                <View style={styles.appearanceChoices}>
                  {CHAT_BACKGROUNDS.map((wallpaper) => (
                    <Pressable
                      key={wallpaper.key}
                      onPress={() => setBubbleAppearanceDraft((current) => ({ ...current, wallpaper: wallpaper.key }))}
                      style={[styles.appearanceChoice, bubbleAppearanceDraft.wallpaper === wallpaper.key && styles.appearanceChoiceSelected]}
                      accessibilityRole="button"
                      accessibilityLabel={`Use ${wallpaper.label} chat background`}
                    >
                      <View style={[styles.appearanceWallpaper, { backgroundColor: wallpaper.color || colors.background }]}>
                        {wallpaper.gradient ? (
                          <LinearGradient
                            colors={isDark && wallpaper.darkGradient ? wallpaper.darkGradient : wallpaper.gradient}
                            style={StyleSheet.absoluteFill}
                          />
                        ) : null}
                      </View>
                      <Text style={styles.appearanceChoiceText}>{wallpaper.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              <Pressable
                onPress={() => setBubbleAppearanceDraft(DEFAULT_BUBBLE_APPEARANCE)}
                style={[styles.linkCard, { marginTop: 14, justifyContent: 'center' }]}
                accessibilityRole="button"
              >
                <Text style={[styles.linkText, { flex: 0 }]}>Restore default appearance</Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Admin: manage group */}
      <Modal visible={editVisible} transparent animationType="slide" statusBarTranslucent onRequestClose={() => setEditVisible(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setEditVisible(false)} />
        <KeyboardAvoidingView behavior="padding" style={styles.sheetWrap}>
          <Animated.View style={[styles.sheet, { transform: [{ translateY: editSheet.translateY }] }]}>
            <View style={styles.sheetHandleWrap} {...editSheet.panHandlers}>
              <View style={styles.sheetHandle} />
            </View>
            <Text style={styles.sheetTitle}>Manage group</Text>

            <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetScrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Pressable style={styles.photoPicker} onPress={pickPhoto}>
                <View style={styles.photoCircle}>
                  {editPhotoUri ? (
                    <Image source={{ uri: editPhotoUri }} style={styles.photoImage} />
                  ) : groupPhotoUrl ? (
                    <Image source={{ uri: groupPhotoUrl }} style={styles.photoImage} />
                  ) : (
                    <Text style={styles.photoInitials}>{initialsForName(editName || group?.name)}</Text>
                  )}
                  <View style={styles.photoCameraBadge}>
                    <Ionicons name="camera" size={13} color="#FFFFFF" />
                  </View>
                </View>
                <Text style={styles.photoHint}>{editPhotoUri ? 'New photo selected' : 'Change group photo'}</Text>
              </Pressable>

              <Text style={styles.fieldLabel}>Group name</Text>
              <TextInput value={editName} onChangeText={setEditName} style={styles.fieldInput} placeholder="Group name" placeholderTextColor={colors.textTertiary} />

              <Text style={styles.fieldLabel}>Description</Text>
              <TextInput value={editDescription} onChangeText={setEditDescription} style={[styles.fieldInput, styles.fieldTextArea]} placeholder="What's this group for?" placeholderTextColor={colors.textTertiary} multiline />

              <Text style={styles.fieldLabel}>Category</Text>
              <View style={styles.chipRow}>
                {CATEGORIES.map((option) => {
                  const active = option === editCategory;
                  return (
                    <Pressable key={option} style={[styles.chip, active && styles.chipActive]} onPress={() => setEditCategory(option)}>
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{option}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.fieldLabel}>Messaging permission</Text>
              <Segmented
                styles={styles}
                colors={colors}
                value={editAllowMemberMessages}
                onChange={setEditAllowMemberMessages}
                options={[
                  { value: true, label: 'Members can post', icon: 'chatbubble-outline' },
                  { value: false, label: 'Admins only', icon: 'lock-closed-outline' },
                ]}
              />

              <Text style={styles.fieldLabel}>Invite permission</Text>
              <Segmented
                styles={styles}
                colors={colors}
                value={editAllowMemberInvites}
                onChange={setEditAllowMemberInvites}
                options={[
                  { value: true, label: 'Members can invite', icon: 'people-outline' },
                  { value: false, label: 'Admins only', icon: 'lock-closed-outline' },
                ]}
              />

              <Text style={styles.fieldLabel}>Join approval</Text>
              <Segmented
                styles={styles}
                colors={colors}
                value={editRequireApproval}
                onChange={setEditRequireApproval}
                options={[
                  { value: true, label: 'Admin approval', icon: 'shield-checkmark-outline' },
                  { value: false, label: 'Auto-join', icon: 'flash-outline' },
                ]}
              />

              <Text style={styles.fieldLabel}>Welcome message</Text>
              <TextInput value={editWelcomeMessage} onChangeText={setEditWelcomeMessage} style={[styles.fieldInput, styles.fieldTextArea]} placeholder="Optional welcome note for new members" placeholderTextColor={colors.textTertiary} multiline />

              <Text style={styles.fieldLabel}>Privacy</Text>
              <Segmented
                styles={styles}
                colors={colors}
                value={editPrivacy}
                onChange={setEditPrivacy}
                options={[
                  { value: 'public', label: 'Public', icon: 'globe-outline' },
                  { value: 'private', label: 'Private', icon: 'lock-closed-outline' },
                ]}
              />

              {editMessage ? (
                <View style={[styles.editMessageBox, editMessageType === 'error' ? styles.editMessageError : styles.editMessageSuccess]}>
                  <Ionicons name={editMessageType === 'error' ? 'alert-circle' : 'checkmark-circle'} size={15} color={editMessageType === 'error' ? colors.danger : colors.teal} />
                  <Text style={{ color: editMessageType === 'error' ? colors.danger : colors.teal, fontSize: 12.5, flex: 1 }}>{editMessage}</Text>
                </View>
              ) : null}

              <Pressable style={[styles.saveButton, savingEdit && styles.saveButtonDisabled]} onPress={saveEdit} disabled={savingEdit}>
                {savingEdit ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <ActivityIndicator color="#fff" />
                    {uploadingPhoto ? <Text style={styles.saveButtonText}>Uploading photo…</Text> : null}
                  </View>
                ) : (
                  <Text style={styles.saveButtonText}>Save changes</Text>
                )}
              </Pressable>

              <Pressable style={styles.cancelRow} onPress={() => setEditVisible(false)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </Pressable>
            </ScrollView>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal visible={Boolean(hubEditor)} transparent animationType="slide" onRequestClose={() => setHubEditor(null)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setHubEditor(null)} />
        <View style={[styles.sheet, { maxHeight: '88%' }]}>
          <View style={styles.sheetHandleWrap}><View style={styles.sheetHandle} /></View>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={styles.sheetTitle}>{hubEditor === 'schedule' ? hubEditing ? 'Edit class schedule' : 'Add class schedule' : hubEditor === 'assignment' ? hubEditing ? 'Edit assignment' : 'Add assignment' : hubEditor === 'attendance' ? hubEditing ? 'Edit attendance session' : 'Create attendance session' : hubEditor === 'table' ? hubEditing ? 'Edit shared table' : 'Create shared table' : hubEditor === 'tableRow' ? hubEditing ? 'Edit table row' : 'Add table row' : hubEditor === 'tableColumn' ? 'Add table column' : hubEditing ? 'Edit announcement' : 'Publish announcement'}</Text>
            <Text style={[styles.aboutText, { textAlign: 'center', marginTop: -10, marginBottom: 5 }]}>{hubEditor === 'schedule' ? 'Share the class details with everyone in this group.' : hubEditor === 'assignment' ? 'Give everyone a clear deadline and priority.' : hubEditor === 'attendance' ? 'Members can check in once the session is live.' : hubEditor === 'table' ? 'Build a flexible workspace with as many columns as your group needs.' : hubEditor === 'tableRow' ? 'Add a clear, useful entry to the shared table.' : 'Make important information easy for every member to find.'}</Text>
            {hubEditor === 'schedule' ? <>
              {schedulePicker ? <DateTimePicker value={schedulePicker === 'date' ? scheduleStartDate : schedulePicker === 'start' ? scheduleStartTime : scheduleEndTime} mode={schedulePicker === 'date' ? 'date' : 'time'} minimumDate={schedulePicker === 'date' ? new Date() : undefined} onChange={(_, value) => { setSchedulePicker(null); if (!value) return; if (schedulePicker === 'date') setScheduleStartDate(value); else if (schedulePicker === 'start') setScheduleStartTime(value); else setScheduleEndTime(value); }} /> : null}
              {hubSchedules.filter((item) => item.courseCode && item.title).length ? <><Text style={styles.fieldLabel}>Use a course already in this group</Text><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 7 }}>{[...new Map(hubSchedules.filter((item) => item.courseCode && item.title).map((item) => [item.courseCode, item])).values()].slice(0, 8).map((item) => <Pressable key={item.id} onPress={() => { setScheduleCourseCode(item.courseCode); setScheduleTitle(item.title); }} style={styles.mediaFilter}><Text style={styles.mediaFilterText}>{item.courseCode}</Text></Pressable>)}</ScrollView></> : null}
              <Text style={styles.fieldLabel}>Course code</Text><TextInput value={scheduleCourseCode} onChangeText={setScheduleCourseCode} style={styles.fieldInput} placeholder="MEE 301" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Class title</Text><TextInput value={scheduleTitle} onChangeText={setScheduleTitle} style={styles.fieldInput} placeholder="Engineering Materials" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Venue</Text><TextInput value={scheduleVenue} onChangeText={setScheduleVenue} style={styles.fieldInput} placeholder="Main Lecture Theatre" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Date and time</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}><Pressable onPress={() => setSchedulePicker('date')} style={[styles.fieldInput, { flex: 1, justifyContent: 'center' }]}><Text style={styles.memberName}>{readableHubDate(scheduleStartDate)}</Text></Pressable><Pressable onPress={() => setSchedulePicker('start')} style={[styles.fieldInput, { flex: 1, justifyContent: 'center' }]}><Text style={styles.memberName}>{readableHubTime(scheduleStartTime)}</Text></Pressable></View>
              <View style={styles.chipRow}>{[{ label: '8 AM', hour: 8 }, { label: '10 AM', hour: 10 }, { label: '12 PM', hour: 12 }, { label: '2 PM', hour: 14 }].map(({ label, hour }) => <Pressable key={hour} onPress={() => chooseQuickScheduleTime(hour)} style={styles.chip}><Text style={styles.chipText}>{label}</Text></Pressable>)}</View>
              <Text style={styles.fieldLabel}>Ends at</Text><Pressable onPress={() => setSchedulePicker('end')} style={[styles.fieldInput, { justifyContent: 'center' }]}><Text style={styles.memberName}>{readableHubTime(scheduleEndTime)}</Text></Pressable>
              <Text style={styles.fieldLabel}>Class type</Text><View style={styles.chipRow}>{['Lecture', 'Tutorial', 'Lab'].map((item) => <Pressable key={item} onPress={() => setScheduleType(item)} style={[styles.chip, scheduleType === item && styles.chipActive]}><Text style={[styles.chipText, scheduleType === item && styles.chipTextActive]}>{item}</Text></Pressable>)}</View>
              <Pressable onPress={() => setScheduleReminders((value) => !value)} style={styles.memberRow}><Ionicons name={scheduleReminders ? 'toggle' : 'toggle-outline'} size={29} color={scheduleReminders ? colors.brand : colors.textTertiary} /><View style={{ flex: 1 }}><Text style={styles.memberName}>Class reminders</Text><Text style={styles.postTime}>30 minutes before and at class start</Text></View></Pressable>
              <Text style={styles.fieldLabel}>Notes (optional)</Text><TextInput value={scheduleNotes} onChangeText={setScheduleNotes} style={[styles.fieldInput, styles.fieldTextArea]} multiline placeholder="What should members know?" placeholderTextColor={colors.textTertiary} />
            </> : hubEditor === 'assignment' ? <>
              {assignmentPickerOpen ? <DateTimePicker value={assignmentDueAt} mode="date" minimumDate={new Date()} onChange={(_, value) => { setAssignmentPickerOpen(false); if (value) { value.setHours(23, 59, 0, 0); setAssignmentDueAt(value); } }} /> : null}
              <Text style={styles.fieldLabel}>Assignment title</Text><TextInput value={assignmentTitle} onChangeText={setAssignmentTitle} style={styles.fieldInput} placeholder="Problem set 2" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Due date</Text><Pressable onPress={() => setAssignmentPickerOpen(true)} style={[styles.fieldInput, { justifyContent: 'center' }]}><Text style={styles.memberName}>{hubDateTime(assignmentDueAt)}</Text></Pressable>
              <Text style={styles.fieldLabel}>Priority</Text><View style={styles.chipRow}>{['low', 'normal', 'high'].map((item) => <Pressable key={item} onPress={() => setAssignmentPriority(item)} style={[styles.chip, assignmentPriority === item && styles.chipActive]}><Text style={[styles.chipText, assignmentPriority === item && styles.chipTextActive]}>{item}</Text></Pressable>)}</View>
              <Text style={styles.fieldLabel}>Instructions (optional)</Text><TextInput value={assignmentDescription} onChangeText={setAssignmentDescription} style={[styles.fieldInput, styles.fieldTextArea]} multiline placeholder="What needs to be submitted?" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Attachment (optional)</Text>
              {assignmentAttachment ? <View style={styles.linkCard}><Ionicons name={String(assignmentAttachment.mimeType || '').startsWith('image/') ? 'image-outline' : 'document-text-outline'} size={18} color={colors.brand} /><Text style={[styles.linkText, { flex: 1 }]} numberOfLines={1}>{assignmentAttachment.name || 'Assignment attachment'}</Text><Pressable onPress={() => setAssignmentAttachment(null)} hitSlop={8} accessibilityLabel="Remove assignment attachment"><Ionicons name="close-circle" size={21} color={colors.textTertiary} /></Pressable></View> : (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable disabled={assignmentAttachmentPreparing} onPress={pickAssignmentAttachment} style={[styles.linkCard, { flex: 1 }]} accessibilityRole="button">
                    <Ionicons name="document-text-outline" size={18} color={colors.brand} />
                    <Text style={styles.linkText}>{assignmentAttachmentPreparing ? 'Preparing…' : 'Add PDF'}</Text>
                  </Pressable>
                  <Pressable disabled={assignmentAttachmentPreparing} onPress={pickAssignmentPhoto} style={[styles.linkCard, { flex: 1 }]} accessibilityRole="button">
                    <Ionicons name="image-outline" size={18} color={colors.brand} />
                    <Text style={styles.linkText}>{assignmentAttachmentPreparing ? 'Preparing…' : 'Add picture'}</Text>
                  </Pressable>
                </View>
              )}
            </> : hubEditor === 'attendance' ? <>
              {attendancePickerOpen ? <DateTimePicker value={attendanceDate} mode="date" onChange={(_, value) => { setAttendancePickerOpen(false); if (value) setAttendanceDate(value); }} /> : null}
              <Text style={styles.fieldLabel}>Session name</Text><TextInput value={attendanceTitle} onChangeText={setAttendanceTitle} style={styles.fieldInput} placeholder="MEE 301 lecture" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Member identifier</Text><TextInput value={attendanceIdentifierLabel} onChangeText={setAttendanceIdentifierLabel} style={styles.fieldInput} maxLength={40} placeholder="Matric number" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.postTime}>Members must provide this identifier to check in. Do not request passwords or security codes.</Text>
              <Text style={styles.fieldLabel}>Session date</Text><Pressable onPress={() => setAttendancePickerOpen(true)} style={[styles.fieldInput, { justifyContent: 'center' }]}><Text style={styles.memberName}>{readableHubDate(attendanceDate)}</Text></Pressable>
            </> : hubEditor === 'table' ? <>
              <Text style={styles.fieldLabel}>Table name</Text><TextInput value={tableTitle} onChangeText={setTableTitle} style={styles.fieldInput} placeholder="Study group roles" placeholderTextColor={colors.textTertiary} />
              <View style={styles.hubSectionHeader}><Text style={styles.fieldLabel}>Columns</Text><Text style={styles.postTime}>{tableColumns.length}/12 columns</Text></View>
              {tableColumns.map((column, index) => <View key={`column-${index}`} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><TextInput value={column} onChangeText={(value) => setTableColumns((current) => current.map((item, itemIndex) => itemIndex === index ? value : item))} style={[styles.fieldInput, { flex: 1 }]} placeholder={`Column ${index + 1}`} placeholderTextColor={colors.textTertiary} autoCapitalize="sentences" />{tableColumns.length > 2 ? <Pressable onPress={() => setTableColumns((current) => current.filter((_, itemIndex) => itemIndex !== index))} hitSlop={8} accessibilityLabel={`Remove column ${index + 1}`}><Ionicons name="remove-circle-outline" size={24} color={colors.danger} /></Pressable> : <View style={{ width: 24 }} />}</View>)}
              <Pressable disabled={tableColumns.length >= 12} onPress={() => setTableColumns((current) => [...current, ''])} style={[styles.linkCard, { justifyContent: 'center', opacity: tableColumns.length >= 12 ? 0.5 : 1 }]}><Ionicons name="add-circle-outline" size={18} color={colors.brand} /><Text style={[styles.linkText, { flex: 0 }]}>{tableColumns.length >= 12 ? 'Column limit reached' : 'Add another column'}</Text></Pressable>
            </> : hubEditor === 'tableRow' ? <>
              {(selectedHubTable?.columns?.length ? selectedHubTable.columns : [selectedHubTable?.firstColumn, selectedHubTable?.secondColumn].filter(Boolean)).map((column, index) => <React.Fragment key={column}><Text style={styles.fieldLabel}>{column}</Text><TextInput value={index === 0 ? tableFirstValue : index === 1 ? tableSecondValue : tableRowValues[column] || ''} onChangeText={(value) => { if (index === 0) setTableFirstValue(value); else if (index === 1) setTableSecondValue(value); setTableRowValues((current) => ({ ...current, [column]: value })); }} style={styles.fieldInput} placeholder={`Add ${column.toLowerCase()}`} placeholderTextColor={colors.textTertiary} /></React.Fragment>)}
            </> : hubEditor === 'tableColumn' ? <>
              <Text style={styles.fieldLabel}>Column name</Text><TextInput value={tableColumnName} onChangeText={setTableColumnName} style={styles.fieldInput} placeholder="e.g. Due date" placeholderTextColor={colors.textTertiary} autoFocus />
            </> : <>
              <Text style={styles.fieldLabel}>Category</Text><View style={styles.chipRow}>{['General', 'Academic', 'Reminder'].map((item) => <Pressable key={item} onPress={() => setAnnouncementCategory(item)} style={[styles.chip, announcementCategory === item && styles.chipActive]}><Text style={[styles.chipText, announcementCategory === item && styles.chipTextActive]}>{item}</Text></Pressable>)}</View>
              <Text style={styles.fieldLabel}>Title</Text><TextInput value={announcementTitle} onChangeText={setAnnouncementTitle} style={styles.fieldInput} placeholder="Lecture venue changed" placeholderTextColor={colors.textTertiary} />
              <Text style={styles.fieldLabel}>Details</Text><TextInput value={announcementDescription} onChangeText={setAnnouncementDescription} style={[styles.fieldInput, styles.fieldTextArea]} multiline placeholder="Share the important details" placeholderTextColor={colors.textTertiary} />
              <Pressable onPress={() => setAnnouncementImportant((value) => !value)} style={styles.memberRow}><Ionicons name={announcementImportant ? 'checkbox' : 'square-outline'} size={21} color={colors.brand} /><Text style={styles.memberName}>Mark as important</Text></Pressable>
            </>}
            <Pressable style={[styles.saveButton, hubSubmitting && styles.saveButtonDisabled]} onPress={submitHubEditor} disabled={hubSubmitting}>{hubSubmitting ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveButtonText}>Save</Text>}</Pressable>
          </ScrollView>
        </View>
      </Modal>
      <Modal visible={Boolean(attendanceCheckIn)} transparent animationType="slide" onRequestClose={() => setAttendanceCheckIn(null)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setAttendanceCheckIn(null)} />
        <View style={[styles.sheet, { maxHeight: '70%' }]}>
          <View style={styles.sheetHandleWrap}><View style={styles.sheetHandle} /></View>
          <View style={{ padding: 18, gap: 12 }}>
            <Text style={styles.sheetTitle}>Confirm attendance</Text>
            <Text style={[styles.aboutText, { textAlign: 'center' }]}>{attendanceCheckIn?.title} · visible only to you and attendance managers.</Text>
            <Text style={styles.fieldLabel}>{attendanceCheckIn?.identifierLabel || 'Matric number'}</Text>
            <TextInput value={attendanceIdentifierValue} onChangeText={setAttendanceIdentifierValue} style={styles.fieldInput} maxLength={100} autoCapitalize="none" autoCorrect={false} returnKeyType="done" placeholder={`Enter ${String(attendanceCheckIn?.identifierLabel || 'Matric number').toLowerCase()}`} placeholderTextColor={colors.textTertiary} />
            <Pressable style={[styles.saveButton, attendanceCheckingIn && styles.saveButtonDisabled]} disabled={attendanceCheckingIn} onPress={async () => {
              if (!attendanceIdentifierValue.trim()) { Alert.alert('Identifier required', `Enter your ${String(attendanceCheckIn?.identifierLabel || 'Matric number').toLowerCase()} to check in.`); return; }
              setAttendanceCheckingIn(true);
              try {
                await saveAttendanceCheckIn(groupId, attendanceCheckIn.id, attendanceCheckIn.identifierLabel || 'Matric number', attendanceIdentifierValue);
                setAttendanceCheckIn(null);
                setAttendanceIdentifierValue('');
              } catch (error) {
                Alert.alert('Could not check in', error.message);
              } finally {
                setAttendanceCheckingIn(false);
              }
            }}>{attendanceCheckingIn ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveButtonText}>Submit check-in</Text>}</Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}
