import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Updates from 'expo-updates';

const LAST_CHECK_KEY = '@unihelp/ota-last-check-at';
const LAST_LAUNCHED_UPDATE_KEY = '@unihelp/ota-last-launched-update-id';
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

let checkPromise = null;

export const UPDATE_STATUS = Object.freeze({
  IDLE: 'idle',
  CHECKING: 'checking',
  AVAILABLE: 'update-available',
  DOWNLOADING: 'downloading',
  DOWNLOADED: 'download-completed',
  APPLIED: 'update-applied',
  CURRENT: 'no-update-available',
  FAILED: 'update-failed',
});

function isUpdatesRuntimeAvailable() {
  // Expo Go and development clients do not support the production update
  // service APIs. A release build is the only place OTA checks are useful.
  return !__DEV__ && Boolean(Updates.isEnabled);
}

export async function getLaunchUpdateInfo() {
  if (!isUpdatesRuntimeAvailable() || !Updates.updateId) {
    return { applied: false, updateId: Updates.updateId || null };
  }

  const updateId = String(Updates.updateId).toLowerCase();
  const previousUpdateId = await AsyncStorage.getItem(LAST_LAUNCHED_UPDATE_KEY);
  await AsyncStorage.setItem(LAST_LAUNCHED_UPDATE_KEY, updateId);

  return {
    applied: Boolean(previousUpdateId && previousUpdateId !== updateId),
    updateId,
  };
}

export async function checkForUpdates({ force = false, onStatus } = {}) {
  if (!isUpdatesRuntimeAvailable()) {
    return { status: UPDATE_STATUS.CURRENT, skipped: true };
  }

  if (checkPromise) return checkPromise;

  checkPromise = (async () => {
    try {
      onStatus?.(UPDATE_STATUS.CHECKING);
      const lastCheckAt = Number(await AsyncStorage.getItem(LAST_CHECK_KEY)) || 0;
      if (!force && Date.now() - lastCheckAt < CHECK_INTERVAL_MS) {
        return { status: UPDATE_STATUS.CURRENT, skipped: true, throttled: true };
      }

      // Record attempts as well as successful checks so an unavailable or
      // intermittent service cannot cause a request on every app launch.
      await AsyncStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
      const result = await Updates.checkForUpdateAsync();

      if (!result.isAvailable) {
        onStatus?.(UPDATE_STATUS.CURRENT);
        return { status: UPDATE_STATUS.CURRENT, update: result };
      }

      onStatus?.(UPDATE_STATUS.AVAILABLE);
      onStatus?.(UPDATE_STATUS.DOWNLOADING);
      const update = await Updates.fetchUpdateAsync();
      onStatus?.(UPDATE_STATUS.DOWNLOADED);
      return {
        status: UPDATE_STATUS.DOWNLOADED,
        update,
        // The update is intentionally left pending. Expo will select it on a
        // subsequent cold launch, so this function never interrupts the user.
        activation: 'next-launch',
      };
    } catch (error) {
      onStatus?.(UPDATE_STATUS.FAILED);
      return {
        status: UPDATE_STATUS.FAILED,
        error,
      };
    } finally {
      checkPromise = null;
    }
  })();

  return checkPromise;
}

export function getUpdateErrorMessage(error) {
  return error?.message || 'The update service is temporarily unavailable.';
}
