import {
  addDoc,
  arrayRemove,
  arrayUnion,
  collection,
  doc,
  FieldPath,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../../../firebase/config';
import { getApiUrl, sendAppNotification, postJson, getJson, patchJson, deleteJson } from './backend';
import { canSendDirectMessage, createOrOpenFriendConversation } from './friendships';

export const PAGE_SIZE = 20;
export const CHAT_PAGE_SIZE = 20;
export const MESSAGE_PAGE_SIZE = CHAT_PAGE_SIZE;
export const MESSAGE_EDIT_WINDOW_MS = 60 * 60 * 1000;
export const VOICE_MESSAGE_DELETE_WINDOW_MS = 2 * 60 * 60 * 1000;
export const GROUP_POST_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const normalizeSearch = (value = '') => value.trim().toLowerCase();
const parseUserSearch = (value = '') => normalizeSearch(value).replace(/^(school|department|level)\s*:\s*/, '').trim();

const mapDocs = (snapshot) => snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));

export const formatShortTime = (value) => {
  if (!value?.toDate) return '';
  const date = value.toDate();
  const sameDay = new Date().toDateString() === date.toDateString();
  return date.toLocaleString([], sameDay ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' });
};

const userSummary = (user, profile = {}) => ({
  uid: user.uid,
  name: profile.username || user.displayName || user.email || 'Student',
  email: user.email || '',
  avatar: profile.photo || user.photoURL || '',
  premium: profile.premium || false,
  role: profile.role || 'user',
});

export const searchUsers = async (term, currentUid, pageSize = 12) => {
  const value = parseUserSearch(term);
  if (value.length < 2) return [];

  const safeLimit = Math.max(1, Number(pageSize) || 12);

  // 1. Try PostgreSQL backend search first
  try {
    const res = await getJson(`/api/friendships/search?q=${encodeURIComponent(value)}`);
    if (Array.isArray(res) && res.length > 0) {
      return res.filter((entry) => (entry.id || entry.uid) !== currentUid).slice(0, safeLimit);
    }
  } catch {
    // Non-fatal: fall back to Firestore
  }

  // 2. Fallback to Firestore. Search the fields that have lower-case indexes
  // independently, then merge them so a missing optional index never hides a
  // valid match from another field.
  try {
    const fields = ['usernameLower', 'displayNameLower', 'schoolLower', 'departmentLower', 'levelLower'];
    const snapshots = await Promise.allSettled(fields.map((field) => getDocs(query(
      collection(db, 'users'),
      where(field, '>=', value),
      where(field, '<=', `${value}\uf8ff`),
      orderBy(field),
      limit(safeLimit),
    ))));
    const students = new Map();
    snapshots.forEach((result) => {
      if (result.status !== 'fulfilled') return;
      mapDocs(result.value).forEach((student) => {
        if (student.id !== currentUid) students.set(student.id, student);
      });
    });

    return [...students.values()].map((student) => {
        const studentName = (
          student.displayName
          || student.display_name
          || student.username
          || student.name
          || (student.firstName ? `${student.firstName} ${student.lastName || ''}`.trim() : '')
          || (student.email ? student.email.split('@')[0] : 'Student')
        );
        return {
          ...student,
          name: studentName,
          displayName: student.displayName || student.display_name || studentName,
          username: student.username || student.displayName || studentName,
          school: student.school || student.university || student.universityName || '',
          university: student.university || student.school || student.universityName || '',
          department: student.department || student.departmentName || '',
          avatar: student.avatar || student.photo || student.photoURL || '',
          photo: student.photo || student.avatar || student.photoURL || '',
        };
      })
      .sort((left, right) => {
        const leftText = [left.name, left.username, left.school, left.department, left.level].map(normalizeSearch).join(' ');
        const rightText = [right.name, right.username, right.school, right.department, right.level].map(normalizeSearch).join(' ');
        return Number(rightText.startsWith(value)) - Number(leftText.startsWith(value));
      })
      .slice(0, safeLimit);
  } catch (error) {
    console.error('Failed to search users in Firestore:', error);
    return [];
  }
};

export const listGroups = async ({ search = '', category = 'All', cursor = null } = {}) => {
  const groupsRef = collection(db, 'groups');
  const clauses = [];

  if (category && category !== 'All') clauses.push(where('category', '==', category));
  if (search.trim()) {
    const value = normalizeSearch(search);
    clauses.push(orderBy('nameLower'), where('nameLower', '>=', value), where('nameLower', '<=', `${value}\uf8ff`));
  } else {
    clauses.push(orderBy('lastActivityAt', 'desc'));
  }
  if (cursor) clauses.push(startAfter(cursor));
  clauses.push(limit(PAGE_SIZE));

  const snap = await getDocs(query(groupsRef, ...clauses));
  return {
    groups: mapDocs(snap),
    cursor: snap.docs[snap.docs.length - 1] || null,
    hasMore: snap.docs.length === PAGE_SIZE,
  };
};

export const createGroup = async ({ form, user, profile, uploads }) => {
  const summary = userSummary(user, profile);
  const groupRef = doc(collection(db, 'groups'));
  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.set(groupRef, {
    name: form.name.trim(),
    nameLower: normalizeSearch(form.name),
    description: form.description.trim(),
    category: form.category,
    privacy: form.privacy,
    allowMemberMessages: form.allowMemberMessages !== false,
    allowMemberInvites: form.allowMemberInvites !== false,
    rules: form.rules.trim(),
    coverUrl: uploads.coverUrl || '',
    avatarUrl: uploads.avatarUrl || '',
    coverAsset: uploads.coverAsset || null,
    avatarAsset: uploads.avatarAsset || null,
    ownerId: user.uid,
    adminIds: [user.uid],
    moderatorIds: [],
    memberCount: 1,
    postCount: 0,
    mediaCount: 0,
    fileCount: 0,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });

  batch.set(doc(db, 'groups', groupRef.id, 'members', user.uid), {
    ...summary,
    role: 'owner',
    joinedAt: now,
  });

  batch.set(doc(db, 'users', user.uid, 'groups', groupRef.id), {
    groupId: groupRef.id,
    name: form.name.trim(),
    role: 'owner',
    joinedAt: now,
  });

  batch.set(doc(db, 'notifications', user.uid, 'items', groupRef.id), {
    type: 'group_created',
    senderId: user.uid,
    title: 'Group created',
    body: `${form.name.trim()} is ready.`,
    groupId: groupRef.id,
    route: `/community/${groupRef.id}`,
    read: false,
    createdAt: now,
  });

  await batch.commit();
  return groupRef.id;
};

export const getGroup = async (groupId) => {
  const snap = await getDoc(doc(db, 'groups', groupId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export const getMembership = async (groupId, uid) => {
  if (!groupId || !uid) return null;
  const snap = await getDoc(doc(db, 'groups', groupId, 'members', uid));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

export const joinPublicGroup = async (group, user, profile) => {
  const summary = userSummary(user, profile);
  await runTransaction(db, async (transaction) => {
    const memberRef = doc(db, 'groups', group.id, 'members', user.uid);
    const userGroupRef = doc(db, 'users', user.uid, 'groups', group.id);
    const memberSnap = await transaction.get(memberRef);
    if (memberSnap.exists()) return;

    transaction.set(memberRef, { ...summary, role: 'member', joinedAt: serverTimestamp() });
    transaction.set(userGroupRef, {
      groupId: group.id,
      name: group.name,
      role: 'member',
      joinedAt: serverTimestamp(),
    });
    transaction.update(doc(db, 'groups', group.id), {
      memberCount: increment(1),
      lastActivityAt: serverTimestamp(),
    });
  });
};

export const requestJoinGroup = async (group, user, profile) => {
  const summary = userSummary(user, profile);
  const requestRef = doc(db, 'groups', group.id, 'joinRequests', user.uid);
  await setDoc(requestRef, {
    ...summary,
    uid: user.uid,
    status: 'pending',
    requestedAt: serverTimestamp(),
  });

  const adminIds = Array.isArray(group.adminIds) ? group.adminIds : [];
  const notifyTargets = [...new Set([group.ownerId, ...adminIds].filter(Boolean))];
  if (notifyTargets.length === 0) return;

  const batch = writeBatch(db);
  const now = serverTimestamp();

  for (const targetId of notifyTargets) {
    const notificationRef = doc(collection(db, 'notifications', targetId, 'items'));
    batch.set(notificationRef, {
      type: 'group_join_request',
      senderId: user.uid,
      title: 'New join request',
      body: `${summary.name} wants to join ${group.name}.`,
      groupId: group.id,
      route: `/community/${group.id}`,
      read: false,
      createdAt: now,
    });
  }

  await batch.commit();
};

export const listGroupJoinRequests = async (groupId, pageSize = 20, cursor = null) => {
  if (!groupId) return { items: [], cursor: null, hasMore: false };
  const safePageSize = Math.max(1, Number(pageSize) || 20);
  const clauses = [orderBy('requestedAt', 'desc')];
  if (cursor) clauses.push(startAfter(cursor));
  clauses.push(limit(safePageSize));

  const snapshot = await getDocs(query(collection(db, 'groups', groupId, 'joinRequests'), ...clauses));
  return {
    items: mapDocs(snapshot).filter((request) => request.status === 'pending'),
    cursor: snapshot.docs[snapshot.docs.length - 1] || null,
    hasMore: snapshot.docs.length === safePageSize,
  };
};

export const approveGroupJoinRequest = async (groupId, requestUserId, currentUserId) => {
  if (!groupId || !requestUserId) throw new Error('Missing request details.');
  const groupRef = doc(db, 'groups', groupId);
  const requestRef = doc(db, 'groups', groupId, 'joinRequests', requestUserId);
  const memberRef = doc(db, 'groups', groupId, 'members', requestUserId);
  const userGroupRef = doc(db, 'users', requestUserId, 'groups', groupId);
  const requestSnap = await getDoc(requestRef);
  const memberSnap = await getDoc(memberRef);
  const groupSnap = await getDoc(groupRef);
  const groupData = groupSnap.exists() ? groupSnap.data() : {};
  if (!requestSnap.exists()) throw new Error('This request is no longer available.');
  const requestData = requestSnap.data();
  if (requestData.status === 'approved') throw new Error('This request has already been approved.');
  if (requestData.status === 'rejected') throw new Error('This request has already been declined.');
  if (memberSnap.exists()) {
    await updateDoc(requestRef, { status: 'approved', reviewedAt: serverTimestamp(), reviewedBy: currentUserId });
    return;
  }
  const summary = {
    uid: requestUserId,
    name: requestData.name || requestData.username || 'Student',
    email: requestData.email || '',
    avatar: requestData.avatar || '',
  };

  const batch = writeBatch(db);
  batch.set(memberRef, { ...summary, role: 'member', joinedAt: serverTimestamp() });
  batch.set(userGroupRef, { groupId, name: groupData.name || '', role: 'member', joinedAt: serverTimestamp() });
  batch.update(groupRef, { memberCount: increment(1), lastActivityAt: serverTimestamp() });
  batch.update(requestRef, { status: 'approved', reviewedAt: serverTimestamp(), reviewedBy: currentUserId });
  await batch.commit();
};

export const rejectGroupJoinRequest = async (groupId, requestUserId, currentUserId) => {
  if (!groupId || !requestUserId) throw new Error('Missing request details.');
  const requestRef = doc(db, 'groups', groupId, 'joinRequests', requestUserId);
  await updateDoc(requestRef, { status: 'rejected', reviewedAt: serverTimestamp(), reviewedBy: currentUserId });
};

export const leaveGroup = async (group, uid) => {
  if (group.ownerId === uid) throw new Error('Transfer ownership before leaving this group.');
  const batch = writeBatch(db);
  batch.delete(doc(db, 'groups', group.id, 'members', uid));
  batch.delete(doc(db, 'users', uid, 'groups', group.id));
  batch.delete(doc(db, 'groups', group.id, 'hubPermissions', uid));
  batch.update(doc(db, 'groups', group.id), {
    memberCount: increment(-1),
    lastActivityAt: serverTimestamp(),
  });
  await batch.commit();
};

export const removeGroupMember = async (groupOrId, memberId) => {
  const group =
    typeof groupOrId === 'string'
      ? await getGroup(groupOrId)
      : groupOrId;

  if (!group?.id || !memberId) throw new Error('Missing group or member details.');
  if (group.ownerId === memberId) throw new Error('Owners cannot be removed. Transfer ownership first.');
  const batch = writeBatch(db);
  batch.delete(doc(db, 'groups', group.id, 'members', memberId));
  batch.delete(doc(db, 'users', memberId, 'groups', group.id));
  // Keep delegated Hub access in step with membership. The security rule also
  // requires the member document to be deleted in this same batch for admins.
  batch.delete(doc(db, 'groups', group.id, 'hubPermissions', memberId));
  batch.update(doc(db, 'groups', group.id), {
    memberCount: increment(-1),
    lastActivityAt: serverTimestamp(),
  });
  await batch.commit();
};

export const listenGroupMessages = (groupId, callback) => {
  const q = query(collection(db, 'groups', groupId, 'messages'), orderBy('createdAt', 'desc'), limit(MESSAGE_PAGE_SIZE));
  return onSnapshot(q, (snap) => {
    callback(mapDocs(snap).reverse(), snap.docs[snap.docs.length - 1] || null);
  });
};

export const loadRecentGroupMessages = async (groupId, pageSize = MESSAGE_PAGE_SIZE) => {
  if (!groupId) return { messages: [], cursor: null, hasMore: false };
  const snap = await getDocs(query(collection(db, 'groups', groupId, 'messages'), orderBy('createdAt', 'desc'), limit(pageSize)));
  return {
    messages: mapDocs(snap).reverse(),
    cursor: snap.docs[snap.docs.length - 1] || null,
    hasMore: snap.docs.length === pageSize,
  };
};

export const loadOlderGroupMessages = async (groupId, cursor) => {
  if (!groupId || !cursor) return { messages: [], cursor: null, hasMore: false };
  const snap = await getDocs(query(collection(db, 'groups', groupId, 'messages'), orderBy('createdAt', 'desc'), startAfter(cursor), limit(MESSAGE_PAGE_SIZE)));
  return {
    messages: mapDocs(snap).reverse(),
    cursor: snap.docs[snap.docs.length - 1] || null,
    hasMore: snap.docs.length === MESSAGE_PAGE_SIZE,
  };
};

// Stores only the current member's timestamp. This lets a sender inspect who
// has read a group message without allowing anyone to forge another member's receipt.
export const recordGroupMessageReads = async (groupId, messages, uid = auth.currentUser?.uid) => {
  if (!groupId || !uid || !Array.isArray(messages)) return;
  const unread = messages.filter((message) => (
    message?.id &&
    !message.localStatus &&
    !message.deleted &&
    message.senderId !== uid &&
    !message.readBy?.[uid]
  ));
  if (!unread.length) return;

  // Firestore permits at most 500 writes in one batch.
  for (let index = 0; index < unread.length; index += 450) {
    const batch = writeBatch(db);
    unread.slice(index, index + 450).forEach((message) => {
      batch.update(
        doc(db, 'groups', groupId, 'messages', message.id),
        new FieldPath('readBy', uid),
        serverTimestamp()
      );
    });
    await batch.commit();
  }
};

export async function toggleMessageReaction(groupId, messageId, emoji, uid) {
  if (!groupId || !messageId || !emoji || !uid) {
    throw new Error('Missing information for this reaction.');
  }
 
  const messageRef = doc(db, 'groups', groupId, 'messages', messageId);
 
  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(messageRef);
    if (!snap.exists()) throw new Error('This message no longer exists.');
 
    const reactions = snap.data().reactions || {};
    const current = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
    const hasReacted = current.includes(uid);
 
    transaction.update(messageRef, {
      [`reactions.${emoji}`]: hasReacted ? arrayRemove(uid) : arrayUnion(uid),
    });
  });
}

export async function toggleDirectMessageReaction(conversationId, messageId, emoji, uid) {
  if (!conversationId || !messageId || !emoji || !uid) {
    throw new Error('Missing information for this reaction.');
  }

  const messageRef = doc(db, 'conversations', conversationId, 'messages', messageId);

  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(messageRef);
    if (!snap.exists()) throw new Error('This message no longer exists.');

    const reactions = snap.data().reactions || {};
    const current = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
    const hasReacted = current.includes(uid);

    transaction.update(messageRef, {
      [`reactions.${emoji}`]: hasReacted ? arrayRemove(uid) : arrayUnion(uid),
    });
  });
}

export const sendGroupMessage = async (groupId, user, profile, payload) => {
  const summary = userSummary(user, profile);
  const groupSnap = await getDoc(doc(db, 'groups', groupId));
  const groupData = groupSnap.exists() ? groupSnap.data() : {};
  const membershipSnap = await getDoc(doc(db, 'groups', groupId, 'members', user.uid));
  const membershipData = membershipSnap.exists() ? membershipSnap.data() : null;
  const canSend = Boolean(
    membershipData?.role === 'owner' ||
    membershipData?.role === 'admin' ||
    groupData?.allowMemberMessages !== false && (membershipData?.role === 'member' || membershipData?.role === 'moderator')
  );

  if (!canSend) {
    throw new Error('Only admins can send messages in this group right now.');
  }

  const messageRef = await addDoc(collection(db, 'groups', groupId, 'messages'), {
    ...payload,
    senderId: user.uid,
    senderName: summary.name,
    senderAvatar: summary.avatar,
    senderPremium: summary.premium,
    senderRole: summary.role,
    reactions: {},
    createdAt: serverTimestamp(),
  });
  await updateDoc(doc(db, 'groups', groupId), { lastActivityAt: serverTimestamp() });

  try {
    const membersSnap = await getDocs(collection(db, 'groups', groupId, 'members'));
    const recipientIds = membersSnap.docs
      .map((memberDoc) => memberDoc.id)
      .filter((memberId) => memberId !== user.uid);

    if (recipientIds.length > 0) {
      await sendAppNotification({
        userIds: recipientIds,
        title: `${summary.name}`,
        body: payload.type === 'sticker' ? 'Sent a sticker in the group' : payload.text || 'Sent a new message in the group',
        type: 'group_message',
        category: 'Message',
        url: `/community/${groupId}`,
        data: { groupId, messageId: messageRef.id },
      });
    }
  } catch (notificationError) {
    console.log('Group push notification failed:', notificationError);
  }
  return messageRef.id;
};

export const createGroupPost = async (groupId, user, profile, payload = {}) => {
  const summary = userSummary(user, profile);
  const postRef = doc(collection(db, 'groups', groupId, 'posts'));
  const batch = writeBatch(db);
  batch.set(postRef, {
    text: String(payload.text || '').trim(),
    attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
    authorId: user.uid,
    authorName: summary.name,
    authorAvatar: summary.avatar,
    reactions: {},
    userReactions: {},
    reactionCount: 0,
    commentCount: 0,
    viewCount: 0,
    viewedBy: {},
    edited: false,
    expiresAt: new Date(Date.now() + GROUP_POST_TTL_MS),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'groups', groupId), { lastActivityAt: serverTimestamp() });
  await batch.commit();
  return postRef.id;
};

const timestampMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  return new Date(value).getTime() || 0;
};

