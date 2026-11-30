import {
  addDoc,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  Timestamp,
  updateDoc,
  writeBatch,
  where,
} from 'firebase/firestore';
import { auth, db } from '../../../firebase/config';

import { COLLECTIONS, conversationSubcollections, groupSubcollections, profileDefaults } from '../firestoreSchema';
import { sendAppNotification, getJson, postJson, putJson, patchJson, deleteJson } from './backend';

const mapDocs = (snapshot) => snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
const RESOURCE_ADMIN_EMAILS = new Set(['iadejuwon77@gmail.com', 'onakomayaokiki@gmail.com', 'agbajejoshua36@gmail.com']);
const collectionMapForType = {
  announcement: COLLECTIONS.announcements,
  note: COLLECTIONS.notes,
  question: COLLECTIONS.questions,
  group: COLLECTIONS.groups,
  story: COLLECTIONS.stories,
  hostel: COLLECTIONS.hostels,
  listing: COLLECTIONS.studentMarketplace,
  tutorial: COLLECTIONS.tutorials,
  studyMaterial: COLLECTIONS.studyMaterials,
  formula: COLLECTIONS.formulas,
};

const currentUserIsResourceAdmin = async () => {
  const user = auth.currentUser;
  if (!user?.uid) return false;
  if (RESOURCE_ADMIN_EMAILS.has(String(user.email || '').toLowerCase())) return true;
  const profile = await getCurrentUserProfile(user.uid);
  return profile?.admin === true;
};

const ownsResource = (data = {}, uid) =>
  Boolean(uid && [data.ownerId, data.uploadedBy, data.userId].includes(uid));

const sanitizeResourceUpdate = (payload = {}) => {
  const {
    id,
    ownerId,
    uploadedBy,
    userId,
    createdAt,
    ...safePayload
  } = payload;
  return safePayload;
};

const orderedPage = async (name, field = 'createdAt', direction = 'desc', pageSize = 20, cursor = null) => {
  const constraints = [orderBy(field, direction)];
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(pageSize));

  const snapshot = await getDocs(query(collection(db, name), ...constraints));
  return {
    items: mapDocs(snapshot),
    cursor: snapshot.docs[snapshot.docs.length - 1] || null,
    hasMore: snapshot.docs.length === pageSize,
  };
};

const orderedList = async (name, field = 'createdAt', direction = 'desc', pageSize = 20) => {
  const page = await orderedPage(name, field, direction, pageSize);
  return page.items;
};

const normalizeUserProfile = (profile = {}, uid = null) => {
  if (!profile) return null;
  const username = profile.username || (/^[a-zA-Z0-9_]{3,30}$/.test(profile.displayName || '') ? profile.displayName : (profile.username || ''));
  const school = profile.school || profile.universityName || profile.university || '';
  const department = profile.department || profile.departmentName || '';
  
  // Generate a dummy profile picture using ui-avatars for users without an uploaded photo
  // Fixes the issue where empty profile photos were defaulting to the viewer's own picture
  let photo = profile.photo || profile.photoURL || profile.avatar || '';
  if (!photo && username) {
    photo = `https://ui-avatars.com/api/?name=${encodeURIComponent(username)}&background=random`;
  }

  return {
    ...profile,
    uid: profile.uid || profile.id || uid || '',
    id: profile.id || profile.uid || uid || '',
    username,
    usernameLower: profile.usernameLower || (username ? username.trim().toLowerCase() : ''),
    displayName: profile.displayName || profile.display_name || username,
    email: profile.email || '',
    school,
    universityName: profile.universityName || school,
    universityId: profile.universityId || profile.schoolId || '',
    department,
    departmentName: profile.departmentName || department,
    level: profile.level || '',
    bio: profile.bio || '',
    location: profile.location || '',
    gender: profile.gender === 'woman' ? 'female' : (profile.gender === 'man' ? 'male' : (profile.gender || '')),
    dateOfBirth: profile.dateOfBirth || profile.date_of_birth || '',
    photo,
    photoURL: profile.photoURL || photo,
    photoThumb: profile.photoThumb || '',
    photoAsset: profile.photoAsset || profile.photo_asset || null,
    cover: profile.cover || profile.coverPhoto || profile.coverUrl || profile.cover_url || '',
    coverPhoto: profile.coverPhoto || profile.cover || profile.coverUrl || profile.cover_url || '',
    coverUrl: profile.coverUrl || profile.cover_url || profile.coverPhoto || profile.cover || '',
    coverAsset: profile.coverAsset || profile.cover_asset || null,
    totalPoints: profile.totalPoints ?? profile.total_points ?? 0,
    rankName: profile.rankName || profile.rank_name || '',
  };
};

const normalizeProfilePayload = (payload = {}) => {
  const username = payload.username?.trim?.() || payload.username || payload.displayName || payload.display_name || '';
  const school = payload.school?.trim?.() || payload.school || payload.universityName || payload.university || '';
  const department = payload.department?.trim?.() || payload.department || payload.departmentName || '';
  const photo = payload.photo || payload.photoURL || payload.avatar || '';
  const next = { ...payload };

  if (username) {
    next.username = username;
    next.usernameLower = username.toLowerCase();
    next.displayName = payload.displayName || username;
  }
  if ('school' in payload || 'universityName' in payload || 'university' in payload) {
    next.school = school;
    next.universityName = payload.universityName || school;
  }
  if ('universityId' in payload || 'schoolId' in payload) {
    next.universityId = payload.universityId || payload.schoolId || '';
  }
  if ('department' in payload || 'departmentName' in payload) {
    next.department = department;
    next.departmentName = payload.departmentName || department;
  }
  if ('photo' in payload || 'photoURL' in payload || 'avatar' in payload) {
    next.photo = photo;
    next.photoURL = payload.photoURL || photo;
  }

  return next;
};

const hasMeaningfulUserProfile = (profile = null) => {
  if (!profile || typeof profile !== 'object') return false;

  const meaningfulKeys = [
    'username',
    'displayName',
    'email',
    'school',
    'universityName',
    'department',
    'departmentName',
    'level',
    'location',
    'bio',
    'gender',
    'dateOfBirth',
    'photo',
    'photoURL',
    'role',
  ];

  return meaningfulKeys.some((key) => String(profile[key] ?? '').trim().length > 0);
};

