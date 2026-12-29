// client/src/pages/VerifyEmail.jsx
// Landing page of the link in the "confirm your email address" email.
// Public: the link is usually opened from a mail app, in a browser that may
// not be signed in.

import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { MailCheck, MailWarning } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { authAPI } from '../services/api';
import useAuthStore from '../stores/authStore';

const VerifyEmail = () => {
  const { token } = useParams();
  const { t } = useTranslation();
  const { isAuthenticated, user, updateUser } = useAuthStore();
  const [state, setState] = useState('checking'); // 'checking' | 'confirmed' | 'failed'
  const requested = useRef(false);

  useEffect(() => {
    // Once only: the link is single-use, a second call would report failure
    if (requested.current) return;
    requested.current = true;

    authAPI.verifyEmail(token)
      .then((response) => {
        setState('confirmed');
        // Signed in as that same account here: reflect it right away
        const current = useAuthStore.getState().user;
        if (current?.email && current.email === response.data?.email) {
          updateUser({ email_verified: true });
        }
      })
      .catch(() => setState('failed'));
  }, [token, updateUser]);

  const signedIn = isAuthenticated && user?.id !== 'offline-user';

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 px-4">
      <div className="max-w-md w-full bg-white dark:bg-gray-800 rounded-3xl shadow-xl p-8 text-center">
        {state === 'checking' && (
          <div className="py-6 flex justify-center">
            <div className="w-10 h-10 border-4 border-accent border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {state === 'confirmed' && (
          <>
            <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-emerald-100 dark:bg-emerald-900/30 flex items-center justify-center">
              <MailCheck className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
            </div>
            <h1 className="text-2xl font-display font-semibold text-gray-900 dark:text-white mb-2">
              {t('verifyEmail.confirmedTitle', 'Email address confirmed')}
            </h1>
            <p className="text-gray-500 dark:text-gray-400 mb-6">
              {t('verifyEmail.confirmedMessage', 'Thank you. Other people can now share their trips with you.')}
            </p>
          </>
        )}

        {state === 'failed' && (
          <>
            <div className="w-16 h-16 mx-auto mb-6 rounded-full bg-amber-100 dark:bg-amber-900/30 flex items-center justify-center">
              <MailWarning className="w-8 h-8 text-amber-600 dark:text-amber-400" />
            </div>
            <h1 className="text-2xl font-display font-semibold text-gray-900 dark:text-white mb-2">
              {t('verifyEmail.failedTitle', 'This link no longer works')}
            </h1>
            <p className="text-gray-500 dark:text-gray-400 mb-6">
              {t('verifyEmail.failedMessage', 'It has expired or was already used. Sign in and use "Send the email again" at the top of the page to get a new one.')}
            </p>
          </>
        )}

        {state !== 'checking' && (
          <Link
            to={signedIn ? '/dashboard' : '/login'}
            className="inline-block w-full px-4 py-3 rounded-xl bg-accent hover:bg-accent-hover text-white font-medium"
          >
            {signedIn
              ? t('verifyEmail.continue', 'Continue to Traveler')
              : t('auth.login', 'Sign in')}
          </Link>
        )}
      </div>
    </div>
  );
};

export default VerifyEmail;
