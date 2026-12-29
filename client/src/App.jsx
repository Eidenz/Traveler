// client/src/App.jsx
import React, { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import ErrorBoundary from './components/ErrorBoundary';
import { Toaster } from 'react-hot-toast';
import useAuthStore from './stores/authStore';
import ProtectedRoute from './components/ProtectedRoute';
import AppLayout from './layouts/AppLayout';
import { SocketProvider } from './contexts/SocketContext';

// Auth Pages
import Login from './pages/Login';
import Register from './pages/Register';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';

// Dashboard Pages
import Dashboard from './pages/Dashboard';
import MyTrips from './pages/trips/MyTrips';
import TripDetail from './pages/trips/TripDetail';
import TodayView from './pages/trips/TodayView';
import TripRecap from './pages/trips/TripRecap';
import NearbyIdeas from './pages/trips/NearbyIdeas';
import CreateTrip from './pages/trips/CreateTrip';
import EditTrip from './pages/trips/EditTrip';
import Calendar from './pages/Calendar';
import Profile from './pages/Profile';
import BudgetDashboard from './pages/budget/BudgetDashboard';
import BrainstormDashboard from './pages/brainstorm/BrainstormDashboard';
import DocumentDashboard from './pages/documents/DocumentDashboard';
import Brainstorm from './pages/trips/Brainstorm';

// Public Pages
import PublicTripView from './pages/trips/PublicTripView';

// Not Found Page
import NotFound from './pages/NotFound';
import VerifyEmail from './pages/VerifyEmail';

// Routes inside an error boundary that resets when the path changes
const GuardedRoutes = ({ children }) => {
  const location = useLocation();
  return <ErrorBoundary resetKey={location.pathname}>{children}</ErrorBoundary>;
};

function App() {
  // Sliding session: trade the token for a fresh one on every app load so
  // active users never hit the JWT expiry
  const refreshSession = useAuthStore((state) => state.refreshSession);
  const syncLanguage = useAuthStore((state) => state.syncLanguage);
  useEffect(() => {
    refreshSession();
    // Emails are written in the language the account uses the app in
    syncLanguage();

    // A tab (or the phone app) that simply stays open never "loads" again and
    // would run into the token expiry mid-use. Coming back to it renews the
    // session once the token is more than half a day old.
    const HALF_DAY_MS = 12 * 60 * 60 * 1000;
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshSession({ olderThanMs: HALF_DAY_MS });
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [refreshSession, syncLanguage]);

  return (
    <Router>
      <Toaster
        position="top-right"
        toastOptions={{
          style: {
            borderRadius: '10px',
            background: '#333',
            color: '#fff',
          },
          duration: 3000,
        }}
      />
      <GuardedRoutes>
      <Routes>
        {/* Public Routes */}
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password/:token" element={<ResetPassword />} />
        <Route path="/verify-email/:token" element={<VerifyEmail />} />
        <Route path="/trip/public/:token" element={
          <SocketProvider>
            <PublicTripView />
          </SocketProvider>
        } />
        <Route path="/trip/public/:token/brainstorm" element={
          <SocketProvider>
            <Brainstorm />
          </SocketProvider>
        } />

        {/* App Routes */}
        <Route path="/" element={
          <ProtectedRoute>
            <SocketProvider>
              <AppLayout />
            </SocketProvider>
          </ProtectedRoute>
        }>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="dashboard" element={<Dashboard />} />
          <Route path="trips" element={<MyTrips />} />
          <Route path="trips/new" element={<CreateTrip />} />
          <Route path="trips/:tripId" element={<TripDetail />} />
          <Route path="trips/:tripId/edit" element={<EditTrip />} />
          <Route path="trips/:tripId/brainstorm" element={<Brainstorm />} />
          <Route path="trips/:tripId/today" element={<TodayView />} />
          <Route path="trips/:tripId/recap" element={<TripRecap />} />
          <Route path="trips/:tripId/nearby" element={<NearbyIdeas />} />
          <Route path="calendar" element={<Calendar />} />
          <Route path="budgets" element={<BudgetDashboard />} />
          <Route path="budgets/:tripId" element={<BudgetDashboard />} />
          <Route path="brainstorm" element={<BrainstormDashboard />} />
          <Route path="brainstorm/:tripId" element={<BrainstormDashboard />} />
          <Route path="documents" element={<DocumentDashboard />} />
          <Route path="documents/:tripId" element={<DocumentDashboard />} />
          <Route path="profile" element={<Profile />} />
        </Route>

        {/* Not Found */}
        <Route path="*" element={<NotFound />} />
      </Routes>
      </GuardedRoutes>
    </Router>
  );
}

export default App;
