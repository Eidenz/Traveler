// client/src/hooks/useRegistrationOpen.js
import { useEffect, useState } from 'react';
import { authAPI } from '../services/api';

/**
 * Whether this server accepts new sign-ups (ALLOW_REGISTRATION on the
 * server). Assumed open until the server says otherwise, so a failed or slow
 * request never hides the sign-up form from someone who could use it.
 */
const useRegistrationOpen = () => {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    let cancelled = false;
    authAPI.getConfig()
      .then((response) => {
        if (!cancelled && response.data?.registration_open === false) setOpen(false);
      })
      .catch(() => { /* keep the default */ });
    return () => { cancelled = true; };
  }, []);

  return open;
};

export default useRegistrationOpen;
