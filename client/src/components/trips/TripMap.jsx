// client/src/components/trips/TripMap.jsx
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from '../../i18n';
import mapboxgl from 'mapbox-gl';
import { MAPBOX_TOKEN } from '../../config/env';
import 'mapbox-gl/dist/mapbox-gl.css';
import { Plus, Minus, Layers, Navigation, MapPin } from 'lucide-react';
import { geocodeLocation } from '../../utils/geocoding';

// Use environment variable for token
mapboxgl.accessToken = MAPBOX_TOKEN;

const TripMap = ({
  trip,
  activities = [],
  transportation = [],
  lodging = [],
  onActivityClick,
  selectedActivityId,
  focusCategory = null, // 'transport' | 'lodging' | null — dims other marker types
  compact = false, // Mobile/compact mode - hides controls and shows minimal legend
  className = ''
}) => {
  const { t } = useTranslation();
  const mapContainer = useRef(null);
  const map = useRef(null);
  const markersRef = useRef([]);
  const initialFitDoneRef = useRef(false); // Track if we've done initial fit
  const [mapStyle, setMapStyle] = useState('streets');
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasToken, setHasToken] = useState(true);
  const [geocodedPoints, setGeocodedPoints] = useState([]);
  // Bumped when the style finishes settling so the marker effect retries —
  // see the isStyleLoaded() guard below
  const [styleReadyTick, setStyleReadyTick] = useState(0);

  // Collect all locations with coordinates (from DB or geocoded)
  const getMapPoints = useCallback(() => {
    const points = [];

    // Add trip location if it has coordinates
    if (trip?.latitude && trip?.longitude) {
      points.push({
        id: 'trip-main',
        type: 'trip',
        name: trip.location || trip.name,
        lat: parseFloat(trip.latitude),
        lng: parseFloat(trip.longitude),
        isMain: true,
      });
    }

    // Add activities with coordinates
    activities.forEach((activity, index) => {
      if (activity.latitude && activity.longitude) {
        points.push({
          id: `activity-${activity.id}`,
          type: 'activity',
          name: activity.name,
          location: activity.location,
          lat: parseFloat(activity.latitude),
          lng: parseFloat(activity.longitude),
          date: activity.date,
          time: activity.time,
          stepNumber: index + 1,
          data: activity,
        });
      }
    });

    // Add lodging locations
    lodging.forEach(l => {
      if (l.latitude && l.longitude) {
        points.push({
          id: `lodging-${l.id}`,
          type: 'lodging',
          name: l.name,
          lat: parseFloat(l.latitude),
          lng: parseFloat(l.longitude),
          data: l,
        });
      }
    });

    // Add transportation from/to locations with coordinates (if not disabled)
    transportation.forEach(t => {
      // Add from_location
      if (t.from_latitude && t.from_longitude && !t.from_location_disabled) {
        points.push({
          id: `transport-from-${t.id}`,
          type: 'transport-from',
          transportType: t.type,
          name: t.from_location,
          lat: parseFloat(t.from_latitude),
          lng: parseFloat(t.from_longitude),
          data: t,
        });
      }
      // Add to_location
      if (t.to_latitude && t.to_longitude && !t.to_location_disabled) {
        points.push({
          id: `transport-to-${t.id}`,
          type: 'transport-to',
          transportType: t.type,
          name: t.to_location,
          lat: parseFloat(t.to_latitude),
          lng: parseFloat(t.to_longitude),
          data: t,
        });
      }
    });

    // Merge with geocoded points (from text locations)
    geocodedPoints.forEach(geoPoint => {
      // Only add if not already in points (avoid duplicates)
      if (!points.find(p => p.id === geoPoint.id)) {
        points.push(geoPoint);
      }
    });

    return points;
  }, [trip, activities, lodging, transportation, geocodedPoints]);

  // Helper to calculate distance between two points in km (Haversine formula)
  const calculateDistance = useCallback((lat1, lng1, lat2, lng2) => {
    const R = 6371; // Earth's radius in km
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }, []);

  // Get points for zoom calculation - filters out distant outliers
  // This prevents the map from zooming out too far when there are distant departure points
  const getPointsForZoom = useCallback(() => {
    const allPoints = getMapPoints();

    if (allPoints.length === 0) return [];

    // Exclude transport-from (departure) points from zoom calculation by default
    // These are often far from the actual trip destination
    let zoomPoints = allPoints.filter(p => p.type !== 'transport-from');

    // If we still have points, use them
    if (zoomPoints.length > 0) {
      // If trip has coordinates, use it as reference to filter outliers
      if (trip?.latitude && trip?.longitude) {
        const tripLat = parseFloat(trip.latitude);
        const tripLng = parseFloat(trip.longitude);

        // Calculate distances from trip location
        const distances = zoomPoints.map(p => calculateDistance(tripLat, tripLng, p.lat, p.lng));
        distances.sort((a, b) => a - b);

        // Use 75th percentile as threshold (more aggressive than median)
        const percentile75 = distances[Math.floor(distances.length * 0.75)];

        // If we have a significant spread, filter out distant outliers
        if (distances[distances.length - 1] > percentile75 * 5) {
          const threshold = percentile75 * 3;
          zoomPoints = zoomPoints.filter(p =>
            calculateDistance(tripLat, tripLng, p.lat, p.lng) <= threshold
          );
        }
      }

      return zoomPoints.length > 0 ? zoomPoints : allPoints.filter(p => p.type !== 'transport-from');
    }

    // Fallback: if filtering removed everything or no non-transport points, return all points
    // But try to at least exclude transport-from
    return allPoints.filter(p => p.type !== 'transport-from');
  }, [getMapPoints, trip, calculateDistance]);

  // Get center point - prioritize trip location, then average of points, then world view
  const getCenter = useCallback(() => {
    const points = getMapPoints();

    if (points.length > 0) {
      // Calculate average of all points
      const avgLng = points.reduce((sum, p) => sum + p.lng, 0) / points.length;
      const avgLat = points.reduce((sum, p) => sum + p.lat, 0) / points.length;
      return [avgLng, avgLat];
    }

    // Default to a nice world view (centered on Europe)
    return [10, 30];
  }, [getMapPoints]);

  // Check for token
  useEffect(() => {
    if (!mapboxgl.accessToken || mapboxgl.accessToken === '') {
      setHasToken(false);
    }
  }, []);

  // Geocode text locations when coordinates aren't available
  useEffect(() => {
    // A newer run (the data changed while this one was still looking places
    // up) must win: without this a slow older run could finish last and put
    // back markers for items that had just been deleted.
    let cancelled = false;

    const geocodeLocations = async () => {
      if (!hasToken) return;

      const itemsToGeocode = [];

      // Check trip location
      if (trip?.location && !trip?.latitude && !trip?.longitude) {
        itemsToGeocode.push({
          id: 'trip-main',
          type: 'trip',
          location: trip.location,
          name: trip.location || trip.name,
          isMain: true
        });
      }

      // Check activities
      activities.forEach((activity, index) => {
        if (activity.location && !activity.latitude && !activity.longitude) {
          itemsToGeocode.push({
            id: `activity-${activity.id}`,
            type: 'activity',
            location: activity.location,
            name: activity.name,
            stepNumber: index + 1,
            data: activity,
            date: activity.date,
            time: activity.time
          });
        }
      });

      // Check lodging (uses 'address' instead of 'location')
      lodging.forEach(l => {
        // Use address or name for geocoding
        const locationToGeocode = l.address || l.name;
        if (locationToGeocode && !l.latitude && !l.longitude) {
          itemsToGeocode.push({
            id: `lodging-${l.id}`,
            type: 'lodging',
            location: locationToGeocode,
            name: l.name,
            data: l
          });
        }
      });

      // Check transportation from/to locations
      transportation.forEach(t => {
        // From location - skip if disabled
        if (t.from_location && !t.from_latitude && !t.from_longitude && !t.from_location_disabled) {
          itemsToGeocode.push({
            id: `transport-from-${t.id}`,
            type: 'transport-from',
            transportType: t.type,
            location: t.from_location,
            name: t.from_location,
            data: t
          });
        }
        // To location - skip if disabled
        if (t.to_location && !t.to_latitude && !t.to_longitude && !t.to_location_disabled) {
          itemsToGeocode.push({
            id: `transport-to-${t.id}`,
            type: 'transport-to',
            transportType: t.type,
            location: t.to_location,
            name: t.to_location,
            data: t
          });
        }
      });

      // Geocode all items
      if (itemsToGeocode.length > 0) {
        const results = [];
        for (const item of itemsToGeocode) {
          const coords = await geocodeLocation(item.location);
          if (cancelled) return;
          if (coords) {
            results.push({
              ...item,
              lat: coords.lat,
              lng: coords.lng
            });
          }
        }
        setGeocodedPoints(results);
      } else {
        setGeocodedPoints([]);
      }
    };

    geocodeLocations();
    return () => { cancelled = true; };
  }, [trip, activities, lodging, transportation, hasToken]);

  // Initialize map
  useEffect(() => {
    if (map.current || !hasToken) return;

    try {
      const points = getMapPoints();
      const initialZoom = points.length > 0 ? 10 : 2;

      map.current = new mapboxgl.Map({
        container: mapContainer.current,
        style: `mapbox://styles/mapbox/${mapStyle}-v12`,
        center: getCenter(),
        zoom: initialZoom,
        pitch: 0,
        bearing: 0,
      });

      map.current.on('load', () => {
        setIsLoaded(true);
      });

      // Enable scroll zoom
      map.current.scrollZoom.enable();

      // Add navigation controls
      map.current.addControl(
        new mapboxgl.NavigationControl({ showCompass: false }),
        'bottom-right'
      );

      // Resize observer to handle panel resizing (debounced)
      let resizeTimeout;
      const resizeObserver = new ResizeObserver(() => {
        clearTimeout(resizeTimeout);
        resizeTimeout = setTimeout(() => {
          if (map.current) {
            map.current.resize();
          }
        }, 100);
      });
      resizeObserver.observe(mapContainer.current);

      return () => {
        clearTimeout(resizeTimeout);
        resizeObserver.disconnect();
        // Clean up markers
        markersRef.current.forEach(item => {
          if (item && item.marker && typeof item.marker.remove === 'function') {
            item.marker.remove();
          } else if (item && typeof item.remove === 'function') {
            item.remove();
          }
        });
        markersRef.current = [];
        if (map.current) {
          map.current.remove();
          map.current = null;
        }
      };
    } catch (error) {
      console.error('Map initialization error:', error);
      setHasToken(false);
    }
    // Note: We intentionally exclude getMapPoints and getCenter from dependencies
    // because we only want to initialize the map once. Marker updates are handled
    // by the separate marker update effect. mapStyle is deliberately NOT a
    // dependency either: changing the style is done on the live map
    // (toggleMapStyle); re-running this effect tore the map down and rebuilt
    // it without its markers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken]);

  // Helper to create a marker element
  const createMarkerElement = useCallback((point, isSelected) => {
    const el = document.createElement('div');
    el.className = 'map-marker-wrapper';
    el.dataset.pointId = point.id;
    el.dataset.pointType = point.type;
    el.style.transition = 'opacity 0.25s ease, filter 0.25s ease';

    const isMain = point.isMain;

    // Different styles based on type
    let bgColor = '#0f1419';
    // Marker glyph: an emoji, or the step number for activities
    let content = '📍';
    let isStepNumber = false;

    if (point.type === 'trip' && isMain) {
      bgColor = '#e63946';
      content = '🎯';
    } else if (point.type === 'activity') {
      bgColor = isSelected ? '#e63946' : '#8b5cf6';
      content = String(point.stepNumber ?? '');
      isStepNumber = true;
    } else if (point.type === 'lodging') {
      bgColor = '#10b981';
      content = '🏨';
    } else if (point.type === 'transport-from' || point.type === 'transport-to') {
      // Transportation markers
      const transportType = point.transportType?.toLowerCase() || 'other';
      // Icon based on transport type
      const transportIcons = {
        flight: '✈️',
        train: '🚂',
        bus: '🚌',
        car: '🚗',
        ship: '🚢',
        ferry: '⛴',
        other: '🚐'
      };
      content = transportIcons[transportType] || transportIcons.other;
      // From locations use orange, to locations use blue
      bgColor = point.type === 'transport-from' ? '#f97316' : '#3b82f6';
    }

    // Built with DOM nodes and textContent, never innerHTML: the tooltip
    // shows user-entered names (activity, lodging, places), and those would
    // otherwise be parsed as markup — including on the public share page.
    const markerEl = document.createElement('div');
    markerEl.className = 'map-marker';
    markerEl.style.cssText = `
      width: ${isMain ? '40px' : '36px'};
      height: ${isMain ? '40px' : '36px'};
      background: ${bgColor};
      border: 3px solid white;
      border-radius: 50%;
      cursor: pointer;
      box-shadow: 0 2px 10px rgba(0,0,0,0.3);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: ${isMain ? '16px' : '12px'};
      transition: all 0.2s ease;
      ${isSelected ? 'transform: scale(1.2);' : ''}
    `;
    if (isStepNumber) {
      const stepEl = document.createElement('span');
      stepEl.style.cssText = 'color: white; font-weight: 600; font-size: 14px;';
      stepEl.textContent = content;
      markerEl.appendChild(stepEl);
    } else {
      markerEl.textContent = content;
    }

    const tooltipEl = document.createElement('div');
    tooltipEl.className = 'marker-tooltip';
    tooltipEl.style.cssText = `
      position: absolute;
      bottom: 100%;
      left: 50%;
      transform: translateX(-50%);
      background: white;
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
      box-shadow: 0 2px 8px rgba(0,0,0,0.15);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.2s;
      margin-bottom: 8px;
      color: #1f2937;
    `;
    tooltipEl.textContent =
      `${point.stepNumber ? `${i18n.t('map.step', 'Step {{number}}', { number: point.stepNumber })}: ` : ''}` +
      `${point.type === 'transport-from' ? `${i18n.t('map.from', 'From')}: ` : ''}` +
      `${point.type === 'transport-to' ? `${i18n.t('map.to', 'To')}: ` : ''}` +
      `${point.name ?? ''}`;

    el.append(markerEl, tooltipEl);

    // Hover effects
    el.addEventListener('mouseenter', () => {
      const markerEl = el.querySelector('.map-marker');
      const tooltipEl = el.querySelector('.marker-tooltip');
      if (markerEl) markerEl.style.transform = 'scale(1.2)';
      if (tooltipEl) tooltipEl.style.opacity = '1';
    });

    el.addEventListener('mouseleave', () => {
      const markerEl = el.querySelector('.map-marker');
      const tooltipEl = el.querySelector('.marker-tooltip');
      if (!isSelected && markerEl) {
        markerEl.style.transform = 'scale(1)';
      }
      if (tooltipEl) tooltipEl.style.opacity = '0';
    });

    return el;
  }, []);

  // Update markers when data changes - optimized to avoid full refresh
  useEffect(() => {
    if (!map.current || !isLoaded) return;

    const points = getMapPoints();

    // Check if map style is fully loaded before modifying sources. Retry via
    // a state tick on 'idle' — the old setIsLoaded(true) re-arm was a no-op
    // once isLoaded was already true, so on a slow first load (style still
    // settling when the data arrived) markers never rendered until some
    // unrelated re-render re-ran this effect.
    if (!map.current.isStyleLoaded()) {
      const mapInstance = map.current;
      const retry = () => setStyleReadyTick((t) => t + 1);
      mapInstance.once('idle', retry);
      return () => { mapInstance.off('idle', retry); };
    }

    // Track which marker IDs we've seen
    const existingMarkerIds = new Set();

    // Get activity points for route line
    const activityPoints = points.filter(p => p.type === 'activity');
    const lineCoordinates = activityPoints.length > 1
      ? activityPoints.map(p => [p.lng, p.lat])
      : [];

    // Update or create route source/layer
    const routeSource = map.current.getSource('route');
    if (lineCoordinates.length > 1) {
      const routeData = {
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'LineString',
          coordinates: lineCoordinates
        }
      };

      if (routeSource) {
        // Update existing source data in-place
        routeSource.setData(routeData);
      } else {
        // Create new source and layer
        try {
          map.current.addSource('route', {
            type: 'geojson',
            data: routeData
          });
          map.current.addLayer({
            id: 'route',
            type: 'line',
            source: 'route',
            layout: {
              'line-join': 'round',
              'line-cap': 'round'
            },
            paint: {
              'line-color': '#8b5cf6',
              'line-width': 3,
              'line-opacity': 0.6,
              'line-dasharray': [2, 2]
            }
          });
        } catch (e) {
          console.warn('Error adding route layer:', e);
        }
      }
    } else if (routeSource) {
      // Remove route if no longer needed
      try {
        if (map.current.getLayer('route')) {
          map.current.removeLayer('route');
        }
        map.current.removeSource('route');
      } catch {
        // Ignore errors
      }
    }

    // Get transportation route lines (from each from_location to its to_location)
    const transportRoutes = [];
    const transportPoints = points.filter(p => p.type === 'transport-from');
    transportPoints.forEach(fromPoint => {
      const transportId = fromPoint.data?.id;
      if (transportId) {
        const toPoint = points.find(p => p.id === `transport-to-${transportId}`);
        if (toPoint) {
          transportRoutes.push([[fromPoint.lng, fromPoint.lat], [toPoint.lng, toPoint.lat]]);
        }
      }
    });

    // Update or create transport route source/layer
    const transportRouteSource = map.current.getSource('transport-routes');
    const transportRouteFeatures = transportRoutes.map(coords => ({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: coords
      }
    }));

    if (transportRouteFeatures.length > 0) {
      const transportRouteData = {
        type: 'FeatureCollection',
        features: transportRouteFeatures
      };

      if (transportRouteSource) {
        transportRouteSource.setData(transportRouteData);
      } else {
        try {
          map.current.addSource('transport-routes', {
            type: 'geojson',
            data: transportRouteData
          });
          map.current.addLayer({
            id: 'transport-routes',
            type: 'line',
            source: 'transport-routes',
            layout: {
              'line-join': 'round',
              'line-cap': 'round'
            },
            paint: {
              'line-color': '#3b82f6',
              'line-width': 2,
              'line-opacity': 0.5
            }
          });
        } catch (e) {
          console.warn('Error adding transport route layer:', e);
        }
      }
    } else if (transportRouteSource) {
      try {
        if (map.current.getLayer('transport-routes')) {
          map.current.removeLayer('transport-routes');
        }
        map.current.removeSource('transport-routes');
      } catch {
        // Ignore errors
      }
    }

    // Update existing markers or add new ones
    const existingMarkersMap = new Map();
    markersRef.current.forEach((item) => {
      // Handle both old format (just marker) and new format ({id, marker, element})
      if (item && item.id && item.marker) {
        existingMarkersMap.set(item.id, { marker: item.marker, element: item.element });
      } else if (item && typeof item.remove === 'function') {
        // Old format marker without ID - remove it
        item.remove();
      }
    });

    const newMarkers = [];

    points.forEach((point) => {
      const isSelected = point.data?.id === selectedActivityId;
      existingMarkerIds.add(point.id);

      const existing = existingMarkersMap.get(point.id);

      if (existing) {
        // Update existing marker position if changed
        const currentPos = existing.marker.getLngLat();
        if (currentPos.lng !== point.lng || currentPos.lat !== point.lat) {
          existing.marker.setLngLat([point.lng, point.lat]);
        }

        // Update marker styling if selection changed
        const markerEl = existing.element.querySelector('.map-marker');
        if (markerEl && point.type === 'activity') {
          const newBg = isSelected ? '#e63946' : '#8b5cf6';
          markerEl.style.background = newBg;
          markerEl.style.transform = isSelected ? 'scale(1.2)' : 'scale(1)';
        }

        newMarkers.push({ id: point.id, marker: existing.marker, element: existing.element });
      } else {
        // Create new marker
        const el = createMarkerElement(point, isSelected);

        // Add click handler for activities
        if (point.type === 'activity' && point.data) {
          el.addEventListener('click', () => {
            if (onActivityClick) onActivityClick(point.data);
          });
        }

        const marker = new mapboxgl.Marker(el)
          .setLngLat([point.lng, point.lat])
          .addTo(map.current);

        newMarkers.push({ id: point.id, marker, element: el });
      }
    });

    // Remove markers that no longer exist in points
    existingMarkersMap.forEach(({ marker }, id) => {
      if (!existingMarkerIds.has(id)) {
        marker.remove();
      }
    });

    markersRef.current = newMarkers;

    // Fit bounds to show all markers - ONLY on initial load
    // Use filtered points to avoid zooming out too far for distant departure points
    if (points.length > 0 && !initialFitDoneRef.current) {
      const zoomPoints = getPointsForZoom();
      const coordinates = zoomPoints.map(p => [p.lng, p.lat]);

      if (coordinates.length === 0) {
        // Fallback to all points if filtering removed everything
        const allCoords = points.map(p => [p.lng, p.lat]);
        if (allCoords.length === 1) {
          map.current.flyTo({
            center: allCoords[0],
            zoom: 13,
            duration: 1000,
          });
        } else {
          const bounds = allCoords.reduce((bounds, coord) => {
            return bounds.extend(coord);
          }, new mapboxgl.LngLatBounds(allCoords[0], allCoords[0]));
          map.current.fitBounds(bounds, {
            padding: { top: 80, bottom: 80, left: 80, right: 80 },
            maxZoom: 14,
            duration: 1000,
          });
        }
      } else if (coordinates.length === 1) {
        map.current.flyTo({
          center: coordinates[0],
          zoom: 13,
          duration: 1000,
        });
      } else {
        const bounds = coordinates.reduce((bounds, coord) => {
          return bounds.extend(coord);
        }, new mapboxgl.LngLatBounds(coordinates[0], coordinates[0]));

        map.current.fitBounds(bounds, {
          padding: { top: 80, bottom: 80, left: 80, right: 80 },
          maxZoom: 14,
          duration: 1000,
        });
      }

      initialFitDoneRef.current = true;
    }
  }, [getMapPoints, getPointsForZoom, isLoaded, styleReadyTick, selectedActivityId, onActivityClick, createMarkerElement]);

  // Category focus: when the transport or lodging tab is open, dim every
  // other marker (and the route lines that don't belong to the category) so
  // the active category stands out. Runs against the live marker elements,
  // so it must re-run after the marker-update effect rebuilds them.
  const applyCategoryFocus = useCallback(() => {
    const inFocus = (type) => {
      if (!focusCategory) return true;
      if (focusCategory === 'transport') return type === 'transport-from' || type === 'transport-to';
      if (focusCategory === 'lodging') return type === 'lodging';
      return true;
    };

    markersRef.current.forEach(({ element }) => {
      if (!element) return;
      const focused = inFocus(element.dataset.pointType);
      element.style.opacity = focused ? '1' : '0.35';
      element.style.filter = focused ? '' : 'grayscale(85%)';
      element.style.zIndex = focused && focusCategory ? '2' : '';
    });

    // Route lines: the activity route belongs to no category; transport
    // routes belong to 'transport'
    if (map.current && map.current.isStyleLoaded()) {
      try {
        if (map.current.getLayer('route')) {
          map.current.setPaintProperty('route', 'line-opacity', focusCategory ? 0.15 : 0.6);
        }
        if (map.current.getLayer('transport-routes')) {
          map.current.setPaintProperty(
            'transport-routes', 'line-opacity',
            focusCategory === 'transport' ? 0.85 : focusCategory ? 0.15 : 0.5
          );
        }
      } catch {
        // Style mid-swap — the next marker update reapplies
      }
    }
  }, [focusCategory]);

  useEffect(() => {
    if (!isLoaded) return;
    applyCategoryFocus();
  });

  // Handle style change
  const toggleMapStyle = () => {
    const styles = ['streets', 'satellite-streets', 'outdoors', 'light'];
    const currentIndex = styles.indexOf(mapStyle);
    const nextIndex = (currentIndex + 1) % styles.length;
    const newStyle = styles[nextIndex];

    setMapStyle(newStyle);
    if (map.current) {
      map.current.setStyle(`mapbox://styles/mapbox/${newStyle}-v12`);
      map.current.once('style.load', () => {
        setIsLoaded(true);
        // A new style drops the route lines (they are layers of the old
        // style): bump the tick so the marker/route effect draws them again
        setStyleReadyTick((t) => t + 1);
      });
    }
  };

  // Zoom controls
  const handleZoomIn = () => map.current?.zoomIn({ duration: 300 });
  const handleZoomOut = () => map.current?.zoomOut({ duration: 300 });

  // Center on trip
  const handleCenter = () => {
    if (!map.current) return;

    const zoomPoints = getPointsForZoom();
    if (zoomPoints.length === 0) return;

    const coordinates = zoomPoints.map(p => [p.lng, p.lat]);

    if (coordinates.length === 1) {
      map.current.flyTo({
        center: coordinates[0],
        zoom: 13,
        duration: 1000,
      });
    } else {
      const bounds = coordinates.reduce((bounds, coord) => {
        return bounds.extend(coord);
      }, new mapboxgl.LngLatBounds(coordinates[0], coordinates[0]));

      map.current.fitBounds(bounds, {
        padding: { top: 80, bottom: 80, left: 80, right: 80 },
        maxZoom: 14,
        duration: 1000,
      });
    }
  };

  // No token state
  if (!hasToken) {
    return (
      <div className={`relative w-full h-full bg-gray-100 dark:bg-gray-800 ${className}`}>
        <div className="absolute inset-0 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-16 h-16 rounded-2xl bg-gray-200 dark:bg-gray-700 flex items-center justify-center mb-4">
            <MapPin className="w-8 h-8 text-gray-400" />
          </div>
          <h3 className="text-lg font-medium text-gray-700 dark:text-gray-300 mb-2">
            {t('map.unavailable', "Map unavailable")}
          </h3>
          <p className="text-sm text-gray-500 dark:text-gray-400 max-w-xs">
            {t('map.notConfigured', 'Maps are not set up on this server.')}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`relative w-full h-full ${className}`}>
      {/* Map container. Positioned with an inline style on purpose: Mapbox
          adds its own class to this element (.mapboxgl-map { position:
          relative }), and its stylesheet now loads after the app's, so a
          utility class here loses to it — the container then has no height
          and the map is invisible. Inline styles are not affected by
          stylesheet order. */}
      <div ref={mapContainer} style={{ position: 'absolute', inset: 0 }} />

      {/* Gradient overlay for left panel edge */}
      <div className="absolute inset-y-0 left-0 w-16 bg-gradient-to-r from-white/20 to-transparent pointer-events-none dark:from-gray-900/20" />

      {/* Custom controls - hidden in compact mode */}
      {!compact && (
        <div className="absolute top-4 right-4 flex flex-col gap-2">
          <button
            onClick={handleZoomIn}
            className="w-10 h-10 bg-white dark:bg-gray-800 rounded-xl shadow-lg flex items-center justify-center hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            title={t('map.zoomIn', "Zoom in")}
          >
            <Plus className="w-5 h-5 text-gray-600 dark:text-gray-300" />
          </button>
          <button
            onClick={handleZoomOut}
            className="w-10 h-10 bg-white dark:bg-gray-800 rounded-xl shadow-lg flex items-center justify-center hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            title={t('map.zoomOut', "Zoom out")}
          >
            <Minus className="w-5 h-5 text-gray-600 dark:text-gray-300" />
          </button>
          <div className="w-10 h-px bg-gray-200 dark:bg-gray-700 mx-auto" />
          <button
            onClick={toggleMapStyle}
            className="w-10 h-10 bg-white dark:bg-gray-800 rounded-xl shadow-lg flex items-center justify-center hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            title={t('map.changeStyle', "Change map style")}
          >
            <Layers className="w-5 h-5 text-gray-600 dark:text-gray-300" />
          </button>
          <button
            onClick={handleCenter}
            className="w-10 h-10 bg-white dark:bg-gray-800 rounded-xl shadow-lg flex items-center justify-center hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            title={t('map.center', "Center on trip")}
          >
            <Navigation className="w-5 h-5 text-gray-600 dark:text-gray-300" />
          </button>
        </div>
      )}

      {/* Legend - compact version for mobile, full version for desktop */}
      {compact ? (
        // Compact inline legend for mobile - positioned higher with text labels
        <div className="absolute bottom-6 left-2 right-2 flex items-center justify-center">
          <div className="flex items-center gap-2 bg-white/90 dark:bg-gray-800/90 backdrop-blur-sm rounded-full px-2 py-1.5 shadow-md text-xs">
            <div className="flex items-center gap-1">
              <span className="text-xs">🎯</span>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendTrip', "Trip")}</span>
            </div>
            <div className="w-px h-3 bg-gray-300 dark:bg-gray-600" />
            <div className="flex items-center gap-1">
              <div className="w-3.5 h-3.5 rounded-full bg-violet-500 flex items-center justify-center text-white text-[8px] font-semibold">1</div>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendActivity', "Activity")}</span>
            </div>
            <div className="w-px h-3 bg-gray-300 dark:bg-gray-600" />
            <div className="flex items-center gap-1">
              <span className="text-xs">🏨</span>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendStay', "Stay")}</span>
            </div>
            <div className="w-px h-3 bg-gray-300 dark:bg-gray-600" />
            <div className="flex items-center gap-1">
              <span className="text-xs">✈️</span>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendTransport', "Transport")}</span>
            </div>
          </div>
        </div>
      ) : (
        // Full legend for desktop
        <div className="absolute bottom-4 left-4 bg-white/90 dark:bg-gray-800/90 backdrop-blur-sm rounded-xl p-3 shadow-lg">
          <div className="flex flex-col gap-1.5 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-base">🎯</span>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendTripLocation', "Trip location")}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-full bg-violet-500 flex items-center justify-center text-white text-xs font-semibold">1</div>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendActivity', "Activity")}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-base">🏨</span>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendLodging', "Lodging")}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-full bg-orange-500 flex items-center justify-center text-white text-xs">✈️</div>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendFrom', "Transport (From)")}</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-full bg-blue-500 flex items-center justify-center text-white text-xs">✈️</div>
              <span className="text-gray-600 dark:text-gray-300">{t('map.legendTo', "Transport (To)")}</span>
            </div>
          </div>
        </div>
      )}

      {/* Loading state */}
      {!isLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-gray-100 dark:bg-gray-800">
          <div className="flex flex-col items-center gap-3">
            <div className="w-10 h-10 border-4 border-accent border-t-transparent rounded-full animate-spin" />
            <span className="text-sm text-gray-500 dark:text-gray-400">{t('map.loading', "Loading map...")}</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default TripMap;