const isExpiredGroupPost = (post) => {
  const expiresAt = timestampMillis(post?.expiresAt);
  return Boolean(expiresAt && expiresAt <= Date.now());
};

export const listenGroupPosts = (groupId, callback) => onSnapshot(
  query(collection(db, 'groups', groupId, 'posts'), orderBy('createdAt', 'desc'), limit(PAGE_SIZE)),
  (snapshot) => callback(mapDocs(snapshot).filter((post) => !isExpiredGroupPost(post)))
);

export const updateGroupPost = async (groupId, postId, uid, payload = {}) => {
  if (!groupId || !postId || !uid) throw new Error('Missing post information.');
  const postRef = doc(db, 'groups', groupId, 'posts', postId);
  const postSnap = await getDoc(postRef);
  if (!postSnap.exists()) throw new Error('This post is no longer available.');
  if (postSnap.data()?.authorId !== uid) throw new Error('You can only edit your own posts.');

  const text = String(payload.text || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!text && !postSnap.data()?.attachments?.length) throw new Error('A post needs text or an attachment.');
  await updateDoc(postRef, { text, edited: true, editedAt: serverTimestamp(), updatedAt: serverTimestamp() });
};

export const recordGroupPostView = async (groupId, postId, uid) => {
  if (!groupId || !postId || !uid) return;
  const postRef = doc(db, 'groups', groupId, 'posts', postId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(postRef);
    if (!snapshot.exists()) return;
    const post = snapshot.data();
    if (isExpiredGroupPost(post) || post?.viewedBy?.[uid]) return;
    transaction.update(postRef, {
      [`viewedBy.${uid}`]: true,
      viewCount: increment(1),
      lastViewedAt: serverTimestamp(),
    });
  });
};