const buildDefaultUserProfile = (overrides = {}) => {
  const user = auth.currentUser || {
    uid: overrides.uid || '',
    email: overrides.email || '',
    displayName: overrides.displayName || '',
    photoURL: overrides.photoURL || overrides.photo || '',
  };

  const rawUsername = (
    overrides.username
    || user.displayName
    || user.email?.split('@')[0]
    || 'Student'
  )?.trim?.() || 'Student';

  return normalizeProfilePayload(profileDefaults(user, {
    ...overrides,
    username: rawUsername,
    email: overrides.email || user.email || '',
    photo: overrides.photo || user.photoURL || '',
    photoURL: overrides.photoURL || user.photoURL || '',
  }));
};

const toUserApiPayload = (profile = {}) => ({
  display_name: profile.displayName || profile.username || profile.display_name || '',
  username: profile.username || '',
  email: profile.email || auth.currentUser?.email || '',
  university: profile.universityName || profile.school || profile.university || '',
  department: profile.departmentName || profile.department || '',
  level: profile.level || '',
  location: profile.location || '',
  avatar: profile.photoURL || profile.photo || profile.avatar || '',
  bio: profile.bio || '',
  ...(('photoAsset' in profile || 'photo_asset' in profile)
    ? { photo_asset: profile.photoAsset || profile.photo_asset || null }
    : {}),
  ...(('gender' in profile) ? { gender: profile.gender || '' } : {}),
  ...(('dateOfBirth' in profile || 'date_of_birth' in profile)
    ? { date_of_birth: profile.dateOfBirth || profile.date_of_birth || '' }
    : {}),
  total_points: profile.totalPoints ?? profile.total_points,
  rank_name: profile.rankName || profile.rank_name,
  ...(('cover' in profile || 'coverPhoto' in profile || 'coverUrl' in profile || 'cover_url' in profile)
    ? { cover_url: profile.coverPhoto || profile.coverUrl || profile.cover || profile.cover_url || '' }
    : {}),
  ...(('coverAsset' in profile || 'cover_asset' in profile)
    ? { cover_asset: profile.coverAsset || profile.cover_asset || null }
    : {}),
});

const isValidDateOfBirth = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsedDate = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsedDate.getTime())
    && parsedDate.toISOString().slice(0, 10) === value
    && value >= '1900-01-01'
    && value <= new Date().toISOString().slice(0, 10);
};

const readFirestoreUserProfile = async (uid = auth.currentUser?.uid) => {
  if (!uid) return null;
  const snapshot = await getDoc(doc(db, COLLECTIONS.users, uid));
  return snapshot.exists() ? normalizeUserProfile({ id: snapshot.id, ...snapshot.data() }, uid) : null;
};

const isEmptyProfileValue = (value) =>
  value === null || value === undefined || (typeof value === 'string' && !value.trim());

const mergePostgresAndFirestoreProfiles = (postgresRow, postgresProfile, firestoreProfile, uid) => {
  if (!firestoreProfile) return postgresProfile;

  const merged = { ...firestoreProfile, ...postgresProfile };
  const fallbackFields = [
    ['email', 'email'],
    ['school', 'university'],
    ['universityName', 'university'],
    ['department', 'department'],
    ['departmentName', 'department'],
    ['level', 'level'],
    ['location', 'location'],
    ['bio', 'bio'],
    ['gender', 'gender'],
    ['dateOfBirth', 'date_of_birth'],
    ['photo', 'avatar'],
    ['photoURL', 'avatar'],
    ['photoThumb', 'avatar'],
    ['cover', 'cover_url'],
    ['coverPhoto', 'cover_url'],
    ['coverUrl', 'cover_url'],
    ['coverAsset', 'cover_asset'],
    ['totalPoints', 'total_points'],
    ['rankName', 'rank_name'],
  ];

  for (const [profileField, postgresField] of fallbackFields) {
    if (isEmptyProfileValue(postgresRow?.[postgresField]) && !isEmptyProfileValue(firestoreProfile[profileField])) {
      merged[profileField] = firestoreProfile[profileField];
    }
  }

  if (!isEmptyProfileValue(firestoreProfile.username)) {
    merged.username = firestoreProfile.username;
    merged.usernameLower = firestoreProfile.usernameLower || firestoreProfile.username.trim().toLowerCase();
  }
  for (const field of [
    'role',
    'schoolId',
    'universityId',
    'departmentId',
    'faculty',
    'studentType',
    'firstName',
    'lastName',
    'interests',
    'heardFrom',
    'heardFromOther',
    'photoAsset',
    'premium',
    'premiumExpiresAt',
    'subscriptionExpiresAt',
    'subscriptionStatus',
  ]) {
    if (!isEmptyProfileValue(firestoreProfile[field])) merged[field] = firestoreProfile[field];
  }

  return normalizeUserProfile(merged, uid);
};

export async function getCurrentUserProfile(uid = auth.currentUser?.uid) {
  if (!uid) return null;
  try {
    const response = await getJson('/api/users');
    if (!response?.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
      throw new Error('User profile API returned an invalid response.');
    }
    return normalizeUserProfile(response.data, uid);
  } catch (error) {
    if (error?.status === 404 && error?.responseData?.error === 'User not found') {
      return null;
    }

    // The mobile session and entitlement listener use Firestore. A temporary
    // profile-API/database failure must not turn an otherwise valid signed-in
    // user into a missing profile.
    try {
      const firestoreProfile = await readFirestoreUserProfile(uid);
      if (firestoreProfile) return firestoreProfile;
    } catch (firestoreError) {
      console.warn('Firestore profile fallback failed:', firestoreError?.message || firestoreError);
    }

    console.error('Failed to get user profile', error);
    throw error;
  }
}

