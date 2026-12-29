// client/src/components/layout/EmailVerificationBanner.jsx
// A strip under the header for accounts that have not confirmed their email
// address yet: what it means, and a way to get the email again.

import React, { useEffect, useState } from 'react';
import { MailWarning } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { authAPI } from '../../services/api';
import useAuthStore from '../../stores/authStore';
import { isOnline } from '../../stores/onlineStore';

const EmailVerificationBanner = () => {
  const { t } = useTranslation();
  const user = useAuthStore((state) => state.user);
  const updateUser = useAuthStore((state) => state.updateUser);
  const isOfflineMode = useAuthStore((state) => state.isOfflineMode);
  const [sending, setSending] = useState(false);

  const unverified = user?.email_verified === false && !isOfflineMode;

  // The link is often opened on another device or in another browser: ask
  // the server when this tab comes back, so the strip goes away by itself.
  useEffect(() => {
    if (!unverified) return undefined;
    const refresh = async () => {
      if (document.visibilityState !== 'visible' || !isOnline()) return;
      try {
        const response = await authAPI.getCurrentUser();
        if (response.data?.user?.email_verified) updateUser({ email_verified: true });
      } catch {
        // offline or signed out: nothing to update
      }
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [unverified, updateUser]);

  if (!unverified) return null;

  const resend = async () => {
    try {
      setSending(true);
      const response = await authAPI.resendVerification();
      if (response.data?.email_verified) {
        updateUser({ email_verified: true });
      } else {
        toast.success(t('verifyEmail.sent', 'Confirmation email sent to {{email}}', { email: user.email }));
      }
    } catch (error) {
      toast.error(error.response?.data?.message || t('verifyEmail.sendFailed', 'The email could not be sent'));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex-shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 bg-amber-50 dark:bg-amber-900/20 border-b border-amber-200 dark:border-amber-800 text-sm text-amber-800 dark:text-amber-200">
      <MailWarning className="w-4 h-4 flex-shrink-0" />
      <span className="flex-1 min-w-[12rem]">
        {t('verifyEmail.banner', 'Confirm your email address: open the link we sent to {{email}}. Until then, nobody can share a trip with you.', { email: user.email })}
      </span>
      <button
        type="button"
        onClick={resend}
        disabled={sending}
        className="font-medium underline underline-offset-2 hover:no-underline disabled:opacity-50"
      >
        {t('verifyEmail.resend', 'Send the email again')}
      </button>
    </div>
  );
};

export default EmailVerificationBanner;