export const deleteGroupPost = async (groupId, postId) => {
  if (!groupId || !postId) throw new Error('Missing post information.');
  const { deleteGroupPostWithMedia } = await import('../../../services/mediaCleanup');
  await deleteGroupPostWithMedia(groupId, postId);
};

export const reactToGroupPost = async (groupId, postId, emoji, uid) => {
  const postRef = doc(db, 'groups', groupId, 'posts', postId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(postRef);
    if (!snapshot.exists()) throw new Error('This post is no longer available.');
    const post = snapshot.data();
    const reactions = { ...(post.reactions || {}) };
    const userReactions = { ...(post.userReactions || {}) };
    const previous = userReactions[uid];
    if (previous === emoji) { reactions[emoji] = Math.max((reactions[emoji] || 1) - 1, 0); if (!reactions[emoji]) delete reactions[emoji]; delete userReactions[uid]; }
    else { if (previous) { reactions[previous] = Math.max((reactions[previous] || 1) - 1, 0); if (!reactions[previous]) delete reactions[previous]; } reactions[emoji] = (reactions[emoji] || 0) + 1; userReactions[uid] = emoji; }
    transaction.update(postRef, { reactions, userReactions, reactionCount: Object.values(reactions).reduce((total, count) => total + count, 0), updatedAt: serverTimestamp() });
  });
};