export async function syncCurrentUserProfile(payload = {}) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  try {
    const uid = auth.currentUser.uid;
    const normalizedPayload = normalizeProfilePayload(payload);
    const res = await putJson('/api/users', toUserApiPayload(normalizedPayload));
    if (!res?.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
      throw new Error('User profile sync returned an invalid response.');
    }
    await setDoc(doc(db, COLLECTIONS.users, uid), {
      ...normalizedPayload,
      uid,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    return normalizeUserProfile({ ...normalizedPayload, ...res.data }, uid);
  } catch (error) {
    console.error('Failed to sync user profile', error);
    throw error;
  }
}

// Profile cache to avoid redundant reads after writes
let profileCacheRef = null;

export async function ensureCurrentUserProfile(overrides = {}) {
  if (!auth.currentUser) return null;

  try {
    const uid = auth.currentUser.uid;
    let existingData = null;
    let existingRow = null;
    try {
      const existingRes = await getJson('/api/users');
      if (!existingRes?.data || typeof existingRes.data !== 'object' || Array.isArray(existingRes.data)) {
        throw new Error('User profile API returned an invalid response.');
      }
      existingRow = existingRes.data;
      existingData = normalizeUserProfile(existingRes.data, uid);
    } catch (error) {
      const isMissingPostgresProfile =
        error?.status === 404 && error?.responseData?.error === 'User not found';
      if (!isMissingPostgresProfile) {
        // Do not discard a valid Firestore profile merely because the optional
        // PostgreSQL mirror cannot be reached.
        const firestoreProfile = await readFirestoreUserProfile(uid);
        if (hasMeaningfulUserProfile(firestoreProfile)) {
          profileCacheRef = firestoreProfile;
          return profileCacheRef;
        }
        throw error;
      }
    }

    const hasExistingProfile = hasMeaningfulUserProfile(existingData);

    if (!hasExistingProfile) {
      const authDefaults = buildDefaultUserProfile({
        uid,
        email: auth.currentUser.email || '',
        displayName: auth.currentUser.displayName || '',
        photoURL: auth.currentUser.photoURL || '',
        ...overrides,
      });
      const firestoreProfile = await readFirestoreUserProfile(uid);
      if (
        !hasMeaningfulUserProfile(firestoreProfile)
        && !overrides.username
        && !overrides.displayName
        && !overrides.email
      ) {
        return null;
      }
      const fallbackSource = hasMeaningfulUserProfile(firestoreProfile)
        ? { ...authDefaults, ...firestoreProfile }
        : authDefaults;

      const defaultProfile = normalizeProfilePayload({
        ...fallbackSource,
        uid,
        id: fallbackSource.id || uid,
        email: fallbackSource.email || auth.currentUser.email || '',
        ...overrides,
      });

      const res = await putJson('/api/users', toUserApiPayload(defaultProfile));
      if (!res?.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
        throw new Error('User profile sync returned an invalid response.');
      }
      const savedProfile = normalizeUserProfile(res.data, uid);
      profileCacheRef = normalizeUserProfile({
        ...defaultProfile,
        ...savedProfile,
        ...(firestoreProfile?.username
          ? {
              username: firestoreProfile.username,
              usernameLower: firestoreProfile.usernameLower || firestoreProfile.username.trim().toLowerCase(),
            }
          : {}),
      }, uid);

      // Keep the primary mobile profile document in sync from first sign-in.
      // Previously a fresh account existed only in PostgreSQL, so Firestore
      // profile reads/listeners could report that the profile was missing.
      try {
        await setDoc(doc(db, COLLECTIONS.users, uid), {
          ...defaultProfile,
          uid,
          updatedAt: serverTimestamp(),
        }, { merge: true });
      } catch (firestoreError) {
        console.warn('Created server profile but could not seed Firestore profile:', firestoreError?.message || firestoreError);
      }

      return profileCacheRef;
    }

    const nextProfile = normalizeProfilePayload({ ...overrides });

    if (typeof nextProfile.username === 'string' && nextProfile.username.trim()) {
      nextProfile.usernameLower = nextProfile.username.trim().toLowerCase();
    }

    const mergedProfile = {
      ...existingData,
      ...nextProfile,
    };

    if (overrides.role === undefined && existingData?.role) {
      mergedProfile.role = existingData.role;
    }

    if (overrides.username === undefined && existingData?.username) {
      mergedProfile.username = existingData.username;
      mergedProfile.usernameLower = existingData.usernameLower;
    }

    const overrideKeys = Object.keys(overrides).filter(
      (key) => key !== 'provider' && overrides[key] !== undefined
    );
    const hasRealChanges = overrideKeys.some(
      (key) => JSON.stringify(existingData?.[key]) !== JSON.stringify(overrides[key])
    );

    if (hasRealChanges) {
      const res = await putJson('/api/users', toUserApiPayload(mergedProfile));
      if (!res?.data || typeof res.data !== 'object' || Array.isArray(res.data)) {
        throw new Error('User profile sync returned an invalid response.');
      }
      profileCacheRef = normalizeUserProfile({ ...mergedProfile, ...normalizeUserProfile(res.data, uid) }, uid);
      return profileCacheRef;
    }

    let firestoreProfile = null;
    try {
      firestoreProfile = await readFirestoreUserProfile(uid);
    } catch (error) {
      console.warn('Could not supplement the PostgreSQL profile from Firebase:', error?.message || error);
    }
    profileCacheRef = mergePostgresAndFirestoreProfiles(existingRow, existingData, firestoreProfile, uid);

    // If PostgreSQL is missing the username or key details that Firestore has,
    // automatically sync them to PostgreSQL in the background so the user never
    // has to manually open or edit their profile to fix it.
    if (
      profileCacheRef?.username &&
      (!existingData?.username || existingData?.username !== profileCacheRef.username)
    ) {
      const backgroundPayload = toUserApiPayload(profileCacheRef);
      if (backgroundPayload.date_of_birth && !isValidDateOfBirth(backgroundPayload.date_of_birth)) {
        console.warn('[FirestoreSync] Skipping invalid date of birth during automatic PostgreSQL sync.');
        delete backgroundPayload.date_of_birth;
      }
      putJson('/api/users', backgroundPayload).catch((syncErr) => {
        console.warn('[FirestoreSync] Automatic background sync to PostgreSQL failed:', syncErr?.message || syncErr);
      });
    }

    return profileCacheRef;
  } catch (error) {
    console.error('Failed to ensure user profile', error);
    return null;
  }
}

export async function fetchAnnouncements() {
  return orderedList(COLLECTIONS.announcements);
}

export async function fetchAnnouncementsPage({ pageSize = 20, cursor = null } = {}) {
  return orderedPage(COLLECTIONS.announcements, 'createdAt', 'desc', pageSize, cursor);
}

export async function fetchNotes(options = {}) {
  return orderedList(COLLECTIONS.notes, 'createdAt', 'desc', options.pageSize || 20);
}

export async function fetchNotesPage({ pageSize = 20, cursor = null } = {}) {
  return orderedPage(COLLECTIONS.notes, 'createdAt', 'desc', pageSize, cursor);
}

export async function fetchQuestions(options = {}) {
  const page = await fetchQuestionsPage({ pageSize: options.pageSize || 20 });
  return page.items;
}

export async function fetchQuestionsPage({ pageSize = 20, cursor = null } = {}) {
  if (cursor) return { items: [], cursor: null, hasMore: false };
  const data = await getJson(`/api/past-questions?limit=${encodeURIComponent(pageSize)}`);
  const items = Array.isArray(data?.items) ? data.items : [];
  return {
    items,
    cursor: null,
    hasMore: false,
  };
}

export async function fetchGroupsPage({ pageSize = 20, cursor = null } = {}) {
  const safePageSize = Math.max(1, Number(pageSize) || 20);
  const constraints = [orderBy('lastActivityAt', 'desc')];
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(safePageSize));

  const snapshot = await getDocs(query(collection(db, COLLECTIONS.groups), ...constraints));
  return {
    items: mapDocs(snapshot).filter((item) => item?.id),
    cursor: snapshot.docs[snapshot.docs.length - 1] || null,
    hasMore: snapshot.docs.length === safePageSize,
  };
}

