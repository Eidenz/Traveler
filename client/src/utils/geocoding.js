// client/src/utils/geocoding.js
/**
 * Geocoding utilities using Mapbox Geocoding API
 */

import { MAPBOX_TOKEN } from '../config/env';

/**
 * Geocode a location string to coordinates
 * @param {string} location - Location text (e.g., "Tokyo, Japan")
 * @returns {Promise<{lng: number, lat: number} | null>} Coordinates or null if not found
 */
// Answers already obtained in this session, by normalised text. The trip map
// looks up every located item each time it mounts — on opening a trip, after
// every save, when a phone scrolls the map back into view — and each lookup
// was a new billable request for the same place name.
//
// Kept in memory only, on purpose: Mapbox's terms allow results of this
// (temporary) geocoding endpoint to be cached for the session, not stored.
const geocodeCache = new Map(); // key -> Promise<{lng, lat} | null>

export const geocodeLocation = (location) => {
    if (!location || !MAPBOX_TOKEN) {
        return Promise.resolve(null);
    }

    const key = String(location).trim().toLowerCase();
    if (geocodeCache.has(key)) {
        return geocodeCache.get(key);
    }

    const lookup = (async () => {
        try {
            const encodedLocation = encodeURIComponent(location);
            const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodedLocation}.json?access_token=${MAPBOX_TOKEN}&limit=1`;

            const response = await fetch(url);
            if (!response.ok) throw new Error(`geocoding answered ${response.status}`);
            const data = await response.json();

            if (data.features && data.features.length > 0) {
                const [lng, lat] = data.features[0].center;
                return { lng, lat };
            }

            return null; // a real "not found": remembered too
        } catch (error) {
            console.error('Geocoding error:', error);
            // A failed request says nothing about the place — ask again next time
            geocodeCache.delete(key);
            return null;
        }
    })();

    geocodeCache.set(key, lookup);
    return lookup;
};

/**
 * Batch geocode multiple locations
 * @param {Array<{id: string, location: string}>} items - Items with location text
 * @returns {Promise<Array<{id: string, lng: number, lat: number}>>} Geocoded coordinates
 */
export const batchGeocode = async (items) => {
    const results = [];

    for (const item of items) {
        if (item.location) {
            const coords = await geocodeLocation(item.location);
            if (coords) {
                results.push({
                    id: item.id,
                    ...coords
                });
            }
        }
    }

    return results;
};