const normalizePollInput = ({ question, options, multiSelect = false } = {}) => {
  const cleanQuestion = String(question || '').trim();
  const cleanOptions = (options || []).map((option) => String(option || '').trim()).filter(Boolean).slice(0, 6);
  if (!cleanQuestion || cleanOptions.length < 2) throw new Error('Add a question and at least two options.');
  if (new Set(cleanOptions.map((option) => option.toLowerCase())).size !== cleanOptions.length) {
    throw new Error('Poll options must be different.');
  }
  return { cleanQuestion, cleanOptions, multiSelect: Boolean(multiSelect) };
};

export const createGroupPoll = async (groupId, user, profile, input) => {
  const { cleanQuestion, cleanOptions, multiSelect } = normalizePollInput(input);
  return sendGroupMessage(groupId, user, profile, {
    type: 'poll', text: '', poll: { question: cleanQuestion, multiSelect, isClosed: false, options: cleanOptions.map((text, index) => ({ id: `option-${index}`, text, voterIds: [] })) },
  });
};

export const voteGroupPoll = async (groupId, messageId, optionId, uid) => {
  if (!groupId || !messageId || !optionId || !uid) throw new Error('Missing poll vote details.');
  const messageRef = doc(db, 'groups', groupId, 'messages', messageId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(messageRef);
    if (!snapshot.exists()) throw new Error('This poll is no longer available.');
    const poll = snapshot.data().poll;
    if (poll?.isClosed) throw new Error('This poll has been closed.');
    if (!poll?.options?.some((option) => option.id === optionId)) throw new Error('That option is unavailable.');
    const options = poll.options.map((option) => ({ ...option, voterIds: poll.multiSelect ? [...(option.voterIds || [])] : (option.voterIds || []).filter((id) => id !== uid) }));
    const selected = options.find((option) => option.id === optionId);
    selected.voterIds = selected.voterIds.includes(uid) ? selected.voterIds.filter((id) => id !== uid) : [...selected.voterIds, uid];
    transaction.update(messageRef, { poll: { ...poll, options }, updatedAt: serverTimestamp() });
  });
};

