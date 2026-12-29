// client/src/components/maps/LazyMaps.jsx
// The map screens, loaded on demand.
//
// Mapbox GL is by far the heaviest part of the app (well over half of the
// JavaScript). Importing the map components directly put all of it in the
// file every visit has to download and parse before anything shows — on a
// phone on roaming data, for pages that may never open a map. Loaded this
// way it arrives when a map is first rendered. (Offline is unaffected: the
// service worker precaches every file of the build, this one included.)

import React, { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';

const MapMessage = ({ children, spinning = false }) => (
  <div className="w-full h-full min-h-[8rem] flex flex-col items-center justify-center gap-3 bg-gray-100 dark:bg-gray-800 text-sm text-gray-500 dark:text-gray-400 p-4 text-center">
    {spinning && (
      <div className="w-8 h-8 border-4 border-accent border-t-transparent rounded-full animate-spin" />
    )}
    {children}
  </div>
);

// Shown in place of the map when its code could not be fetched: typically a
// tab left open across a deploy (the old build's files are gone) or a
// connection that dropped at that moment. A message with a way out, rather
// than an exception that takes the page down.
const MapUnavailable = () => {
  const { t } = useTranslation();
  return (
    <MapMessage>
      <span>{t('map.loadFailed', 'The map could not be loaded.')}</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="px-3 py-1.5 rounded-lg bg-accent text-white font-medium"
      >
        {t('errors.reload', 'Reload')}
      </button>
    </MapMessage>
  );
};

/** lazy() with one retry, falling back to MapUnavailable instead of throwing. */
const lazyMap = (importer) => lazy(async () => {
  try {
    return await importer();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    try {
      return await importer();
    } catch (error) {
      console.error('Could not load the map component:', error);
      return { default: MapUnavailable };
    }
  }
});

const TripMapImpl = lazyMap(() => import('../trips/TripMap'));
const BrainstormMapImpl = lazyMap(() => import('../brainstorm/BrainstormMap'));

const loading = <MapMessage spinning />;

export const TripMap = (props) => (
  <Suspense fallback={loading}>
    <TripMapImpl {...props} />
  </Suspense>
);

export const BrainstormMap = (props) => (
  <Suspense fallback={loading}>
    <BrainstormMapImpl {...props} />
  </Suspense>
);