export async function fetchGroups() {
  return (await fetchGroupsPage({ pageSize: 20 })).items;
}

export async function fetchGroupRecommendations(uid = auth.currentUser?.uid) {
  const groupsRef = collection(db, COLLECTIONS.groups);
  const [recentSnapshot, popularSnapshot, friendsSnapshot] = await Promise.all([
    getDocs(query(groupsRef, orderBy('lastActivityAt', 'desc'), limit(30))),
    getDocs(query(groupsRef, orderBy('memberCount', 'desc'), limit(30))),
    uid
      ? getDocs(query(collection(db, COLLECTIONS.friends), where('users', 'array-contains', uid), limit(40)))
      : Promise.resolve(null),
  ]);

  const groupsById = new Map();
  const popularGroupIds = new Set(popularSnapshot.docs.map((item) => item.id));
  for (const item of [...recentSnapshot.docs, ...popularSnapshot.docs]) {
    groupsById.set(item.id, {
      id: item.id,
      ...item.data(),
      isPopular: popularGroupIds.has(item.id),
    });
  }

  const friendIds = [...new Set(
    (friendsSnapshot?.docs || [])
      .flatMap((friendship) => friendship.data()?.users || [])
      .filter((friendId) => friendId && friendId !== uid)
  )].slice(0, 30);
  const friendMemberCounts = new Map();

  if (friendIds.length) {
    const memberships = await getDocs(query(
      collectionGroup(db, 'members'),
      where('uid', 'in', friendIds),
      limit(80)
    ));
    const friendGroupIds = new Set();

    for (const membership of memberships.docs) {
      const pathParts = membership.ref.path.split('/');
      if (pathParts.length !== 4 || pathParts[0] !== 'groups' || pathParts[2] !== 'members') continue;
      const groupId = pathParts[1];
      friendGroupIds.add(groupId);
      friendMemberCounts.set(groupId, (friendMemberCounts.get(groupId) || 0) + 1);
    }

    const missingGroupIds = [...friendGroupIds].filter((groupId) => !groupsById.has(groupId)).slice(0, 12);
    const friendGroups = await Promise.all(
      missingGroupIds.map((groupId) => getDoc(doc(db, COLLECTIONS.groups, groupId)))
    );
    for (const groupSnapshot of friendGroups) {
      if (groupSnapshot.exists()) {
        groupsById.set(groupSnapshot.id, { id: groupSnapshot.id, ...groupSnapshot.data() });
      }
    }
  }

  return [...groupsById.values()].map((group) => ({
    ...group,
    friendMemberCount: friendMemberCounts.get(group.id) || 0,
  }));
}

export async function fetchUserGroups(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  const snapshot = await getDocs(collection(db, 'users', uid, 'groups'));
  return mapDocs(snapshot);
}

export async function fetchStories() {
  const data = await getJson('/api/stories?page=1&limit=20');
  return data.items || [];
}

export async function fetchStoriesPage({ pageSize = 20, page = 1 } = {}) {
  const data = await getJson(`/api/stories?page=${page}&limit=${pageSize}`);
  return {
    items: data.items || [],
    page: data.page || page,
    hasMore: data.hasMore || false,
  };
}

export async function fetchHostels() {
  const data = await getJson('/api/hostels?page=1&limit=20');
  return data.items || [];
}

export async function fetchHostelsPage({ pageSize = 20, page = 1 } = {}) {
  const data = await getJson(`/api/hostels?page=${page}&limit=${pageSize}`);
  return {
    items: data.items || [],
    page: data.page || page,
    hasMore: data.hasMore || false,
  };
}

export async function fetchStudentListings() {
  const data = await getJson('/api/marketplace?page=1&limit=20');
  return data.items || [];
}

export async function fetchStudentListingsPage({ pageSize = 20, page = 1 } = {}) {
  const data = await getJson(`/api/marketplace?page=${page}&limit=${pageSize}`);
  return {
    items: data.items || [],
    page: data.page || page,
    hasMore: data.hasMore || false,
  };
}

export async function fetchMarketplaceListingsPage({
  pageSize = 20,
  page = 1,
  search = '',
  category = '',
  minPrice,
  maxPrice,
  sort = 'newest',
  sponsored,
} = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
  if (search) params.set('search', search);
  if (category && category !== 'all') params.set('category', category);
  if (minPrice !== undefined && minPrice !== null && minPrice !== '') params.set('minPrice', String(minPrice));
  if (maxPrice !== undefined && maxPrice !== null && maxPrice !== '') params.set('maxPrice', String(maxPrice));
  if (sort) params.set('sort', sort);
  if (sponsored) params.set('sponsored', sponsored);
  const data = await getJson(`/api/marketplace?${params.toString()}`);
  return {
    items: data.items || [],
    page: data.page || page,
    total: data.total || 0,
    hasMore: data.hasMore || false,
  };
}

export async function fetchMarketplaceReviews(listingId, { page = 1, pageSize = 10 } = {}) {
  if (!listingId) return { items: [], hasMore: false, total: 0, page };
  const data = await getJson(`/api/marketplace/${encodeURIComponent(listingId)}/reviews?page=${page}&limit=${pageSize}`);
  return {
    items: data.items || [],
    page: data.page || page,
    total: data.total || 0,
    hasMore: data.hasMore || false,
  };
}

export async function submitMarketplaceReview(listingId, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  return postJson(`/api/marketplace/${encodeURIComponent(listingId)}/reviews`, payload);
}

export async function updateMarketplaceReview(listingId, reviewId, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  return patchJson(`/api/marketplace/${encodeURIComponent(listingId)}/reviews/${encodeURIComponent(reviewId)}`, payload);
}

export async function deleteMarketplaceReview(listingId, reviewId) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  return deleteJson(`/api/marketplace/${encodeURIComponent(listingId)}/reviews/${encodeURIComponent(reviewId)}`);
}

export async function sponsorMarketplaceListing(listingId, payload = {}) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  return postJson(`/api/marketplace/${encodeURIComponent(listingId)}/sponsor`, payload);
}

