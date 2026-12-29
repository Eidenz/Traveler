// client/src/utils/languageSync.js
// The server keeps one language per account, to write that person's emails
// in. The app's own language stays a setting of this device.
//
// - A language picked in the switcher is always passed on. Picked while
//   signed out or offline, it waits here and goes out at the next sign-in or
//   app load.
// - An account with no language yet gets the one this device shows, once.
//   Merely signing in on another device changes nothing.
import i18n from '../i18n';
import { userAPI } from '../services/api';

const PENDING_KEY = 'languagePending';

const signedIn = () => !!localStorage.getItem('token');

/**
 * The user picked a language. Resolves to the language the server now holds,
 * or null when it could not be told yet.
 */
export const reportLanguageChoice = async (language) => {
  localStorage.setItem(PENDING_KEY, language);
  if (!signedIn()) return null;
  try {
    const response = await userAPI.setLanguage(language);
    // Unless another choice was made while this one was on its way
    if (localStorage.getItem(PENDING_KEY) === language) localStorage.removeItem(PENDING_KEY);
    return response.data?.language ?? null;
  } catch {
    return null;
  }
};

/**
 * After signing in and on app load. Resolves to the account's language as
 * the server holds it, or null when it could not be reached.
 */
export const syncLanguage = async (user) => {
  if (!user || !signedIn()) return null;
  const pending = localStorage.getItem(PENDING_KEY);
  if (pending) return reportLanguageChoice(pending);
  if (user.language) return user.language;
  try {
    const response = await userAPI.setLanguage(i18n.resolvedLanguage || 'en', { ifUnset: true });
    return response.data?.language ?? null;
  } catch {
    return null;
  }
};
