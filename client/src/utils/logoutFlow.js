// client/src/utils/logoutFlow.js
import useAuthStore from '../stores/authStore';
import { isOnline } from '../stores/onlineStore';

/**
 * Logging out removes the trips saved on this device. Online that is
 * harmless (sign in, save again). Offline it cannot be undone until there is
 * a connection, so ask first.
 *
 * @param {Function} t i18n translate function
 * @returns {boolean} whether to go ahead with the logout
 */
export const confirmLogout = (t) => {
  const { token, isOfflineMode } = useAuthStore.getState();
  if (!token || isOfflineMode || isOnline()) return true;
  return window.confirm(t(
    'auth.logoutOfflineConfirm',
    'You are offline. Logging out removes the trips and documents saved on this device, and you will not be able to get them back until you are online again. Log out anyway?'
  ));
};