export const editGroupPoll = async (groupId, messageId, uid, input) => {
  const { cleanQuestion, cleanOptions, multiSelect } = normalizePollInput(input);
  const messageRef = doc(db, 'groups', groupId, 'messages', messageId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(messageRef);
    if (!snapshot.exists() || snapshot.data().type !== 'poll') throw new Error('This poll is no longer available.');
    const message = snapshot.data();
    if (message.senderId !== uid) throw new Error('Only the poll creator can edit it.');
    const oldOptions = message.poll?.options || [];
    const hasVotes = oldOptions.some((option) => (option.voterIds || []).length > 0);
    const optionsChanged = oldOptions.length !== cleanOptions.length || oldOptions.some((option, index) => option.text !== cleanOptions[index]);
    if (hasVotes && (optionsChanged || Boolean(message.poll?.multiSelect) !== multiSelect)) {
      throw new Error('Options and answer mode cannot change after members have voted.');
    }
    const options = cleanOptions.map((text, index) => ({ id: oldOptions[index]?.id || `option-${index}`, text, voterIds: oldOptions[index]?.voterIds || [] }));
    transaction.update(messageRef, { poll: { ...message.poll, question: cleanQuestion, multiSelect, options }, updatedAt: serverTimestamp() });
  });
};

export const setGroupPollClosed = async (groupId, messageId, uid, isClosed) => {
  const messageRef = doc(db, 'groups', groupId, 'messages', messageId);
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(messageRef);
    if (!snapshot.exists() || snapshot.data().senderId !== uid || snapshot.data().type !== 'poll') throw new Error('Only the poll creator can manage it.');
    transaction.update(messageRef, { poll: { ...snapshot.data().poll, isClosed: Boolean(isClosed) }, updatedAt: serverTimestamp() });
  });
};

const messageCreatedAtMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (value.seconds) return value.seconds * 1000;
  return new Date(value).getTime() || 0;
};

const assertMessageOwnerWithinWindow = async (messageRef, uid) => {
  const snapshot = await getDoc(messageRef);
  if (!snapshot.exists()) throw new Error('This message no longer exists.');
  const message = snapshot.data();
  if (message.senderId !== uid) throw new Error('You can only change your own messages.');
  if (Date.now() - messageCreatedAtMillis(message.createdAt) > MESSAGE_EDIT_WINDOW_MS) {
    throw new Error('Messages can only be edited or deleted within one hour.');
  }
  return message;
};

export async function updateGroupMessage(groupId, messageId, text, uid = auth.currentUser?.uid) {
  if (!groupId || !messageId || !uid || !text?.trim()) throw new Error('Message text is required.');
  const messageRef = doc(db, 'groups', groupId, 'messages', messageId);
  await assertMessageOwnerWithinWindow(messageRef, uid);
  await updateDoc(messageRef, { text: text.trim(), edited: true, editedAt: serverTimestamp() });
}

export async function deleteGroupMessage(groupId, messageId, uid = auth.currentUser?.uid) {
  if (!groupId || !messageId || !uid) throw new Error('Missing message details.');
  const messageRef = doc(db, 'groups', groupId, 'messages', messageId);
  await assertMessageOwnerWithinWindow(messageRef, uid);
  await updateDoc(messageRef, { deleted: true, text: '', attachments: [], deletedAt: serverTimestamp() });
}

