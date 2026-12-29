// client/src/stores/authStore.js
import { create } from 'zustand';
import { authAPI } from '../services/api';
import { jwtDecode } from 'jwt-decode';
import { getAllOfflineTrips, claimOfflineData, releaseOfflineData } from '../utils/offlineStorage';
import { isOnline } from './onlineStore';
import i18n from '../i18n';
import { syncLanguage } from '../utils/languageSync';

const getStoredAuth = () => {
  const token = localStorage.getItem('token');
  const storedUser = localStorage.getItem('user');
  
  let user = null;
  try {
    user = storedUser ? JSON.parse(storedUser) : null;
  } catch (error) {
    console.error('Failed to parse stored user:', error);
    localStorage.removeItem('user');
  }
  
  // Check if token is valid and not expired
  if (token) {
    try {
      const decodedToken = jwtDecode(token);
      const currentTime = Date.now() / 1000;
      
      if (decodedToken.exp < currentTime) {
        // Token expired
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        return { token: null, user: null, isAuthenticated: false };
      }
    } catch (error) {
      console.error('Invalid token:', error);
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      return { token: null, user: null, isAuthenticated: false };
    }
  }
  
  return {
    token,
    user,
    isAuthenticated: !!token && !!user
  };
};

// Offline copies on this device belong to whoever is signed in (see
// offlineStorage.js). Failures only mean "nothing was cleaned up", never a
// reason to block signing in or out.
const claimOffline = (user) => {
  if (user?.id === undefined || user?.id === null) return Promise.resolve();
  return claimOfflineData(user.id).catch((error) => {
    console.error('Could not claim offline data:', error);
  });
};

const initialAuth = getStoredAuth();
if (initialAuth.isAuthenticated) claimOffline(initialAuth.user);

const useAuthStore = create((set, get) => ({
  ...initialAuth,
  loading: false,
  error: null,
  isOfflineMode: false, // New state for offline mode

  // Check if offline mode should be enabled
  checkOfflineMode: async () => {
    // Only enter offline mode for a signed-out user. Running this while a real
    // user is authenticated would replace them with the placeholder offline user
    // and silently make every trip read-only.
    if (get().isAuthenticated || get().isOfflineMode) {
      return get().isOfflineMode;
    }

    try {
      const offlineTrips = await getAllOfflineTrips();
      if (offlineTrips && offlineTrips.length > 0) {
        console.log('Entering offline mode, found trips:', offlineTrips.length);
        // We have offline data, enter offline mode
        set({
          isOfflineMode: true,
          // Create a temporary offline user
          user: {
            id: 'offline-user',
            name: 'Offline User',
            email: 'offline@example.com'
          },
          isAuthenticated: true // Treat as authenticated
        });
        return true;
      }
    } catch (error) {
      console.error('Error checking offline trips:', error);
    }

    return get().isOfflineMode;
  },

  // Exit offline mode
  exitOfflineMode: () => {
    set({
      isOfflineMode: false,
      token: null,
      user: null,
      isAuthenticated: false
    });
  },

  // Register a new user
  register: async (userData) => {
    set({ loading: true, error: null });
    try {
      // The language the sign-up page is shown in: the emails that follow
      // (the confirmation one first) come in it
      const response = await authAPI.register({ ...userData, language: i18n.resolvedLanguage || 'en' });
      const { token, user } = response.data;
      
      localStorage.setItem('token', token);
      localStorage.setItem('user', JSON.stringify(user));
      // Drop offline copies left by a different user of this device
      await claimOffline(user);

      set({
        token,
        user,
        isAuthenticated: true,
        loading: false,
        error: null,
        isOfflineMode: false // Reset offline mode when logging in
      });
      get().syncLanguage();
      
      return response.data;
    } catch (error) {
      const errorMsg = error.response?.data?.message || 'Registration failed';
      set({ loading: false, error: errorMsg });
      throw new Error(errorMsg);
    }
  },

  // Login a user
  login: async (credentials) => {
    set({ loading: true, error: null });
    try {
      const response = await authAPI.login(credentials);
      const { token, user } = response.data;
      
      localStorage.setItem('token', token);
      localStorage.setItem('user', JSON.stringify(user));
      // Drop offline copies left by a different user of this device
      await claimOffline(user);

      set({
        token,
        user,
        isAuthenticated: true,
        loading: false,
        error: null,
        isOfflineMode: false // Reset offline mode when logging in
      });
      get().syncLanguage();
      
      return response.data;
    } catch (error) {
      const errorMsg = error.response?.data?.message || 'Login failed';
      set({ loading: false, error: errorMsg });
      throw new Error(errorMsg);
    }
  },

  // Logout a user. Ending a real session also removes the trips and
  // documents saved on this device — otherwise the next person to open the
  // app offline would get them without signing in. Leaving the placeholder
  // "offline user" mode is not a logout and keeps them.
  logout: () => {
    const endsRealSession = !!get().token && !get().isOfflineMode;
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    if (endsRealSession) {
      releaseOfflineData().catch((error) => {
        console.error('Could not remove offline data on logout:', error);
      });
    }
    
    set({
      token: null,
      user: null,
      isAuthenticated: false,
      error: null,
      isOfflineMode: false // Reset offline mode when logging out
    });
  },

  // Replace the stored session token (after refresh or password change)
  setToken: (token) => {
    localStorage.setItem('token', token);
    set({ token });
  },

  // Exchange the current token for a fresh one (sliding session). Called on
  // app load so active users never hit the token expiry. Failures are
  // ignored: a 401 is already handled by the api interceptor's global
  // logout, and network errors are normal for this app when travelling.
  //
  // `olderThanMs` skips the call while the current token is still young —
  // used for the "came back to the tab" refresh, which fires often.
  refreshSession: async ({ olderThanMs = 0 } = {}) => {
    const { token, isAuthenticated, isOfflineMode } = get();
    if (!token || !isAuthenticated || isOfflineMode || !isOnline()) return;
    if (olderThanMs > 0) {
      try {
        const { iat } = jwtDecode(token);
        if (iat && Date.now() - iat * 1000 < olderThanMs) return;
      } catch {
        return;
      }
    }
    try {
      const response = await authAPI.refresh();
      // Only if this is still the session the request was made for: a slow
      // answer arriving after a logout (or after someone else signed in) must
      // not put the old token back.
      if (response.data?.token && get().token === token) {
        get().setToken(response.data.token);
      }
    } catch (error) {
      console.error('Session refresh failed:', error);
    }
  },

  // Keep the account's language (the one its emails are written in) in step
  // with this device — see utils/languageSync.js. Called after signing in
  // and on app load; never a reason to interrupt anything.
  syncLanguage: async () => {
    const { user, isAuthenticated, isOfflineMode } = get();
    if (!user || !isAuthenticated || isOfflineMode || !isOnline()) return;
    const language = await syncLanguage(user);
    // Still the same session, and something to record
    if (language && get().user?.id === user.id && get().user.language !== language) {
      get().updateUser({ language });
    }
  },

  // Update user information
  updateUser: (userData) => {
    const updatedUser = { ...get().user, ...userData };
    localStorage.setItem('user', JSON.stringify(updatedUser));
    set({ user: updatedUser });
  },

  // Clear any errors
  clearError: () => set({ error: null })
}));

export default useAuthStore;