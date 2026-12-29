// client/src/hooks/useIsDesktop.js
import { useEffect, useState } from 'react';

// Tailwind's `md` breakpoint: the width at which pages switch from the phone
// layout to the split desktop one
const DESKTOP_QUERY = '(min-width: 768px)';

/**
 * Whether the desktop layout is the one on screen.
 *
 * Several pages render BOTH layouts and let CSS hide one. That is fine for
 * markup, but not for a map: a hidden map is still a second Mapbox instance
 * that loads tiles, looks up every place again and redraws on every change.
 * Pages use this to mount the map of the visible layout only.
 */
const useIsDesktop = () => {
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(DESKTOP_QUERY).matches
  );

  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    const onChange = (event) => setIsDesktop(event.matches);
    setIsDesktop(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  return isDesktop;
};

export default useIsDesktop;
