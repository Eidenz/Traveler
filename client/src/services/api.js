// client/src/services/api.js
import axios from 'axios';
import { getBackendUrl, isNative } from '@/utils/platform';
import { noteBackendReachable, noteNetworkFailure, setReachabilityProbe } from '../stores/onlineStore';

const API_URL = isNative()
  ? `${getBackendUrl()}/api`
  : (import.meta.env.VITE_API_URL || '/api');

// File transfers get minutes, not seconds: the timeout covers the whole
// request including the upload body, so 20 s cut off any document that a
// slow hotel connection could not push through in time (a 6 MB photo at
// 1 Mbit/s needs about 50 s) — every time, with a generic error.
const REQUEST_TIMEOUT_MS = 20000;
const TRANSFER_TIMEOUT_MS = 5 * 60 * 1000;

// "The backend is not there": a reverse proxy answering for a server that is
// down or restarting. Treated like no answer at all, so the offline copies
// are used instead of an error page.
const GATEWAY_STATUSES = [502, 503, 504];

// Create axios instance
const api = axios.create({
  // Without a timeout a hung backend leaves loading spinners up forever
  timeout: REQUEST_TIMEOUT_MS,
  baseURL: API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Add a request interceptor to add auth token
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    // Uploads (multipart bodies) and downloads (blobs)
    const isTransfer = (typeof FormData !== 'undefined' && config.data instanceof FormData)
      || config.responseType === 'blob';
    if (isTransfer) {
      config.isTransfer = true;
      if (config.timeout === REQUEST_TIMEOUT_MS) config.timeout = TRANSFER_TIMEOUT_MS;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Add a response interceptor to handle errors and feed the online store:
// request outcomes are the authoritative online/offline signal (see
// stores/onlineStore.js)
api.interceptors.response.use(
  (response) => {
    noteBackendReachable();
    return response;
  },
  (error) => {
    if (error.response && !GATEWAY_STATUSES.includes(error.response.status)) {
      // The backend answered, even if with an error status — we are online
      noteBackendReachable();
      // Handle 401 Unauthorized errors (expired token, etc.)
      if (error.response.status === 401) {
        const here = window.location.pathname;
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        // The sign-in pages handle their own errors, and a public share link
        // works without a session: a visitor whose old token was rejected
        // must keep seeing the shared trip, not be sent to the login page.
        const stayPaths = ['/login', '/register', '/forgot-password', '/reset-password', '/trip/public', '/verify-email'];
        if (!stayPaths.some(path => here.startsWith(path))) {
          // `from` brings them back to where they were after signing in
          const from = encodeURIComponent(here + window.location.search);
          window.location.href = `/login?sessionExpired=true&from=${from}`;
        }
      }
    } else if (error.response) {
      // 502/503/504: something answered, but not the backend
      noteNetworkFailure();
    } else if (error.config?.isTransfer && error.code === 'ECONNABORTED') {
      // A big upload or download ran out of time. That says the file is too
      // heavy for this connection, not that we are offline.
    } else {
      // No response at all: network error or timeout — treat as offline
      noteNetworkFailure();
    }
    return Promise.reject(error);
  }
);

// How the online store asks "is the backend there?" while the app believes it
// is offline. A bare fetch (no interceptors) of a small public endpoint, and
// the answer must look like ours: a captive portal answers every URL with its
// own login page.
setReachabilityProbe(async () => {
  const response = await fetch(`${API_URL}/auth/config`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return false;
  const body = await response.json().catch(() => null);
  return typeof body?.registration_open === 'boolean';
});

// Auth API
export const authAPI = {
  getConfig: () => api.get('/auth/config'),
  register: (userData) => api.post('/auth/register', userData),
  login: (credentials) => api.post('/auth/login', credentials),
  getCurrentUser: () => api.get('/auth/me'),
  refresh: () => api.post('/auth/refresh'),
  forgotPassword: (email) => api.post('/auth/forgot-password', { email }), // Added
  resetPassword: (token, passwordData) => api.post(`/auth/reset-password/${token}`, passwordData), // Added
  verifyEmail: (token) => api.post(`/auth/verify-email/${token}`),
  resendVerification: () => api.post('/auth/resend-verification'),
};

// API Key API
export const quotaAPI = {
  // Current user's document-upload usage/limit within a trip
  getStatus: (tripId) => api.get('/documents/quota', { params: { tripId } }),
};

export const apiKeyAPI = {
  list: () => api.get('/api-keys'),
  create: (data) => api.post('/api-keys', data),
  revoke: (id) => api.delete(`/api-keys/${id}`),
};

// User API
export const userAPI = {
  getProfile: () => api.get('/users/profile'),
  updateProfile: (formData) => api.put('/users/profile', formData, { // Uses FormData now
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  changePassword: (passwordData) => api.put('/users/password', passwordData),
  // The language emails to this user are written in. `ifUnset`: only when
  // the account has none recorded yet.
  setLanguage: (language, { ifUnset = false } = {}) =>
    api.put('/users/language', { language, if_unset: ifUnset }),
  // `password` is the plain string; it is wrapped here
  deleteAccount: (password) => api.delete('/users/account', {
    data: { password }
  }),
};

// Trip API
export const tripAPI = {
  getUserTrips: () => api.get('/trips'),
  getTripById: (tripId) => api.get(`/trips/${tripId}`),
  createTrip: (tripData) => api.post('/trips', tripData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  updateTrip: (tripId, tripData) => api.put(`/trips/${tripId}`, tripData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  deleteTrip: (tripId) => api.delete(`/trips/${tripId}`),
  shareTrip: (tripId, shareData) => api.post(`/trips/${tripId}/share`, shareData),
  removeTripMember: (tripId, userId) => api.delete(`/trips/${tripId}/members/${userId}`),
  updateMemberRole: (tripId, userId, role) => api.put(`/trips/${tripId}/members/${userId}/role`, { role }),
  leaveTrip: (tripId) => api.delete(`/trips/${tripId}/members/me`),
  transferOwnership: (tripId, userId) => api.put(`/trips/${tripId}/owner`, { user_id: userId }),
  setMyEndDate: (tripId, endDate) => api.put(`/trips/${tripId}/members/me/end-date`, { end_date: endDate }),
  generatePublicShareToken: (tripId) => api.post(`/trips/${tripId}/public-share`),
  revokePublicShareToken: (tripId) => api.delete(`/trips/${tripId}/public-share`),
  getTripByPublicToken: (token) => api.get(`/trips/public/${token}`),
  toggleBrainstormPublic: (tripId, isPublic) => api.put(`/trips/${tripId}/brainstorm-visibility`, { isPublic }),
  setArchived: (tripId, archived) => api.patch(`/trips/${tripId}/archive`, { archived, trip_id: tripId }),
  getRecap: (tripId) => api.get(`/trips/${tripId}/recap`),
};

// Transportation API
export const transportAPI = {
  getTripTransportation: (tripId) => api.get(`/transportation/trip/${tripId}`),
  getTransportation: (transportId) => api.get(`/transportation/${transportId}`),
  createTransportation: (tripId, transportData) => {
    const formData = new FormData();
    for (const key in transportData) {
      if (transportData[key] !== null && transportData[key] !== undefined) {
        // Convert boolean values to '0' or '1' strings for proper handling
        if (typeof transportData[key] === 'boolean') {
          formData.append(key, transportData[key] ? '1' : '0');
        } else {
          formData.append(key, transportData[key]);
        }
      }
    }
    // Ensure trip_id is included for middleware
    formData.append('trip_id', tripId);

    return api.post(`/transportation/trip/${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  updateTransportation: (transportId, transportData, tripId) => {
    const formData = new FormData();
    for (const key in transportData) {
      if (transportData[key] !== null && transportData[key] !== undefined) {
        // Handle remove flag explicitly
        if (key === 'remove_banner' && transportData[key]) {
          formData.append('remove_banner', 'true');
        } else if (key !== 'remove_banner') {
          // Convert boolean values to '0' or '1' strings for proper handling
          if (typeof transportData[key] === 'boolean') {
            formData.append(key, transportData[key] ? '1' : '0');
          } else {
            formData.append(key, transportData[key]);
          }
        }
      }
    }
    // Include tripId for middleware
    formData.append('trip_id', tripId);

    return api.put(`/transportation/${transportId}?tripId=${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  deleteTransportation: (transportId, tripId) => api.delete(`/transportation/${transportId}?tripId=${tripId}`),
};

// Lodging API
export const lodgingAPI = {
  getTripLodging: (tripId) => api.get(`/lodging/trip/${tripId}`),
  getLodging: (lodgingId) => api.get(`/lodging/${lodgingId}`),
  createLodging: (tripId, lodgingData) => {
    const formData = new FormData();
    for (const key in lodgingData) {
      if (lodgingData[key] !== null && lodgingData[key] !== undefined) {
        formData.append(key, lodgingData[key]);
      }
    }
    // Ensure trip_id is included for middleware
    formData.append('trip_id', tripId);

    return api.post(`/lodging/trip/${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  updateLodging: (lodgingId, lodgingData, tripId) => {
    const formData = new FormData();
    for (const key in lodgingData) {
      if (lodgingData[key] !== null && lodgingData[key] !== undefined) {
        // Handle remove flag explicitly
        if (key === 'remove_banner' && lodgingData[key]) {
          formData.append('remove_banner', 'true');
        } else if (key !== 'remove_banner') {
          formData.append(key, lodgingData[key]);
        }
      }
    }
    // Include tripId for middleware
    formData.append('trip_id', tripId);

    return api.put(`/lodging/${lodgingId}?tripId=${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  deleteLodging: (lodgingId, tripId) => api.delete(`/lodging/${lodgingId}?tripId=${tripId}`),
};

// Activity API
export const activityAPI = {
  getTripActivities: (tripId) => api.get(`/activities/trip/${tripId}`),
  getActivity: (activityId) => api.get(`/activities/${activityId}`),
  createActivity: (tripId, activityData) => {
    const formData = new FormData();
    for (const key in activityData) {
      if (activityData[key] !== null && activityData[key] !== undefined) {
        formData.append(key, activityData[key]);
      }
    }
    // Ensure trip_id is included for middleware
    formData.append('trip_id', tripId);

    return api.post(`/activities/trip/${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  updateActivity: (activityId, activityData, tripId) => {
    const formData = new FormData();
    for (const key in activityData) {
      if (activityData[key] !== null && activityData[key] !== undefined) {
        // Handle remove flag explicitly
        if (key === 'remove_banner' && activityData[key]) {
          formData.append('remove_banner', 'true');
        } else if (key !== 'remove_banner') {
          formData.append(key, activityData[key]);
        }
      }
    }
    // Include tripId for middleware
    formData.append('trip_id', tripId);

    return api.put(`/activities/${activityId}?tripId=${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  deleteActivity: (activityId, tripId) => api.delete(`/activities/${activityId}?tripId=${tripId}`),
};

// Document API
export const documentAPI = {
  uploadDocument: (documentData) => api.post('/documents', documentData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  }),
  createLinkDocument: (data) => api.post('/documents/link', data),
  getDocument: (documentId) => api.get(`/documents/${documentId}`),
  downloadDocument: (documentId) => api.get(`/documents/${documentId}/download`, {
    responseType: 'blob',
  }),
  deleteDocument: (documentId, tripId) => api.delete(`/documents/${documentId}?tripId=${tripId}`),
  viewDocumentAsBlob: (documentId) => api.get(`/documents/${documentId}/view`, {
    responseType: 'blob',
  }),
  getAllTripDocuments: (tripId) => api.get(`/trips/${tripId}/documents`),
  getDocumentsByReference: (referenceType, referenceId, tripId) =>
    api.get(`/documents/reference/${referenceType}/${referenceId}`, { params: { tripId } }),
  updateDocument: (documentId, data) => api.put(`/documents/${documentId}`, data),
};

// Checklist API
export const checklistAPI = {
  getTripChecklists: (tripId) => api.get(`/checklists/trip/${tripId}`),
  getChecklist: (checklistId) => api.get(`/checklists/${checklistId}`),
  createChecklist: (tripId, name, isPersonal = false) => api.post(`/checklists/trip/${tripId}`, { name, is_personal: isPersonal }),
  updateChecklist: (checklistId, name, tripId) => api.put(`/checklists/${checklistId}`, { name, tripId }),
  deleteChecklist: (checklistId, tripId) => api.delete(`/checklists/${checklistId}?tripId=${tripId}`), // Pass tripId for auth
  createChecklistItem: (checklistId, itemData, tripId) => api.post(`/checklists/${checklistId}/items`, { ...itemData, trip_id: tripId }),
  updateChecklistItem: (itemId, itemData, tripId) => api.put(`/checklists/items/${itemId}`, { ...itemData, trip_id: tripId }),
  updateUserItemStatus: (itemId, status, tripId) => api.patch(`/checklists/items/${itemId}/user-status`, { status, trip_id: tripId }),
  deleteChecklistItem: (itemId, tripId) => api.delete(`/checklists/items/${itemId}?tripId=${tripId}`),
};

// Budget API
export const budgetAPI = {
  getTripBudget: (tripId) => api.get(`/budgets/trip/${tripId}`),
  getSettlement: (tripId) => api.get(`/budgets/trip/${tripId}/settlement`),
  addSettlementPayment: (tripId, payment) =>
    api.post(`/budgets/trip/${tripId}/settlement/payments`, { ...payment, trip_id: tripId }),
  deleteSettlementPayment: (paymentId, tripId) =>
    api.delete(`/budgets/settlement/payments/${paymentId}?tripId=${tripId}`),
  createBudget: (tripId, budgetData) => api.post(`/budgets/trip/${tripId}`, budgetData),
  updateBudget: (budgetId, budgetData, tripId) => api.put(`/budgets/${budgetId}?tripId=${tripId}`, budgetData), // Pass tripId
  addExpense: (budgetId, expenseData, tripId) => api.post(`/budgets/${budgetId}/expenses?tripId=${tripId}`, expenseData), // Pass tripId
  updateExpense: (expenseId, expenseData, tripId) => api.put(`/budgets/expenses/${expenseId}?tripId=${tripId}`, expenseData), // Pass tripId
  deleteExpense: (expenseId, tripId) => api.delete(`/budgets/expenses/${expenseId}?tripId=${tripId}`), // Pass tripId
  deleteBudget: (budgetId, tripId) => api.delete(`/budgets/${budgetId}?tripId=${tripId}`),
};

// Personal Budget API
export const personalBudgetAPI = {
  getTripBudget: (tripId) => api.get(`/personal-budgets/trip/${tripId}`),
  createBudget: (tripId, budgetData) => api.post(`/personal-budgets/trip/${tripId}`, budgetData),
  updateBudget: (budgetId, budgetData) => api.put(`/personal-budgets/${budgetId}`, budgetData),
  addExpense: (budgetId, expenseData) => api.post(`/personal-budgets/${budgetId}/expenses`, expenseData),
  updateExpense: (expenseId, expenseData) => api.put(`/personal-budgets/expenses/${expenseId}`, expenseData),
  deleteExpense: (expenseId) => api.delete(`/personal-budgets/expenses/${expenseId}`),
  deleteBudget: (budgetId) => api.delete(`/personal-budgets/${budgetId}`),
};

// Brainstorm API
export const brainstormAPI = {
  getBrainstormItems: (tripId) => api.get(`/brainstorm/trip/${tripId}`),
  getBrainstormItem: (itemId) => api.get(`/brainstorm/${itemId}`),
  createBrainstormItem: (tripId, itemData) => {
    const formData = new FormData();
    for (const key in itemData) {
      if (itemData[key] !== null && itemData[key] !== undefined) {
        formData.append(key, itemData[key]);
      }
    }
    return api.post(`/brainstorm/trip/${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  updateBrainstormItem: (itemId, itemData, tripId) => {
    const formData = new FormData();
    for (const key in itemData) {
      if (itemData[key] !== null && itemData[key] !== undefined) {
        formData.append(key, itemData[key]);
      }
    }
    formData.append('trip_id', tripId);
    return api.put(`/brainstorm/${itemId}?tripId=${tripId}`, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
    });
  },
  updateItemPosition: (itemId, position_x, position_y, tripId) =>
    api.patch(`/brainstorm/${itemId}/position?tripId=${tripId}`, { position_x, position_y }),
  batchUpdatePositions: (positions, tripId) =>
    api.patch(`/brainstorm/batch/positions?tripId=${tripId}`, { positions }),
  deleteBrainstormItem: (itemId, tripId) =>
    api.delete(`/brainstorm/${itemId}?tripId=${tripId}`),
  setItemStatus: (itemId, status, scope, tripId) =>
    api.patch(`/brainstorm/${itemId}/status?tripId=${tripId}`, { status, scope, trip_id: tripId }),
  getPublicBrainstormItems: (token) => api.get(`/brainstorm/public/${token}`),

  // Groups
  getBrainstormGroups: (tripId) => api.get(`/brainstorm/trip/${tripId}/groups`),
  createBrainstormGroup: (tripId, groupData) => api.post(`/brainstorm/trip/${tripId}/groups`, groupData),
  updateBrainstormGroup: (groupId, groupData) => api.put(`/brainstorm/groups/${groupId}`, groupData),
  deleteBrainstormGroup: (groupId) => api.delete(`/brainstorm/groups/${groupId}`),
};

export default api;