export async function updateGroup(groupId, payload) {
  await updateDoc(doc(db, 'groups', groupId), {
    ...payload,
    updatedAt: serverTimestamp(),
  });
}

export const listGroupMembers = async (groupId) => {
  if (!groupId) return [];
  const snapshot = await getDocs(collection(db, 'groups', groupId, 'members'));
  return mapDocs(snapshot);
};

export const promoteGroupMemberToAdmin = async (groupId, memberId, currentUserId) => {
  if (!groupId || !memberId) throw new Error('Missing member information.');
  const groupRef = doc(db, 'groups', groupId);
  const memberRef = doc(db, 'groups', groupId, 'members', memberId);
  const memberSnap = await getDoc(memberRef);
  const groupSnap = await getDoc(groupRef);
  if (!memberSnap.exists()) throw new Error('This member was not found in the group.');
  const groupData = groupSnap.exists() ? groupSnap.data() : {};
  const adminIds = Array.isArray(groupData.adminIds) ? groupData.adminIds : [];
  if (adminIds.includes(memberId)) throw new Error('This member is already an admin.');
  const nextAdminIds = [...new Set([...(adminIds || []), memberId])];
  await Promise.all([
    updateDoc(groupRef, {
      adminIds: nextAdminIds,
      updatedAt: serverTimestamp(),
    }),
    updateDoc(memberRef, {
      role: 'admin',
      promotedBy: currentUserId,
      promotedAt: serverTimestamp(),
    }),
    updateDoc(doc(db, 'users', memberId, 'groups', groupId), {
      role: 'admin',
    }),
  ]);
};

export const deleteGroup = async (groupId, currentUserId) => {
  if (!groupId) throw new Error('Missing group information.');
  // Use the backend cleanup API which handles Cloudinary asset deletion
  const { deleteGroupWithMedia } = await import('../../../services/mediaCleanup');
  await deleteGroupWithMedia(groupId);
};

export const listenConversationMessages = (conversationId, callback) => {
  const q = query(
    collection(db, 'conversations', conversationId, 'messages'),
    orderBy('createdAt', 'desc'),
    limit(MESSAGE_PAGE_SIZE)
  );
  return onSnapshot(q, (snap) => {
    callback(mapDocs(snap).reverse(), snap.docs[snap.docs.length - 1] || null);
  });
};

export const startConversation = async (currentUser, otherUser, profile) => {
  return createOrOpenFriendConversation({
    currentUser,
    otherUser,
    currentProfile: profile,
    otherProfile: otherUser,
  });
};