export async function removeMarketplaceSponsorship(listingId) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  return deleteJson(`/api/marketplace/${encodeURIComponent(listingId)}/sponsor`);
}



export async function fetchGpaRecords(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  const snapshot = await getDocs(query(collection(db, 'GPARecords'), where('userId', '==', uid), orderBy('createdAt', 'desc')));
  return mapDocs(snapshot);
}

export async function fetchCgpaRecords(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  const snapshot = await getDocs(query(collection(db, 'cgpaTracker'), where('userId', '==', uid), orderBy('createdAt', 'desc')));
  return mapDocs(snapshot);
}

export async function fetchNotifications(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  const page = await fetchNotificationsPage({ uid });
  return page.items;
}

export async function fetchNotificationsPage({ uid = auth.currentUser?.uid, pageSize = 30, cursor = null } = {}) {
  if (!uid) return { items: [], cursor: null, hasMore: false };
  const apiCursor = cursor?.apiCursor || null;
  const firestoreCursor = cursor?.firestoreCursor || null;
  let apiDone = cursor?.apiDone === true;
  let firestoreDone = cursor?.firestoreDone === true;
  let apiItems = [];
  let apiHasMore = false;
  let firestoreSnapshot = null;

  if (!apiDone) {
    try {
      const params = new URLSearchParams({ pageSize: String(pageSize) });
      if (apiCursor) params.set('cursor', JSON.stringify(apiCursor));
      const response = await getJson(`/api/notifications?${params.toString()}`);
      apiItems = (response.items || []).map((item) => ({ ...item, notificationSource: 'api' }));
      apiHasMore = response.hasMore === true;
    } catch (error) {
      console.error('API notifications fetch failed, falling back to firebase', error);
      apiDone = true;
    }
  }

  if (!firestoreDone) {
    try {
      const cutoff = Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);
      const constraints = [
        where('createdAt', '>=', cutoff),
        orderBy('createdAt', 'desc'),
        orderBy(documentId(), 'desc'),
      ];
      if (firestoreCursor) constraints.push(startAfter(firestoreCursor));
      constraints.push(limit(pageSize));
      firestoreSnapshot = await getDocs(query(
        collection(db, COLLECTIONS.notifications, uid, 'items'),
        ...constraints
      ));
    } catch (error) {
      console.error('Firestore notifications fetch failed', error);
      firestoreDone = true;
    }
  }

  const firestoreItems = firestoreSnapshot
    ? firestoreSnapshot.docs.map((snapshot) => ({
        id: snapshot.id,
        ...snapshot.data(),
        notificationSource: 'firestore',
        notificationCursor: snapshot,
      }))
    : [];
  const combined = [...apiItems, ...firestoreItems].sort((left, right) => {
    const leftDate = typeof left.createdAt === 'string' ? new Date(left.createdAt) : left.createdAt?.toDate?.();
    const rightDate = typeof right.createdAt === 'string' ? new Date(right.createdAt) : right.createdAt?.toDate?.();
    const dateDifference = (rightDate?.getTime?.() || 0) - (leftDate?.getTime?.() || 0);
    if (dateDifference) return dateDifference;
    if (left.notificationSource === right.notificationSource && left.notificationSource === 'api') {
      const leftId = BigInt(left.id);
      const rightId = BigInt(right.id);
      return rightId > leftId ? 1 : rightId < leftId ? -1 : 0;
    }
    return right.id.localeCompare(left.id);
  });
  const pageItems = combined.slice(0, pageSize);
  const apiPageItems = pageItems.filter((item) => item.notificationSource === 'api');
  const firestorePageItems = pageItems.filter((item) => item.notificationSource === 'firestore');
  const lastApiItem = apiPageItems[apiPageItems.length - 1];
  const lastFirestoreItem = firestorePageItems[firestorePageItems.length - 1];
  const nextApiCursor = lastApiItem
    ? { createdAt: lastApiItem.createdAt, id: lastApiItem.id }
    : apiCursor;
  const nextFirestoreCursor = lastFirestoreItem?.notificationCursor || firestoreCursor;

  apiDone = apiDone || (!apiHasMore && apiItems.length === apiPageItems.length);
  firestoreDone = firestoreDone || (
    (!firestoreSnapshot || firestoreSnapshot.docs.length < pageSize) &&
    firestoreItems.length === firestorePageItems.length
  );

  return {
    items: pageItems.map(({ notificationSource, notificationCursor, ...item }) => item),
    cursor: apiDone && firestoreDone
      ? null
      : {
          apiCursor: nextApiCursor,
          firestoreCursor: nextFirestoreCursor,
          apiDone,
          firestoreDone,
        },
    hasMore: !apiDone || !firestoreDone,
  };
}

