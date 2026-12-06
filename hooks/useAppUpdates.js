import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  checkForUpdates,
  getLaunchUpdateInfo,
  getUpdateErrorMessage,
  UPDATE_STATUS,
} from '../services/updateService';

export function useAppUpdates() {
  const [status, setStatus] = useState(UPDATE_STATUS.IDLE);
  const [error, setError] = useState(null);
  const [updateApplied, setUpdateApplied] = useState(false);
  const noticeTimer = useRef(null);

  const check = useCallback(async (options) => {
    setStatus(UPDATE_STATUS.CHECKING);
    setError(null);
    const result = await checkForUpdates({
      ...options,
      onStatus: setStatus,
    });
    setStatus(result.status);
    if (result.error) setError(getUpdateErrorMessage(result.error));
    return result;
  }, []);

  useEffect(() => {
    let mounted = true;
    const startupTimer = setTimeout(() => {
      if (mounted) check().catch(() => {});
    }, 0);

    getLaunchUpdateInfo()
      .then((result) => {
        if (mounted && result.applied) {
          setStatus(UPDATE_STATUS.APPLIED);
          setUpdateApplied(true);
          noticeTimer.current = setTimeout(() => setUpdateApplied(false), 7000);
        }
      })
      .catch(() => {});

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') check().catch(() => {});
    });

    return () => {
      mounted = false;
      clearTimeout(startupTimer);
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      subscription.remove();
    };
  }, [check]);

  return {
    status,
    error,
    updateApplied,
    checkForUpdates: check,
  };
}