export const sendDirectMessage = async (conversation, user, profile, payload) => {
  // Group DMs already have membership enforced by the chat API. The friendship
  // gate applies only to one-to-one conversations.
  const isGroupDm = conversation?.type === 'group' || conversation?.isGroup === true || (Array.isArray(conversation?.memberIds) && conversation.memberIds.length > 2);
  const allowed = isGroupDm ? conversation.memberIds.includes(user.uid) : await canSendDirectMessage(conversation, user.uid);
  if (!allowed) {
    const otherUid = conversation?.memberIds?.find((id) => id !== user.uid);
    if (otherUid) {
      const [currentBlocks, otherBlocks] = await Promise.all([
        getDoc(doc(db, 'blockedUsers', `${user.uid}_${otherUid}`)),
        getDoc(doc(db, 'blockedUsers', `${otherUid}_${user.uid}`)),
      ]);
      if (currentBlocks.exists() || otherBlocks.exists()) {
        throw new Error('You cannot message this student while either of you has blocked the other.');
      }
    }
    throw new Error('You can only send messages after becoming friends.');
  }

  const summary = userSummary(user, profile);
  
  return postJson(`/api/chat/${conversation.id}/messages`, {
    ...payload,
    senderName: summary.name,
    senderAvatar: summary.avatar,
  });
};

export const markConversationRead = async (conversationId, uid) => {
  await setDoc(doc(db, 'conversations', conversationId), { unread: { [uid]: 0 }, readAt: { [uid]: serverTimestamp() } }, { merge: true });
};

export const clearConversationForUser = async (conversationId, uid = auth.currentUser?.uid) => {
  if (!conversationId || !uid) throw new Error('Missing chat details.');
  await setDoc(doc(db, 'conversations', conversationId), {
    clearedFor: { [uid]: serverTimestamp() },
    unread: { [uid]: 0 },
  }, { merge: true });
};

export const deleteConversationForUser = async (conversationId, uid = auth.currentUser?.uid) => {
  if (!conversationId || !uid) throw new Error('Missing chat details.');
  await setDoc(doc(db, 'conversations', conversationId), {
    clearedFor: { [uid]: serverTimestamp() },
    deletedFor: { [uid]: serverTimestamp() },
    unread: { [uid]: 0 },
  }, { merge: true });
};

export async function deleteDirectMessage(conversationId, messageId, options = {}) {
  if (options.voice) {
    try {
      const token = await auth.currentUser?.getIdToken();
      const response = await fetch(`${getApiUrl()}/api/voice/${encodeURIComponent(conversationId)}/${encodeURIComponent(messageId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to delete voice message.');
      }
      return;
    } catch (error) {
      throw error;
    }
  }

  await deleteJson(`/api/chat/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`);
}

export async function deleteDirectMessageForMe(conversationId, messageId) {
  if (!conversationId || !messageId) throw new Error('Missing message information.');
  await postJson(`/api/chat/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/delete-for-me`, {});
}

export async function updateDirectMessage(conversationId, messageId, text, uid = auth.currentUser?.uid) {
  if (!conversationId || !messageId || !uid || !text?.trim()) throw new Error('Message text is required.');
  await patchJson(`/api/chat/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`, { text: text.trim() });
}

export async function pinChatMessage(conversationId, messageId) {
  return postJson(`/api/chat/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/pin`, {});
}

export async function unpinChatMessage(conversationId, messageId) {
  return deleteJson(`/api/chat/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/pin`);
}

/**
 * Demotes an admin back to a standard member.
 * Only the group owner is authorized to perform this action.
 */
export async function demoteGroupAdminToMember(groupId, memberId, currentUserId) {
  if (!groupId || !memberId || !currentUserId) {
    throw new Error('Missing required arguments for demoting admin.');
  }

  const groupRef = doc(db, 'groups', groupId);
  const groupSnap = await getDoc(groupRef);

  if (!groupSnap.exists()) {
    throw new Error('Group not found.');
  }

  const groupData = groupSnap.data();

  if (groupData.ownerId !== currentUserId) {
    throw new Error('Only the group owner can remove admin privileges.');
  }

  if (memberId === groupData.ownerId) {
    throw new Error('Group owner role cannot be removed.');
  }

  await Promise.all([
    updateDoc(groupRef, {
      adminIds: arrayRemove(memberId),
      updatedAt: serverTimestamp(),
    }),
    updateDoc(doc(db, 'groups', groupId, 'members', memberId), {
      role: 'member',
      demotedBy: currentUserId,
      demotedAt: serverTimestamp(),
    }),
    updateDoc(doc(db, 'users', memberId, 'groups', groupId), {
      role: 'member',
    }),
  ]);
}