const groupIdFromNotification = (notification = {}) => {
  const directId = notification.groupId || notification.group_id || notification.data?.groupId || notification.data?.group_id;
  if (directId) return String(directId);
  const match = String(notification.url || notification.data?.url || '').match(/^\/community\/([^/?#]+)/);
  return match?.[1] || '';
};

// Group-message notifications are the durable unread source used by the Groups
// screen and its tab badge. Keeping the per-group breakdown lets people jump
// straight to the conversations that still need their attention.
export function listenUnreadGroupMessages(uid = auth.currentUser?.uid, callback) {
  if (!uid || typeof callback !== 'function') return () => {};

  const notificationsRef = collection(db, COLLECTIONS.notifications, uid, 'items');
  const unreadQuery = query(notificationsRef, where('read', '==', false));

  return onSnapshot(
    unreadQuery,
    (snapshot) => {
      const byGroupId = {};
      snapshot.docs.forEach((notification) => {
        const data = notification.data() || {};
        if (data.type !== 'group_message') return;
        const groupId = groupIdFromNotification(data);
        if (groupId) byGroupId[groupId] = (byGroupId[groupId] || 0) + 1;
      });
      callback({ total: Object.values(byGroupId).reduce((sum, count) => sum + count, 0), byGroupId });
    },
    (error) => {
      console.error('Unable to listen for unread group messages', error);
      callback({ total: 0, byGroupId: {} });
    }
  );
}

export async function markGroupMessageNotificationsRead(groupId, uid = auth.currentUser?.uid) {
  if (!groupId || !uid) return;

  const notificationsRef = collection(db, COLLECTIONS.notifications, uid, 'items');
  const snapshot = await getDocs(query(notificationsRef, where('read', '==', false)));
  const matching = snapshot.docs.filter((notification) => {
    const data = notification.data() || {};
    return data.type === 'group_message' && groupIdFromNotification(data) === String(groupId);
  });

  for (let index = 0; index < matching.length; index += 450) {
    const batch = writeBatch(db);
    matching.slice(index, index + 450).forEach((notification) => {
      batch.update(notification.ref, { read: true, readAt: serverTimestamp() });
    });
    await batch.commit();
  }
}

export function listenUnreadGroupMessageCount(uid = auth.currentUser?.uid, callback) {
  if (!uid || typeof callback !== 'function') return () => {};
  return listenUnreadGroupMessages(uid, ({ total }) => callback(total));
}

export async function fetchConversations(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  const snapshot = await getDocs(query(collection(db, COLLECTIONS.conversations), where('memberIds', 'array-contains', uid)));
  return mapDocs(snapshot)
    .filter((item) => {
      const deletedAt = item.deletedFor?.[uid]?.toDate?.()?.getTime?.() || 0;
      const updatedAt = item.updatedAt?.toDate?.()?.getTime?.() || 0;
      return !deletedAt || updatedAt > deletedAt;
    })
    .sort((left, right) => {
      const leftTime = left.updatedAt?.toDate?.()?.getTime?.() || 0;
      const rightTime = right.updatedAt?.toDate?.()?.getTime?.() || 0;
      return rightTime - leftTime;
    });
}

export function listenUnreadConversationCount(uid = auth.currentUser?.uid, callback) {
  if (!uid || typeof callback !== 'function') return () => {};

  const conversationsQuery = query(
    collection(db, COLLECTIONS.conversations),
    where('memberIds', 'array-contains', uid)
  );

  return onSnapshot(
    conversationsQuery,
    (snapshot) => {
      const count = snapshot.docs.reduce((total, conversation) => {
        const unread = Number(conversation.data()?.unread?.[uid] || 0);
        return total + (Number.isFinite(unread) && unread > 0 ? unread : 0);
      }, 0);
      callback(count);
    },
    (error) => {
      console.error('Unable to listen for unread conversations', error);
      callback(0);
    }
  );
}

export async function fetchConversationMessages(conversationId) {
  if (!conversationId) return [];
  const snapshot = await getDocs(query(collection(db, COLLECTIONS.conversations, conversationId, 'messages'), orderBy('createdAt', 'asc')));
  return mapDocs(snapshot);
}

export async function markNotificationRead(id, uid = auth.currentUser?.uid) {
  if (!id) return;

  const resolvedUid = uid || auth.currentUser?.uid;
  if (!resolvedUid) return;

  try {
    await postJson(`/api/notifications/${id}/read`, {});
  } catch (error) {
    console.error('API markNotificationRead failed, falling back to firebase', error);
    await setDoc(doc(db, COLLECTIONS.notifications, resolvedUid, 'items', id), { read: true }, { merge: true });
  }
}

export async function deleteNotification(id, uid = auth.currentUser?.uid) {
  if (!id) return;

  const resolvedUid = uid || auth.currentUser?.uid;
  if (!resolvedUid) return;

  try {
    await deleteJson(`/api/notifications/${encodeURIComponent(id)}`);
  } catch (error) {
    console.error('API deleteNotification failed, falling back to firebase', error);
    await deleteDoc(doc(db, COLLECTIONS.notifications, resolvedUid, 'items', id));
  }
}

export async function fetchBookmarks(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  try {
    const res = await getJson('/api/users/bookmarks');
    return res.data || [];
  } catch (error) {
    console.error('Error fetching bookmarks:', error);
    return [];
  }
}

export async function saveBookmark(item) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const res = await postJson('/api/users/bookmarks', { 
    item_id: item.id || item.item_id, 
    item_type: item.type || item.item_type || 'unknown' 
  });
  return res.data?.id;
}

export async function deleteBookmark(id) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await deleteJson(`/api/users/bookmarks/${encodeURIComponent(id)}`);
}

export async function fetchUserActivity(uid = auth.currentUser?.uid) {
  if (!uid) return [];
  try {
    const res = await getJson('/api/users/activity');
    return res.data || [];
  } catch (error) {
    console.error('Error fetching activity:', error);
    return [];
  }
}

const dailyStreakWriteCache = new Map();

export async function addUserActivity(payload) {
  // User activity writes are intentionally disabled to stop unnecessary Firestore reads/writes.
  // This keeps the API available without generating document churn on every app open.
  return null;
}

export async function notifyInactiveUsers() {
  console.log('Inactive-user notification job should run on a backend cron, not client side.');
  return { sent: 0, recipients: 0 };
}

export async function countUserUploads(collectionName, uid = auth.currentUser?.uid, field = 'userId') {
  if (!uid) return 0;
  if (collectionName === COLLECTIONS.hostels || collectionName === 'hostels') {
    const data = await getJson(`/api/hostels?userId=${encodeURIComponent(uid)}&limit=1`);
    return data.total ?? data.items?.length ?? 0;
  }
  if (collectionName === COLLECTIONS.studentMarketplace || collectionName === 'studentMarketplace') {
    const data = await getJson(`/api/marketplace?userId=${encodeURIComponent(uid)}&limit=1`);
    return data.total ?? data.items?.length ?? 0;
  }
  if (collectionName === COLLECTIONS.stories || collectionName === 'stories') {
    const data = await getJson(`/api/stories?authorId=${encodeURIComponent(uid)}&limit=1`);
    return data.total ?? data.items?.length ?? 0;
  }
  const snapshot = await getDocs(query(collection(db, collectionName), where(field, '==', uid)));
  return snapshot.size;
}

export async function fetchUserDocuments(collectionName, uid = auth.currentUser?.uid, field = 'userId') {
  if (!uid) return [];
  if (collectionName === COLLECTIONS.hostels || collectionName === 'hostels') {
    const data = await getJson(`/api/hostels?userId=${encodeURIComponent(uid)}&limit=100`);
    return data.items || [];
  }
  if (collectionName === COLLECTIONS.studentMarketplace || collectionName === 'studentMarketplace') {
    const data = await getJson(`/api/marketplace?userId=${encodeURIComponent(uid)}&limit=100`);
    return data.items || [];
  }
  if (collectionName === COLLECTIONS.stories || collectionName === 'stories') {
    const data = await getJson(`/api/stories?authorId=${encodeURIComponent(uid)}&limit=100`);
    return data.items || [];
  }
  const snapshot = await getDocs(query(collection(db, collectionName), where(field, '==', uid)));
  return mapDocs(snapshot).sort((left, right) => {
    const leftTime =
      left.updatedAt?.toDate?.()?.getTime?.() ||
      left.createdAt?.toDate?.()?.getTime?.() ||
      0;
    const rightTime =
      right.updatedAt?.toDate?.()?.getTime?.() ||
      right.createdAt?.toDate?.()?.getTime?.() ||
      0;
    return rightTime - leftTime;
  });
}

export async function createAnnouncement(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const ref = await addDoc(collection(db, COLLECTIONS.announcements), {
    ...payload,
    title: payload.title || '',
    body: payload.body || payload.description || '',
    description: payload.description || payload.body || '',
    authorId: auth.currentUser.uid,
    authorName: payload.authorName || auth.currentUser.displayName || 'Admin',
    priority: payload.priority || 'normal',
    targetAudience: payload.targetAudience || 'all',
    published: true,
    pinned: payload.pinned || false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return { id: ref.id };
}

export async function createNote(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const ref = await addDoc(collection(db, COLLECTIONS.notes), {
    ...payload,
    fileUrl: payload.fileUrl || payload.downloadUrl || payload.url || '',
    downloadUrl: payload.downloadUrl || payload.fileUrl || payload.url || '',
    previewUrl: payload.previewUrl || payload.fileUrl || payload.url || '',
    fileName: payload.fileName || payload.name || payload.title || 'document.pdf',
    fileSize: payload.fileSize || payload.size || 0,
    compressedSize: payload.compressedSize || 0,
    cloudinaryPublicId: payload.cloudinaryPublicId || '',
    cloudinaryResourceType: payload.cloudinaryResourceType || 'image',
    fileAsset: payload.fileAsset || null,
    ownerId: auth.currentUser.uid,
    uploadedBy: auth.currentUser.uid,
    createdAt: serverTimestamp(),
  });
  return { id: ref.id };
}

export async function createQuestion(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const result = await postJson('/api/past-questions', {
    ...payload,
    ownerId: auth.currentUser.uid,
    userId: auth.currentUser.uid,
    createdBy: auth.currentUser.uid,
  });
  return { id: result.item?.id || result.item?.firestoreId };
}

export async function updateNote(id, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const ref = doc(db, COLLECTIONS.notes, id);
  const snapshot = await getDoc(ref);
  if (!snapshot.exists()) throw new Error('Note not found');
  const data = snapshot.data();
  const isAdmin = await currentUserIsResourceAdmin();
  if (!isAdmin && !ownsResource(data, auth.currentUser.uid)) {
    throw new Error('You can only edit notes you uploaded.');
  }
  await updateDoc(ref, {
    ...sanitizeResourceUpdate(payload),
    updatedAt: serverTimestamp(),
  });
}

export async function updateQuestion(id, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  if (!(await currentUserIsResourceAdmin())) throw new Error('Only admins can edit past questions.');
  await updateDoc(doc(db, COLLECTIONS.questions, id), {
    ...sanitizeResourceUpdate(payload),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteNote(id) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const { deleteMediaDocument } = await import('../../../services/mediaCleanup');
  await deleteMediaDocument('notes', id);
}

export async function deleteQuestion(id) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const { deleteMediaDocument } = await import('../../../services/mediaCleanup');
  await deleteMediaDocument('questions', id);
}

export async function createGroup(payload = {}) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');

  const form = payload.form || payload;
  const name = String(form.name || form.title || '').trim();
  const description = String(form.description || form.summary || '').trim();
  const ownerId = auth.currentUser.uid;
  const now = serverTimestamp();

  const ref = await addDoc(collection(db, COLLECTIONS.groups), {
    name,
    nameLower: name.toLowerCase(),
    description,
    category: form.category || 'Academics',
    privacy: form.privacy || 'public',
    allowMemberMessages: form.allowMemberMessages !== false,
    allowMemberInvites: form.allowMemberInvites !== false,
    requireApproval: form.requireApproval !== false,
    welcomeMessage: String(form.welcomeMessage || '').trim(),
    rules: form.rules || '',
    coverUrl: form.coverUrl || form.cover?.url || '',
    avatarUrl: form.avatarUrl || form.avatar?.url || '',
    photoURL: form.photoURL || form.avatarUrl || form.avatar?.url || '',
    coverAsset: form.coverAsset || form.cover?.asset || null,
    avatarAsset: form.avatarAsset || form.avatar?.asset || null,
    ownerId,
    adminIds: [ownerId],
    moderatorIds: [],
    members: [ownerId],
    memberCount: 1,
    postCount: 0,
    mediaCount: 0,
    fileCount: 0,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
  });

  const ownerSummary = {
    uid: ownerId,
    name: auth.currentUser.displayName || auth.currentUser.email || 'Student',
    email: auth.currentUser.email || '',
    avatar: auth.currentUser.photoURL || '',
    role: 'owner',
    joinedAt: now,
  };

  await Promise.all([
    setDoc(doc(db, COLLECTIONS.groups, ref.id, 'members', ownerId), ownerSummary),
    setDoc(doc(db, 'users', ownerId, 'groups', ref.id), {
      groupId: ref.id,
      name,
      role: 'owner',
      joinedAt: now,
    })
  ]);

  sendAppNotification({
    userIds: [ownerId],
    title: 'Group created',
    body: `${name} is ready.`,
    type: 'group_created',
    category: 'Group',
    url: '/groups',
    data: { groupId: ref.id }
  }).catch(() => {});

  return { id: ref.id };
}

export async function createHostelListing(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const created = await postJson('/api/hostels', {
    ...payload,
  });
  return { id: created.id };
}

export async function createStudentListing(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const created = await postJson('/api/marketplace', {
    ...payload,
  });
  return { id: created.id };
}

export async function updateHostelListing(id, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await putJson(`/api/hostels/${encodeURIComponent(id)}`, payload);
}

export async function updateStudentListing(id, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await putJson(`/api/marketplace/${encodeURIComponent(id)}`, payload);
}

export async function createTutorialListing(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const ref = await addDoc(collection(db, COLLECTIONS.tutorials), {
    ...payload,
    userId: auth.currentUser.uid,
    ownerId: auth.currentUser.uid,
    createdAt: serverTimestamp(),
  });
  return { id: ref.id };
}

export async function fetchRecord(collectionName, id) {
  try {
    if (collectionName === COLLECTIONS.hostels || collectionName === 'hostels') {
      return getJson(`/api/hostels/${encodeURIComponent(id)}`);
    }
    if (collectionName === COLLECTIONS.studentMarketplace || collectionName === 'studentMarketplace') {
      return getJson(`/api/marketplace/${encodeURIComponent(id)}`);
    }
    if (collectionName === COLLECTIONS.stories || collectionName === 'stories') {
      return getJson(`/api/stories/${encodeURIComponent(id)}`);
    }
    const snapshot = await getDoc(doc(db, collectionName, id));
    if (snapshot.exists()) {
      return { id: snapshot.id, ...snapshot.data() };
    }
  } catch (error) {
    console.warn('Unable to fetch record from Firestore, using local fallback:', error);
  }

  return null;
}

// Detail screens need to preserve REST errors instead of turning every API
// failure into an ambiguous "Item not found" state.
export async function fetchDetailRecord(type, id) {
  if (!type || !id) return null;

  if (type === 'hostel') return getJson(`/api/hostels/${encodeURIComponent(id)}`);
  if (type === 'listing') return getJson(`/api/marketplace/${encodeURIComponent(id)}`);
  if (type === 'story') return getJson(`/api/stories/${encodeURIComponent(id)}`);
  if (type === 'question') {
    const response = await getJson(`/api/past-questions/${encodeURIComponent(id)}`);
    return response?.item || null;
  }

  const collectionName = collectionMapForType[type] || type;
  const snapshot = await getDoc(doc(db, collectionName, id));
  return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

export function groupPaths(groupId) {
  return {
    members: groupSubcollections.members(groupId),
    joinRequests: groupSubcollections.joinRequests(groupId),
    posts: groupSubcollections.posts(groupId),
    messages: groupSubcollections.messages(groupId),
  };
}

export function conversationPaths(conversationId) {
  return {
    messages: conversationSubcollections.messages(conversationId),
  };
}

export async function createStory(payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  // Get author info from profile
  const userSnap = await getDoc(doc(db, COLLECTIONS.users, auth.currentUser.uid));
  const userData = userSnap.exists() ? userSnap.data() : {};
  const authorName = userData?.username || auth.currentUser.displayName || 'A student';
  const authorAvatar = userData?.photo || auth.currentUser.photoURL || '';

  const created = await postJson('/api/stories', {
    ...payload,
    authorId: auth.currentUser.uid,
    authorName,
    authorAvatar,
    views: 0,
    likes: 0,
    likedBy: {},
    bookmarks: 0,
    chaptersCount: 0,
    commentCount: 0,
  });

  if (payload.status === 'published') {
    try {
      await sendAppNotification({
        userIds: [auth.currentUser.uid],
        title: 'Story published',
        body: `${authorName} published a new story.`,
        type: 'story_published',
        category: 'Story',
        url: '/stories',
      });
    } catch (notificationError) {
      console.log('Story publish notification failed:', notificationError);
    }
  }

  return { id: created.id };
}

export async function updateStory(id, payload) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await putJson(`/api/stories/${encodeURIComponent(id)}`, payload);
}

/**
 * Toggle like on a story. Returns the new like count.
 */
export async function toggleStoryLike(storyId) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  return postJson(`/api/stories/${encodeURIComponent(storyId)}/like`, {});
}

/**
 * Add a comment to a story
 */
export async function addStoryComment(storyId, text) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  if (!text?.trim()) throw new Error('Comment cannot be empty');

  // Get commenter info
  const userSnap = await getDoc(doc(db, COLLECTIONS.users, auth.currentUser.uid));
  const userData = userSnap.exists() ? userSnap.data() : {};
  const commenterName = userData?.username || auth.currentUser.displayName || 'Anonymous';
  const commenterAvatar = userData?.photo || auth.currentUser.photoURL || '';

  const comment = await postJson(`/api/stories/${encodeURIComponent(storyId)}/comments`, {
    text: text.trim(),
    authorId: auth.currentUser.uid,
    authorName: commenterName,
    authorAvatar: commenterAvatar,
  });
  return { id: comment.id };
}

/**
 * Fetch comments for a story, ordered by newest first
 */
export async function fetchStoryComments(storyId) {
  return getJson(`/api/stories/${encodeURIComponent(storyId)}/comments`);
}

/**
 * Increment view count on a story
 */
export async function incrementStoryView(storyId) {
  try {
    await postJson(`/api/stories/${encodeURIComponent(storyId)}/views`, {});
  } catch (error) {
    console.log('Failed to increment story view:', error?.message);
  }
}

export async function deleteHostelListing(id) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await deleteJson(`/api/hostels/${encodeURIComponent(id)}`);
}

