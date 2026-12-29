import { auth } from '../../../firebase/config';
import { getApiUrl } from './backend';
export async function requestBrandedVerificationEmail(user = auth.currentUser) {
  if (!user) throw new Error('Please sign in again.');
  const response = await fetch(`${getApiUrl()}/api/verification/send`, { method: 'POST', headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Unable to send verification email.');
    error.status = response.status;
    throw error;
  }
  return data;
}
