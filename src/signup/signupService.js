import {
  collection,
  query,
  where,
  getDocs,
  doc,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';
import * as FileSystem from 'expo-file-system/legacy';
import {
  createUserWithEmailAndPassword,
  deleteUser,
  sendEmailVerification,
  updateProfile as updateFirebaseAuthProfile,
} from 'firebase/auth';
import { auth, db } from '../../firebase/config';
import { deleteProfileMedia, putJson, uploadFeatureMedia } from '../shared/services/backend';
import { savePendingReferralCode, submitPendingReferralAttribution } from '../shared/services/referrals';
import { requestBrandedVerificationEmail } from '../shared/services/verification';

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const CLOUDINARY_HOST_PATTERN = /cloudinary\.com/i;

const hasLegacyCloudinaryUrl = (value) => typeof value === 'string' && CLOUDINARY_HOST_PATTERN.test(value.trim());

const normalizeProfilePhotoField = ({ photoURL, photoAsset, uploadedPhoto } = {}) => {
  const uploadedUrl = uploadedPhoto?.url || uploadedPhoto?.secure_url || '';
  if (uploadedUrl) {
    return {
      url: uploadedUrl,
      asset: uploadedPhoto?.asset || uploadedPhoto || null,
    };
  }

  const legacyCloudinary = hasLegacyCloudinaryUrl(photoURL) || hasLegacyCloudinaryUrl(photoAsset?.url) || hasLegacyCloudinaryUrl(photoAsset?.secure_url);
  if (legacyCloudinary) {
    return { url: '', asset: null };
  }

  return {
    url: photoURL || '',
    asset: photoAsset || null,
  };
};

export async function checkUsernameAvailability(username) {
  if (!username || username.trim().length < 3) {
    return { available: false, error: 'Username must be at least 3 characters.' };
  }

  // Firestore user reads require authentication. The authoritative check is
  // repeated after account creation, when the new user is signed in.
  if (!auth.currentUser) {
    return { available: true, skipped: true };
  }

  const normalized = username.trim().toLowerCase();
  const usersRef = collection(db, 'users');
  const q = query(usersRef, where('usernameLower', '==', normalized));
  const snapshot = await getDocs(q);

  if (!snapshot.empty) {
    return { available: false, error: 'Username is already taken.' };
  }

  return { available: true };
}

export async function uploadProfilePicture(uri) {
  if (!uri) return '';

  const fileInfo = await FileSystem.getInfoAsync(uri);
  if (!fileInfo.exists || !fileInfo.size) {
    throw new Error('This image could not be read. Please try another file.');
  }

  if (fileInfo.size > MAX_IMAGE_BYTES) {
    throw new Error('Image is too large. Please upload an image smaller than 30MB.');
  }

  const extension = String(uri).toLowerCase().endsWith('.png') ? 'png' : 'jpg';
  const mimeType = extension === 'png' ? 'image/png' : 'image/jpeg';
  const uploaded = await uploadFeatureMedia(
    { uri, name: `profile-${Date.now()}.${extension}`, type: mimeType, mimeType, size: fileInfo.size },
    { feature: 'profile', resourceType: 'image' }
  );

  const secureUrl = uploaded?.secure_url || uploaded?.url || '';
  if (!secureUrl) {
    throw new Error('The image upload did not return a valid URL. Please try again.');
  }

  return {
    url: secureUrl,
    asset: {
      url: secureUrl,
      publicId: uploaded?.publicId || uploaded?.key || '',
      resourceType: uploaded?.resourceType || 'image',
      storageProvider: 'r2',
    },
  };
}

export async function createCompleteAccount(formData) {
  const {
    firstName,
    lastName,
    username,
    email,
    password,
    photoURL,
    photoAsset,
    photoURI,
    universityId,
    universityName,
    departmentId,
    departmentName,
    faculty,
    level,
    studentType,
    bio,
    interests,
    gender,
    dateOfBirth,
    referralCode,
  } = formData;

  if (referralCode) await savePendingReferralCode(referralCode);

  // Step 1: Create Firebase Auth account
  const credential = await createUserWithEmailAndPassword(auth, email, password);
  const displayName = `${firstName} ${lastName}`.trim();

  // Send verification email immediately upon account creation
  try {
    await requestBrandedVerificationEmail(credential.user);
    console.log('[Signup] Verification email sent to:', email);
  } catch (verifyError) {
    console.warn('[Signup] Could not send initial verification email:', verifyError?.message);
  }

  const usernameResult = await checkUsernameAvailability(username);
  if (!usernameResult.available) {
    await deleteUser(credential.user).catch(() => {});
    const error = new Error(usernameResult.error || 'Username is already taken.');
    error.code = 'auth/username-already-in-use';
    throw error;
  }

  let uploadedPhoto = null;
  try {
    if (photoURI) uploadedPhoto = await uploadProfilePicture(photoURI);
    const resolvedPhoto = normalizeProfilePhotoField({ photoURL, photoAsset, uploadedPhoto });
    const resolvedPhotoURL = resolvedPhoto.url || '';
    const resolvedPhotoAsset = resolvedPhoto.asset || null;

    await updateFirebaseAuthProfile(credential.user, {
      displayName,
      photoURL: resolvedPhotoURL || null,
    });

    // Step 2: Save complete profile in Firestore
    const userRef = doc(db, 'users', credential.user.uid);
    const userDocument = {
      uid: credential.user.uid,
      firstName: firstName || '',
      lastName: lastName || '',
      displayName,
      username: username.trim(),
      usernameLower: username.trim().toLowerCase(),
      email: email.trim().toLowerCase(),
      premium: false,
      photoURL: resolvedPhotoURL,
      photo: resolvedPhotoURL,
      photoThumb: resolvedPhotoURL,
      photoAsset: resolvedPhotoAsset,
      universityId: universityId || '',
      universityName: universityName || '',
      schoolId: universityId || '',
      school: universityName || '',
      departmentId: departmentId || '',
      departmentName: departmentName || '',
      department: departmentName || '',
      faculty: faculty || '',
      level: level || '',
      studentType: studentType || '',
      bio: bio || '',
      interests: interests || [],
      gender: gender || '',
      dateOfBirth: dateOfBirth || '',
      points: 0,
      xp: 0,
      currentStreak: 0,
      highestStreak: 0,
      questionsAnswered: 0,
      accuracy: 0,
      badges: [],
      role: studentType || 'university',
      provider: 'email',
      createdAt: serverTimestamp(),
    };

    await setDoc(userRef, userDocument, { merge: true });

    try {
      await putJson('/api/users', {
        display_name: displayName,
        username: username.trim(),
        email: email.trim().toLowerCase(),
        university: universityName || '',
        department: departmentName || '',
        level: level || '',
        avatar: resolvedPhotoURL,
        photo_asset: resolvedPhotoAsset,
        bio: bio || '',
        gender: gender || '',
        date_of_birth: dateOfBirth || '',
      });
    } catch (error) {
      console.warn(
        '[Signup] Firebase profile was created, but PostgreSQL profile sync failed. A later authenticated profile refresh can retry from the saved Firebase profile:',
        { status: error?.status || null, message: error?.message || String(error) }
      );
    }

    try {
      await submitPendingReferralAttribution();
    } catch (error) {
      console.warn('[Signup] Referral attribution will be retried after sign-in:', error?.message || error);
    }

    return credential;
  } catch (error) {
    if (uploadedPhoto?.asset?.publicId) {
      await deleteProfileMedia(uploadedPhoto.asset.publicId).catch((cleanupError) => {
        console.warn('[Signup] Failed to clean up an unsaved R2 profile photo.', cleanupError);
      });
    }
    await deleteUser(credential.user).catch((cleanupError) => {
      console.error('[Signup] Failed to remove the incomplete Firebase account.', cleanupError);
    });
    throw error;
  }
}