export async function deleteStudentListing(id) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await deleteJson(`/api/marketplace/${encodeURIComponent(id)}`);
}

export async function deleteStory(id) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await deleteJson(`/api/stories/${encodeURIComponent(id)}`);
}

export async function createFormulaBookmark(payload) {
  return saveBookmark(payload);
}

export async function blockUser(uid) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await setDoc(doc(db, COLLECTIONS.users, uid), { blocked: true, blockedAt: serverTimestamp() }, { merge: true });
}

export async function unblockUser(uid) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  await setDoc(doc(db, COLLECTIONS.users, uid), { blocked: false, unblockedAt: serverTimestamp() }, { merge: true });
}

/**
 * Record daily streak activity for the current user.
 */
export async function recordDailyStreak() {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');

  const userId = auth.currentUser.uid;
  const todayKey = new Date().toISOString().slice(0, 10);
  const cacheKey = `${userId}:${todayKey}`;
  if (dailyStreakWriteCache.has(cacheKey)) {
    return fetchDailyStreak();
  }

  const response = await postJson('/api/streak/check-in', {});
  const result = response.data || {};
  dailyStreakWriteCache.set(cacheKey, result.streakCount || 0);
  return { ...result, todayKey };
}

/**
 * Fetch the current user's daily streak data.
 */
export async function fetchDailyStreak() {
  if (!auth.currentUser?.uid) return { streakCount: 0, streakDates: [], lastActiveDate: '' };

  const response = await getJson('/api/streak');
  return response.data || { streakCount: 0, streakDates: [], lastActiveDate: '' };
}

export async function fetchStreakRewards() {
  if (!auth.currentUser?.uid) return { rewards: [], history: [] };
  const response = await getJson('/api/streak/rewards');
  return response.data || { rewards: [], history: [] };
}

export async function fetchStreakMilestones() {
  if (!auth.currentUser?.uid) return [];
  const response = await getJson('/api/streak/milestones');
  return response.data || [];
}

export async function spinStreakReward(rewardId, idempotencyKey) {
  if (!auth.currentUser?.uid) throw new Error('No authenticated user');
  const response = await postJson(`/api/streak/rewards/${encodeURIComponent(rewardId)}/spin`, { idempotencyKey });
  return response.data;
}
