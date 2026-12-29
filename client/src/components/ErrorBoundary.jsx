// client/src/components/ErrorBoundary.jsx
import React from 'react';
import i18n from '../i18n';

/**
 * Last line of defence against a crash while rendering. Without a boundary a
 * single exception anywhere unmounts the whole app and leaves a blank white
 * page with no way out — on a phone, mid-trip, with no reload button.
 *
 * `resetKey` (the current path) clears the error when the user navigates, so
 * one broken screen does not take the rest of the app with it.
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Unhandled render error:', error, info?.componentStack);
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;

    const t = (key, fallback) => i18n.t(key, fallback);
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 px-4">
        <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-3xl shadow-xl p-8 text-center">
          <h1 className="text-2xl font-display font-semibold text-gray-900 dark:text-white mb-2">
            {t('errors.crashTitle', 'Something went wrong')}
          </h1>
          <p className="text-gray-500 dark:text-gray-400 mb-6">
            {t('errors.crashMessage', 'This screen ran into a problem. Your data is safe — reload the page, or go back to your trips.')}
          </p>
          <div className="flex flex-col gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full px-4 py-3 rounded-xl bg-accent hover:bg-accent-hover text-white font-medium"
            >
              {t('errors.reload', 'Reload')}
            </button>
            <a
              href="/trips"
              className="w-full px-4 py-3 rounded-xl bg-gray-100 dark:bg-gray-700 text-gray-800 dark:text-gray-200 font-medium"
            >
              {t('errors.backToTrips', 'Back to my trips')}
            </a>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
