// client/src/pages/trips/TripDetail.jsx
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  ArrowLeft, WifiOff, Map, UserCheck
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { hasMapbox } from '../../config/env';
import toast from 'react-hot-toast';
import dayjs from 'dayjs';

// API and stores
import { tripAPI, transportAPI, lodgingAPI, activityAPI, checklistAPI } from '../../services/api';
import useAuthStore from '../../stores/authStore';
import {
  isTripAvailableOffline, saveTripOffline, removeTripOffline,
  getDocumentsForReference, getTripOffline
} from '../../utils/offlineStorage';
import { syncTripDocumentsOffline } from '../../utils/offlineSync';

// Real-time collaboration
import { useRealtimeUpdates } from '../../hooks/useRealtimeUpdates';
import usePanelWidth from '../../hooks/usePanelWidth';
import useOnlineStore, { isOnline } from '../../stores/onlineStore';

// Components
import { TripMap } from '../../components/maps/LazyMaps';
import useIsDesktop from '../../hooks/useIsDesktop';
import TripTimeline from '../../components/trips/TripTimeline';
import TripPanelHeader from '../../components/trips/TripPanelHeader';
import TripMembers from '../../components/trips/TripMembers';
import TabNav from '../../components/trips/TabNav';
import TripChecklist from '../../components/trips/TripChecklist';
import BudgetWidget from '../../components/budget/BudgetWidget';

// Modals
import TransportModal from '../../components/trips/TransportModal';
import LodgingModal from '../../components/trips/LodgingModal';
import ActivityModal from '../../components/trips/ActivityModal';
import DocumentsModal from '../../components/trips/DocumentsModal';
import DocumentPanel from '../../components/trips/DocumentPanel';
import ShareModal from '../../components/trips/ShareModal';
import ItemWizard from '../../components/trips/ItemWizard';
import AddItemModal from '../../components/trips/AddItemModal';
import ItemDetailView from '../../components/trips/ItemDetailView';
import Modal from '../../components/ui/Modal';

// Helpers for the live-update handlers below. Every event comes from the
// server after a write and also reaches the author's own tab (next to the
// refetch their save triggers), so handlers must be idempotent. They MERGE
// into the existing row because a broadcast carries the bare table row,
// without the per-viewer fields the list queries add (has_documents, loaded
// checklist items, ...). Ids are compared numerically: some payloads were
// built from URL params and arrive as strings.
const sameId = (a, b) => Number(a) === Number(b);
const upsertById = (list, row) => {
  if (!row) return list;
  const index = list.findIndex(x => sameId(x.id, row.id));
  if (index === -1) return [...list, row];
  const next = [...list];
  next[index] = { ...list[index], ...row };
  return next;
};

const TripDetail = () => {
  const { tripId } = useParams();
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const { t } = useTranslation();

  // Core state
  const [activeTab, setActiveTab] = useState('timeline');
  const [trip, setTrip] = useState(null);
  const [members, setMembers] = useState([]);
  const [transportation, setTransportation] = useState([]);
  const [lodging, setLodging] = useState([]);
  const [activities, setActivities] = useState([]);
  const [checklists, setChecklists] = useState([]);
  const [loading, setLoading] = useState(true);
  // Only the visible layout mounts its map (see hooks/useIsDesktop)
  const isDesktop = useIsDesktop();
  // Which trip's live data is currently on screen (see fetchTripData)
  const loadedTripRef = useRef(null);

  // Offline state
  const [isAvailableOffline, setIsAvailableOffline] = useState(false);
  const [isSavingOffline, setIsSavingOffline] = useState(false);
  const [offlineSavedAt, setOfflineSavedAt] = useState(null); // snapshot freshness (ISO)

  // Modal state
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isTransportModalOpen, setIsTransportModalOpen] = useState(false);
  const [isLodgingModalOpen, setIsLodgingModalOpen] = useState(false);
  const [isActivityModalOpen, setIsActivityModalOpen] = useState(false);
  const [isDocumentsModalOpen, setIsDocumentsModalOpen] = useState(false);

  // Selection state
  const [selectedTransportId, setSelectedTransportId] = useState(null);
  const [selectedLodgingId, setSelectedLodgingId] = useState(null);
  const [selectedActivityId, setSelectedActivityId] = useState(null);
  const [currentDocuments, setCurrentDocuments] = useState([]);
  const [currentReferenceType, setCurrentReferenceType] = useState('');
  const [currentReferenceId, setCurrentReferenceId] = useState(null);
  const [currentDocumentItemName, setCurrentDocumentItemName] = useState('');
  const [showDocumentPanel, setShowDocumentPanel] = useState(false);
  const [activityDefaultDate, setActivityDefaultDate] = useState(null);

  // Wizard state (replaces modals on desktop)
  const [showWizard, setShowWizard] = useState(false);
  const [wizardType, setWizardType] = useState(null); // 'activity' | 'lodging' | 'transport' | null = type chooser
  const [wizardItemId, setWizardItemId] = useState(null);

  // Mobile create flow: wizard-in-modal, optionally starting on the type chooser
  const [addModal, setAddModal] = useState(null); // { type, date } | null

  // Read-only item recap, opened by clicking a timeline/map card. inPanel is
  // decided at open time, mirroring the wizard's desktop-panel/mobile-modal
  // split. The item itself is derived from the lists so it stays fresh
  // through socket updates and post-edit refetches.
  const [detailItem, setDetailItem] = useState(null); // { type, id, inPanel } | null

  // Panel resize state. Rendered width is viewport-clamped so the resize
  // edge never disappears on a smaller monitor; the saved preference keeps
  // its full value (default wide enough for all four tabs without scrolling).
  const MIN_PANEL_WIDTH = 450;
  const MAX_PANEL_WIDTH = 800;
  const { panelWidth, setPanelWidth, persistPanelWidth } = usePanelWidth('tripPanelWidth', {
    min: MIN_PANEL_WIDTH,
    max: MAX_PANEL_WIDTH,
    defaultWidth: 560,
  });
  const [isResizing, setIsResizing] = useState(false);
  const containerRef = useRef(null);

  // "Just my plans" filter — hides items whose participant subset doesn't
  // include the viewer. Shared preference with the Today view.
  const [onlyMine, setOnlyMine] = useState(() => localStorage.getItem('onlyMyItems') === '1');
  const toggleOnlyMine = () => {
    setOnlyMine((prev) => {
      localStorage.setItem('onlyMyItems', prev ? '0' : '1');
      return !prev;
    });
  };

  // Mobile view state: 'details' (fullscreen details) | 'split' (default) | 'map' (fullscreen map)
  const [mobileViewState, setMobileViewState] = useState('split');
  const [mobileMapHeight] = useState(280); // Height of mobile map in pixels
  const mobileScrollRef = useRef(null);
  const lastScrollY = useRef(0);
  const scrollThreshold = 50; // Pixels before transitioning states
  const latchDragStartY = useRef(0);
  const isDraggingLatch = useRef(false);

  // Note: Share state is now managed in ShareModal component

  // Check if Mapbox token is available
  const hasMapboxToken = hasMapbox;

  // Online status (render-reactive; async fetchers use the isOnline() getter)
  const online = useOnlineStore((s) => s.isOnline);

  // Real-time update handlers
  const realtimeHandlers = useMemo(() => ({
    onActivityCreate: (activity) => setActivities(prev => upsertById(prev, activity)),
    onActivityUpdate: (activity) => setActivities(prev => upsertById(prev, activity)),
    onActivityDelete: (activityId) => setActivities(prev => prev.filter(a => !sameId(a.id, activityId))),
    onLodgingCreate: (item) => setLodging(prev => upsertById(prev, item)),
    onLodgingUpdate: (item) => setLodging(prev => upsertById(prev, item)),
    onLodgingDelete: (lodgingId) => setLodging(prev => prev.filter(l => !sameId(l.id, lodgingId))),
    onTransportCreate: (item) => setTransportation(prev => upsertById(prev, item)),
    onTransportUpdate: (item) => setTransportation(prev => upsertById(prev, item)),
    onTransportDelete: (transportId) => setTransportation(prev => prev.filter(tr => !sameId(tr.id, transportId))),
    onTripUpdate: (updatedTrip) => {
      setTrip(prev => (prev ? { ...prev, ...updatedTrip } : prev));
    },
    onMemberAdd: (member) => setMembers(prev => upsertById(prev, member)),
    onMemberRemove: (userId) => {
      setMembers(prev => prev.filter(m => !sameId(m.id, userId)));
    },
    onMemberRoleChange: ({ userId, role }) => {
      setMembers(prev => prev.map(m => sameId(m.id, userId) ? { ...m, role } : m));
    },
    // upsert keeps the `items` this client already loaded for the list
    onChecklistCreate: (checklist) => setChecklists(prev => upsertById(prev, checklist)),
    onChecklistUpdate: (checklist) => setChecklists(prev => upsertById(prev, checklist)),
    onChecklistDelete: (checklistId) => {
      setChecklists(prev => prev.filter(c => !sameId(c.id, checklistId)));
    },
    onChecklistItemToggle: (data) => {
      setChecklists(prev => prev.map(c => {
        if (!sameId(c.id, data.checklistId) || !c.items) return c;
        return {
          ...c,
          items: c.items.map(i => sameId(i.id, data.itemId)
            // The payload describes the OTHER member's tick: take the shared
            // progress from it but keep this user's own checkbox as it is.
            ? { ...i, ...data.item, current_user_status: i.current_user_status }
            : i)
        };
      }));
    },
    onChecklistItemCreate: (data) => {
      setChecklists(prev => prev.map(c => {
        if (!sameId(c.id, data.checklistId) || !c.items) return c;
        if (c.items.some(i => sameId(i.id, data.item.id))) return c;
        return {
          ...c,
          items: [...c.items, { current_user_status: 'pending', user_statuses: [], ...data.item }],
          total_items: (c.total_items || 0) + 1
        };
      }));
    },
    onChecklistItemDelete: (data) => {
      setChecklists(prev => prev.map(c => {
        if (!sameId(c.id, data.checklistId) || !c.items) return c;
        if (!c.items.some(i => sameId(i.id, data.itemId))) return c;
        return {
          ...c,
          items: c.items.filter(i => !sameId(i.id, data.itemId)),
          total_items: Math.max((c.total_items || 0) - 1, 0)
        };
      }));
    },
    onReconnect: () => catchUpRef.current(),
    // The owner removed this user from the trip while they had it open
    onAccessRevoked: (data) => {
      if (data?.tripId !== tripId) return;
      toast.error(t('trips.accessRevoked', 'You no longer have access to this trip'));
      navigate('/trips');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [tripId]);

  // Live updates: every event is broadcast by the server after the write
  // (including deletes), so this page only listens.
  useRealtimeUpdates(tripId, realtimeHandlers);

  // Catch up on what live updates could not deliver: after the socket
  // reconnects (events were missed while it was down) and when the page comes
  // back to the foreground (a phone suspends the connection in the pocket).
  const catchUpRef = useRef(() => {});
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') catchUpRef.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // Fetch trip data. The isStale flag guards against fast trip→trip
  // navigation: without it a slow response for the previous trip can
  // overwrite the new trip's state after its own fetch already resolved.
  useEffect(() => {
    let cancelled = false;
    const isStale = () => cancelled;
    fetchTripData(isStale);
    fetchChecklists(isStale);
    checkOfflineAvailability(isStale);
    return () => {
      cancelled = true;
    };
  }, [tripId]);

  const checkOfflineAvailability = async (isStale = () => false) => {
    const offlineTrip = await getTripOffline(tripId).catch(() => null);
    if (isStale()) return;
    setIsAvailableOffline(!!offlineTrip);
    setOfflineSavedAt(offlineTrip?.offlineSavedAt || null);
  };

  // Checklists with their items, for the offline snapshot. Returns null when
  // they could not all be fetched, so the caller keeps what it already had
  // instead of overwriting saved lists with nothing.
  const loadChecklistsForSnapshot = async () => {
    try {
      const cls = (await checklistAPI.getTripChecklists(tripId)).data.checklists || [];
      return await Promise.all(
        cls.map(async (checklist) => {
          const res = await checklistAPI.getChecklist(checklist.id);
          return { ...checklist, items: res.data.items || [] };
        })
      );
    } catch (error) {
      console.error('Error fetching checklists for offline snapshot:', error);
      return null;
    }
  };

  // Keep the offline snapshot fresh: whenever the trip is opened online and a
  // snapshot exists, silently bring it up to date — trip data, checklists and
  // documents (only files not yet on the device are downloaded).
  //
  // The "saved … ago" label is only moved forward when EVERY part made it.
  // After a partial refresh the newer data is stored, but the label keeps the
  // time of the last complete copy, so it never claims more than is there.
  const refreshOfflineSnapshot = async (data) => {
    try {
      const previous = await getTripOffline(tripId).catch(() => null);
      const freshChecklists = await loadChecklistsForSnapshot();

      let documentsComplete = false;
      try {
        const result = await syncTripDocumentsOffline(tripId);
        documentsComplete = result.failed === 0;
      } catch (error) {
        console.error('Error syncing documents for offline snapshot:', error);
      }

      const complete = freshChecklists !== null && documentsComplete;
      const savedAt = await saveTripOffline({
        id: tripId,
        ...data.trip,
        members: data.members,
        transportation: data.transportation,
        lodging: data.lodging,
        activities: data.activities,
        checklists: freshChecklists ?? previous?.checklists ?? [],
      }, complete ? {} : { savedAt: previous?.offlineSavedAt });
      setOfflineSavedAt(savedAt);
    } catch (error) {
      console.error('Error auto-refreshing offline snapshot:', error);
    }
  };

  const fetchChecklists = async (isStale = () => false) => {
    try {
      // When offline, checklists come from the offline snapshot in fetchTripData
      if (!isOnline()) {
        const offlineTrip = await getTripOffline(tripId);
        if (isStale()) return;
        if (offlineTrip) {
          setChecklists(offlineTrip.checklists || []);
          return;
        }
      }
      const response = await checklistAPI.getTripChecklists(tripId);
      if (isStale()) return;
      setChecklists(response.data.checklists || []);
    } catch (error) {
      console.error('Error fetching checklists:', error);
    }
  };

  const fetchTripData = async (isStale = () => false) => {
    try {
      // The full-page spinner is for the FIRST load of a trip only. This
      // function also runs after every save, and blanking the page each time
      // reset the scroll position, rebuilt both maps and closed open dialogs.
      if (loadedTripRef.current !== tripId) setLoading(true);

      const isOffline = !isOnline();
      const offlineAvailable = await isTripAvailableOffline(tripId);
      if (isStale()) return;
      setIsAvailableOffline(offlineAvailable);

      if (isOffline && offlineAvailable) {
        const offlineTrip = await getTripOffline(tripId);
        if (isStale()) return;
        if (offlineTrip) {
          setTrip(offlineTrip);
          setMembers(offlineTrip.members || []);
          setTransportation(offlineTrip.transportation || []);
          setLodging(offlineTrip.lodging || []);
          setActivities(offlineTrip.activities || []);
          setChecklists(offlineTrip.checklists || []);
          toast(t('offline.usingOfflineData', 'Using offline data'), {
            icon: <WifiOff size={16} />,
          });
          return;
        }
      }

      const response = await tripAPI.getTripById(tripId);
      if (isStale()) return;
      loadedTripRef.current = tripId;
      setTrip(response.data.trip);
      setMembers(response.data.members);
      setTransportation(response.data.transportation);
      setLodging(response.data.lodging);
      setActivities(response.data.activities);

      // Fire-and-forget snapshot refresh when one exists
      if (offlineAvailable) {
        refreshOfflineSnapshot(response.data);
      }
    } catch (error) {
      if (isStale()) return;
      console.error('Error fetching trip:', error);

      // A background refresh that fails leaves what is on screen alone
      if (loadedTripRef.current === tripId) return;

      // Use the saved copy whenever the trip cannot be loaded, whatever the
      // reason (no network, server down, server error) — except when the
      // server says this user may not see it, or that it no longer exists.
      const status = error.response?.status;
      if (![401, 403, 404].includes(status)) {
        const offlineTrip = await getTripOffline(tripId).catch(() => null);
        if (isStale()) return;
        if (offlineTrip) {
          setTrip(offlineTrip);
          setMembers(offlineTrip.members || []);
          setTransportation(offlineTrip.transportation || []);
          setLodging(offlineTrip.lodging || []);
          setActivities(offlineTrip.activities || []);
          setChecklists(offlineTrip.checklists || []);
          return;
        }
      }

      toast.error(t('errors.failedFetch'));
      navigate('/trips');
    } finally {
      if (!isStale()) {
        setLoading(false);
      }
    }
  };

  // Quiet reload used by the catch-up hooks above (reconnect / foreground).
  // Offline there is nothing to catch up with.
  catchUpRef.current = () => {
    if (!isOnline()) return;
    fetchTripData();
    fetchChecklists();
  };

  // Panel resize handlers
  const handleResizeStart = useCallback((e) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  const handleResizeMove = useCallback((e) => {
    if (!isResizing || !containerRef.current) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const newWidth = e.clientX - containerRect.left;
    const clampedWidth = Math.min(Math.max(newWidth, MIN_PANEL_WIDTH), MAX_PANEL_WIDTH);

    setPanelWidth(clampedWidth);
  }, [isResizing, MIN_PANEL_WIDTH, MAX_PANEL_WIDTH, setPanelWidth]);

  const handleResizeEnd = useCallback(() => {
    if (isResizing) {
      setIsResizing(false);
      persistPanelWidth();
    }
  }, [isResizing, persistPanelWidth]);

  // Attach global mouse events for resizing
  useEffect(() => {
    if (isResizing) {
      document.addEventListener('mousemove', handleResizeMove);
      document.addEventListener('mouseup', handleResizeEnd);
      // Add cursor style to body during resize
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    }

    return () => {
      document.removeEventListener('mousemove', handleResizeMove);
      document.removeEventListener('mouseup', handleResizeEnd);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing, handleResizeMove, handleResizeEnd]);

  // Mobile map scroll handling - 3 states: details, split, map
  const handleMobileScroll = useCallback((e) => {
    // Don't process scroll in fullscreen map mode or when dragging latch
    if (mobileViewState === 'map' || isDraggingLatch.current) return;

    const scrollTop = e.target.scrollTop;
    const scrollDelta = scrollTop - lastScrollY.current;

    // In split view
    if (mobileViewState === 'split') {
      // Scrolling down from top - go to fullscreen details
      if (scrollDelta > 0 && scrollTop > scrollThreshold) {
        setMobileViewState('details');
      }
    }
    // In details view
    else if (mobileViewState === 'details') {
      // Scrolling up near top - return to split
      if (scrollDelta < -10 && scrollTop < scrollThreshold) {
        setMobileViewState('split');
      }
    }

    lastScrollY.current = scrollTop;
  }, [scrollThreshold, mobileViewState]);

  // Touch handlers for detecting pull-up gesture when at top of scroll (to go from split to map)
  const panelTouchStartY = useRef(0);
  const isPanelDragging = useRef(false);

  const handlePanelTouchStart = useCallback((e) => {
    // Only track if in split mode and at top of scroll
    if (mobileViewState === 'split' && mobileScrollRef.current) {
      const scrollTop = mobileScrollRef.current.scrollTop;
      if (scrollTop <= 5) {
        panelTouchStartY.current = e.touches[0].clientY;
        isPanelDragging.current = true;
      }
    }
  }, [mobileViewState]);

  const handlePanelTouchMove = useCallback((e) => {
    if (!isPanelDragging.current || mobileViewState !== 'split') return;

    // Check if still at top
    if (mobileScrollRef.current && mobileScrollRef.current.scrollTop <= 5) {
      const currentY = e.touches[0].clientY;
      const deltaY = currentY - panelTouchStartY.current;

      // User is pulling down (finger moving down = positive delta = trying to reveal more map)
      if (deltaY > 60) {
        setMobileViewState('map');
        isPanelDragging.current = false;
      }
    } else {
      // User scrolled down, stop tracking
      isPanelDragging.current = false;
    }
  }, [mobileViewState]);

  const handlePanelTouchEnd = useCallback(() => {
    isPanelDragging.current = false;
  }, []);

  // Latch Drag Handlers for mobile split view - 3 states
  const handleLatchTouchStart = (e) => {
    latchDragStartY.current = e.touches[0].clientY;
    isDraggingLatch.current = true;
    e.stopPropagation(); // Prevent scroll
  };

  const handleLatchTouchMove = (e) => {
    if (!isDraggingLatch.current) return;
    e.preventDefault(); // Prevent scroll while dragging latch
  };

  const handleLatchTouchEnd = (e) => {
    if (!isDraggingLatch.current) return;
    const endY = e.changedTouches[0].clientY;
    const deltaY = endY - latchDragStartY.current;
    isDraggingLatch.current = false;

    // Dragged DOWN (positive delta) -> Go to next state (more map)
    if (deltaY > 50) {
      if (mobileViewState === 'details') {
        setMobileViewState('split');
        // Scroll to top when returning to split
        if (mobileScrollRef.current) {
          mobileScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
        }
      } else if (mobileViewState === 'split') {
        setMobileViewState('map');
      }
    }
    // Dragged UP (negative delta) -> Go to previous state (more details)
    else if (deltaY < -50) {
      if (mobileViewState === 'map') {
        setMobileViewState('split');
      } else if (mobileViewState === 'split') {
        setMobileViewState('details');
      }
    }
  };

  // Function to cycle mobile view states
  const cycleMobileView = () => {
    if (mobileViewState === 'details') {
      setMobileViewState('split');
      if (mobileScrollRef.current) {
        mobileScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else if (mobileViewState === 'split') {
      setMobileViewState('map');
    } else {
      setMobileViewState('split');
    }
  };

  // Permission helpers
  const canEdit = () => {
    if (!trip || !members || !user) return false;
    const userMember = members.find(m => m.id === user.id);
    return userMember && (userMember.role === 'owner' || userMember.role === 'editor');
  };

  const isOwner = () => {
    if (!trip || !members || !user) return false;
    const userMember = members.find(m => m.id === user.id);
    return userMember && userMember.role === 'owner';
  };

  // Live item behind the detail view; disappears (and closes the view) when
  // the item is deleted here or by another member
  const detailData = useMemo(() => {
    if (!detailItem) return null;
    const list = detailItem.type === 'transport'
      ? transportation
      : detailItem.type === 'lodging' ? lodging : activities;
    const item = list.find((i) => i.id === detailItem.id);
    return item ? { type: detailItem.type, item } : null;
  }, [detailItem, transportation, lodging, activities]);

  useEffect(() => {
    if (detailItem && !detailData) setDetailItem(null);
  }, [detailItem, detailData]);

  // Clicking an existing item opens its recap, not the edit wizard
  const openDetail = (type, id) => {
    const inPanel = window.innerWidth >= 768 && hasMapboxToken;
    if (inPanel) {
      setShowWizard(false);
      setShowDocumentPanel(false);
    }
    setDetailItem({ type, id, inPanel });
  };

  // Edit button in the recap → the existing wizard/modal flow. On the panel
  // path the recap stays mounted underneath, so closing the wizard lands
  // back on it; on the modal path the modals swap.
  const openEditFromDetail = () => {
    if (!detailData) return;
    const { type, item } = detailData;
    if (!detailItem.inPanel) setDetailItem(null);
    if (type === 'transport') handleOpenTransportModal(item.id);
    else if (type === 'lodging') handleOpenLodgingModal(item.id);
    else handleOpenActivityModal(item);
  };

  // Modal handlers - use wizard on desktop when map is available, otherwise use modals
  const handleOpenTransportModal = (transportId = null) => {
    // On desktop with map, use wizard; on mobile, use modal
    if (window.innerWidth >= 768 && hasMapboxToken) {
      setWizardType('transport');
      setWizardItemId(transportId);
      setShowWizard(true);
      setShowDocumentPanel(false);
      // Use trip start date as default when creating (not editing)
      if (!transportId) {
        setActivityDefaultDate(trip?.start_date || null);
      }
    } else {
      setSelectedTransportId(transportId);
      setIsTransportModalOpen(true);
    }
  };

  const handleOpenLodgingModal = (lodgingId = null) => {
    // On desktop with map, use wizard; on mobile, use modal
    if (window.innerWidth >= 768 && hasMapboxToken) {
      setWizardType('lodging');
      setWizardItemId(lodgingId);
      setShowWizard(true);
      setShowDocumentPanel(false);
      // Use trip start date as default when creating (not editing)
      if (!lodgingId) {
        setActivityDefaultDate(trip?.start_date || null);
      }
    } else {
      setSelectedLodgingId(lodgingId);
      setIsLodgingModalOpen(true);
    }
  };

  const handleOpenActivityModal = (activityOrDate = null) => {
    let itemId = null;
    let defaultDate = null;

    // If it's a date, set as default date for new activity
    if (activityOrDate instanceof Date || typeof activityOrDate === 'string') {
      defaultDate = activityOrDate;
    } else if (activityOrDate?.id) {
      // If it's an activity object, edit it
      itemId = activityOrDate.id;
    } else {
      // No specific date provided, use trip start date as default
      defaultDate = trip?.start_date || null;
    }

    // On desktop with map, use wizard; on mobile, use modal
    if (window.innerWidth >= 768 && hasMapboxToken) {
      setWizardType('activity');
      setWizardItemId(itemId);
      setActivityDefaultDate(defaultDate);
      setShowWizard(true);
      setShowDocumentPanel(false);
    } else {
      setSelectedActivityId(itemId);
      setActivityDefaultDate(defaultDate);
      setIsActivityModalOpen(true);
    }
  };

  // Per-day add from the timeline: presetType comes from a filtered tab
  // (transport/lodging), null opens the wizard on its type chooser
  const handleAddItem = (date = null, presetType = null) => {
    const defaultDate = date || trip?.start_date || null;
    setDetailItem(null); // creating something new — drop any open recap
    if (window.innerWidth >= 768 && hasMapboxToken) {
      setWizardType(presetType);
      setWizardItemId(null);
      setActivityDefaultDate(defaultDate);
      setShowWizard(true);
      setShowDocumentPanel(false);
    } else {
      setAddModal({ type: presetType, date: defaultDate });
    }
  };

  // Close wizard
  const handleCloseWizard = () => {
    setShowWizard(false);
    setWizardType(null);
    setWizardItemId(null);
    setActivityDefaultDate(null);
  };

  // Document handling
  const handleViewDocument = async (referenceType, item) => {
    // Close wizard if open - documents should replace the edit view
    if (showWizard) {
      handleCloseWizard();
    }

    // Close mobile modals if open - documents should replace the edit view
    if (isTransportModalOpen) setIsTransportModalOpen(false);
    if (isLodgingModalOpen) setIsLodgingModalOpen(false);
    if (isActivityModalOpen) setIsActivityModalOpen(false);

    try {
      setCurrentReferenceType(referenceType);
      setCurrentDocumentItemName(item.name || item.from_location || '');

      if (!isOnline() && isAvailableOffline) {
        const offlineDocs = await getDocumentsForReference(referenceType, item.id);
        if (offlineDocs?.length > 0) {
          setCurrentDocuments(offlineDocs);
          // On mobile use modal, on desktop use panel
          if (window.innerWidth >= 768 && hasMapboxToken) {
            setShowDocumentPanel(true);
          } else {
            setIsDocumentsModalOpen(true);
          }
          return;
        }
        toast.error(t('documents.notAvailableOffline', 'Documents not available offline'));
        return;
      }

      let documents = [];
      if (referenceType === 'transport') {
        const response = await transportAPI.getTransportation(item.id);
        documents = response.data.documents || [];
        setSelectedTransportId(item.id);
        setCurrentReferenceId(item.id);
      } else if (referenceType === 'lodging') {
        const response = await lodgingAPI.getLodging(item.id);
        documents = response.data.documents || [];
        setSelectedLodgingId(item.id);
        setCurrentReferenceId(item.id);
      } else if (referenceType === 'activity') {
        const response = await activityAPI.getActivity(item.id);
        documents = response.data.documents || [];
        setSelectedActivityId(item.id);
        setCurrentReferenceId(item.id);
      }

      if (documents.length === 0) {
        toast.error(t('documents.noDocuments', 'No documents found'));
        return;
      }

      setCurrentDocuments(documents);

      // On desktop with map, show document panel; on mobile, show modal
      if (window.innerWidth >= 768 && hasMapboxToken) {
        setShowDocumentPanel(true);
      } else {
        setIsDocumentsModalOpen(true);
      }
    } catch (error) {
      console.error('Error viewing documents:', error);
      toast.error(t('documents.viewFailed', 'Failed to load documents'));
    }
  };

  // Close document panel
  const handleCloseDocumentPanel = () => {
    setShowDocumentPanel(false);
    setCurrentDocuments([]);
    setCurrentDocumentItemName('');
    setCurrentReferenceId(null);
  };

  // Refresh documents after upload/delete
  const refreshDocuments = async () => {
    if (!currentReferenceType || !currentReferenceId) return;

    try {
      let documents = [];
      const refId = parseInt(currentReferenceId, 10);

      if (currentReferenceType === 'transport' || currentReferenceType === 'transportation') {
        const response = await transportAPI.getTransportation(refId);
        documents = response.data.documents || [];
        setTransportation(prev => prev.map(item =>
          item.id === refId ? { ...item, has_documents: documents.length } : item
        ));
      } else if (currentReferenceType === 'lodging') {
        const response = await lodgingAPI.getLodging(refId);
        documents = response.data.documents || [];
        setLodging(prev => prev.map(item =>
          item.id === refId ? { ...item, has_documents: documents.length } : item
        ));
      } else if (currentReferenceType === 'activity') {
        const response = await activityAPI.getActivity(refId);
        documents = response.data.documents || [];
        setActivities(prev => prev.map(item =>
          item.id === refId ? { ...item, has_documents: documents.length } : item
        ));
      }
      setCurrentDocuments(documents);
    } catch (error) {
      console.error('Error refreshing documents:', error);
    }
  };

  // Offline handling
  const handleSaveOffline = async () => {
    if (isAvailableOffline) {
      // Removing deletes the trip AND every downloaded document from this
      // device. Without a connection there is no way to get them back, which
      // is exactly when a stray tap on the "available offline" chip hurts.
      if (!isOnline()) {
        toast.error(t('offline.removeWhileOffline', 'You are offline — the saved copy is kept so you do not lose it.'));
        return;
      }
      if (!window.confirm(t('offline.removeConfirm', 'Remove this trip and its documents from this device? You can save it again while you are online.'))) {
        return;
      }
      try {
        setIsSavingOffline(true);
        await removeTripOffline(tripId);
        setIsAvailableOffline(false);
        setOfflineSavedAt(null);
        toast.success(t('offline.removed', 'Removed from offline storage'));
      } catch {
        toast.error(t('offline.removeFailed', 'Failed to remove offline data'));
      } finally {
        setIsSavingOffline(false);
      }
    } else {
      try {
        setIsSavingOffline(true);

        // Snapshot checklists with their items so they can be browsed offline
        const checklistsWithItems = (await loadChecklistsForSnapshot()) ?? checklists;

        await saveTripOffline({
          id: tripId,
          ...trip,
          members,
          transportation,
          lodging,
          activities,
          checklists: checklistsWithItems,
        });

        // Download every attached document (shared + own personal) into IndexedDB
        let docCount = 0;
        let docErrors = 0;
        try {
          const result = await syncTripDocumentsOffline(tripId);
          docCount = result.stored;
          docErrors = result.failed;
        } catch (error) {
          docErrors++;
          console.error('Error fetching trip documents for offline save:', error);
        }

        // Ask the browser not to evict this data under storage pressure
        navigator.storage?.persist?.().catch(() => {});

        setIsAvailableOffline(true);
        setOfflineSavedAt(new Date().toISOString());
        if (docErrors > 0) {
          toast.success(t('offline.savedPartialDocs', 'Saved for offline use ({{count}} documents, some could not be downloaded)', { count: docCount }));
        } else if (docCount > 0) {
          toast.success(t('offline.savedWithDocs', 'Saved for offline use with {{count}} documents', { count: docCount }));
        } else {
          toast.success(t('offline.saved', 'Saved for offline use'));
        }
      } catch {
        toast.error(t('offline.saveFailed', 'Failed to save for offline'));
      } finally {
        setIsSavingOffline(false);
      }
    }
  };


  // Participant filtering. An item with no participant subset belongs to
  // everyone; the toggle only appears once some item targets a subset.
  const isMineItem = useCallback(
    (item) => !item.participant_ids?.length || item.participant_ids.includes(user?.id),
    [user?.id]
  );
  const hasSubsetItems = useMemo(
    () => [...transportation, ...lodging, ...activities].some((i) => i.participant_ids?.length > 0),
    [transportation, lodging, activities]
  );

  // Your own last day (set in the Share modal when you leave before the
  // group). With "Just my plans" on, the timeline and date visuals stop
  // there instead of at the trip's official end.
  const myEndDate = useMemo(() => {
    const me = members.find((m) => m.id === user?.id);
    return me?.end_date ? dayjs(me.end_date).format('YYYY-MM-DD') : null;
  }, [members, user?.id]);
  const personalEndActive = !!(
    onlyMine && myEndDate && trip?.end_date &&
    myEndDate < dayjs(trip.end_date).format('YYYY-MM-DD')
  );
  const visibleTransportation = useMemo(
    () => (onlyMine ? transportation.filter(isMineItem) : transportation),
    [onlyMine, transportation, isMineItem]
  );
  const visibleLodging = useMemo(
    () => (onlyMine ? lodging.filter(isMineItem) : lodging),
    [onlyMine, lodging, isMineItem]
  );
  const visibleActivities = useMemo(
    () => (onlyMine ? activities.filter(isMineItem) : activities),
    [onlyMine, activities, isMineItem]
  );

  // Small pill under the tabs toggling the participant filter. Also shown
  // when you have a custom end date — the toggle clamps the timeline then.
  const renderOnlyMineToggle = () => {
    if (!hasSubsetItems && !myEndDate) return null;
    if (!['timeline', 'transport', 'lodging'].includes(activeTab)) return null;
    return (
      <div className="px-4 pt-2 flex justify-end">
        <button
          onClick={toggleOnlyMine}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-xs font-medium transition-colors ${onlyMine
            ? 'border-accent bg-accent/10 text-accent'
            : 'border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:border-gray-300 dark:hover:border-gray-500'
            }`}
        >
          <UserCheck className="w-3.5 h-3.5" />
          {t('participants.onlyMine', 'Just my plans')}
        </button>
      </div>
    );
  };

  // Tab definitions
  const tabs = [
    { id: 'timeline', label: t('trips.timeline', 'Timeline'), count: visibleActivities.length },
    { id: 'transport', label: t('transportation.title', 'Transport'), count: visibleTransportation.length },
    { id: 'lodging', label: t('lodging.title', 'Lodging'), count: visibleLodging.length },
    { id: 'checklist', label: t('checklists.title', 'Checklists'), count: checklists.length },
  ];

  // Loading state
  if (loading) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-accent border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-gray-500">{t('common.loading', 'Loading...')}</span>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Mobile layout with map */}
      <div className="md:hidden h-full flex flex-col overflow-hidden relative">
        {/* Mobile Map Container - fixed at top, hidden in details-only mode */}
        {hasMapboxToken && mobileViewState !== 'details' && (
          <div
            className="absolute top-0 left-0 right-0 z-0 transition-all duration-300 ease-out"
            style={{
              height: mobileViewState === 'map' ? '100%' : `${mobileMapHeight}px`,
            }}
          >
            {!isDesktop && (
            <TripMap
              trip={trip}
              activities={visibleActivities}
              transportation={visibleTransportation}
              lodging={visibleLodging}
              onActivityClick={(activity) => openDetail('activity', activity?.id)}
              selectedActivityId={selectedActivityId}
              focusCategory={activeTab === 'transport' ? 'transport' : activeTab === 'lodging' ? 'lodging' : null}
              compact={mobileViewState === 'split'} // Full controls when in map mode
            />
            )}
          </div>
        )}

        {/* Mobile Content Panel - scrollable, floats over map */}
        <div
          ref={mobileScrollRef}
          onScroll={handleMobileScroll}
          onTouchStart={handlePanelTouchStart}
          onTouchMove={handlePanelTouchMove}
          onTouchEnd={handlePanelTouchEnd}
          className={`flex-1 z-10 transition-all duration-300 ease-out ${mobileViewState !== 'details' ? 'shadow-[0_-4px_20px_rgba(0,0,0,0.15)]' : ''}`}
          style={{
            marginTop: mobileViewState === 'map'
              ? 'calc(100vh - 160px)' // Leave 160px visible at bottom in fullscreen map mode
              : mobileViewState === 'split'
                ? `${mobileMapHeight - 20}px` // Overlap map slightly
                : '0', // Full details
            borderTopLeftRadius: (hasMapboxToken && mobileViewState !== 'details') ? '24px' : '0',
            borderTopRightRadius: (hasMapboxToken && mobileViewState !== 'details') ? '24px' : '0',
            overflow: mobileViewState === 'map' ? 'hidden' : 'auto', // Disable scroll in fullscreen map
            zIndex: 10
          }}
        >
          <div className="bg-white dark:bg-gray-800 min-h-full">
            {/* Latch indicator - drag to switch views - always visible when map is available */}
            {hasMapboxToken && (
              <div
                className="flex justify-center py-3 touch-none flex-shrink-0 cursor-grab active:cursor-grabbing"
                onTouchStart={handleLatchTouchStart}
                onTouchMove={handleLatchTouchMove}
                onTouchEnd={handleLatchTouchEnd}
              >
                <div className="w-16 h-1.5 bg-gray-400 dark:bg-gray-500 rounded-full" />
              </div>
            )}

            {/* Back button - mobile */}
            <div className="px-4 py-2 border-b border-gray-100 dark:border-gray-700 flex items-center justify-between">
              <Link
                to="/trips"
                className="inline-flex items-center text-sm text-gray-600 dark:text-gray-400"
              >
                <ArrowLeft className="mr-1 h-4 w-4" />
                {t('common.back', 'Back')}
              </Link>

              {/* Map toggle button - cycles through states */}
              {hasMapboxToken && (
                <button
                  onClick={cycleMobileView}
                  className={`p-1.5 rounded-lg transition-colors ${mobileViewState === 'map'
                    ? 'bg-accent text-white'
                    : mobileViewState === 'details'
                      ? 'bg-gray-200 dark:bg-gray-600 text-gray-500 dark:text-gray-400'
                      : 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                    }`}
                  title={
                    mobileViewState === 'map'
                      ? t('trips.hideMap', 'Hide map')
                      : mobileViewState === 'details'
                        ? t('trips.showMap', 'Show map')
                        : t('trips.expandMap', 'Expand map')
                  }
                >
                  <Map className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Trip header */}
            <TripPanelHeader
              trip={trip}
              members={members}
              isAvailableOffline={isAvailableOffline}
              isSavingOffline={isSavingOffline}
              offlineSavedAt={offlineSavedAt}
              onShare={() => setIsShareModalOpen(true)}
              onSaveOffline={handleSaveOffline}
              currentUserId={user?.id}
              onTripChange={setTrip}
              canEdit={canEdit()}
              endDateOverride={personalEndActive ? myEndDate : null}
            />

            {/* Tab navigation */}
            <TabNav
              activeTab={activeTab}
              onChange={setActiveTab}
              tabs={tabs}
            />
            {renderOnlyMineToggle()}

            {/* Tab content */}
            <div className="min-h-[50vh]">
              {['timeline', 'transport', 'lodging'].includes(activeTab) && (
                <TripTimeline
                  trip={trip}
                  transportation={visibleTransportation}
                  lodging={visibleLodging}
                  activities={visibleActivities}
                  allTransportation={transportation}
                  allLodging={lodging}
                  allActivities={activities}
                  currentUserId={user?.id}
                  members={members}
                  endDateOverride={personalEndActive ? myEndDate : null}
                  categoryFilter={activeTab === 'timeline' ? null : activeTab}
                  onTransportClick={(item) => openDetail('transport', item?.id)}
                  onLodgingClick={(item) => openDetail('lodging', item?.id)}
                  onActivityClick={(activity) => openDetail('activity', activity?.id)}
                  onAddItem={(date) => handleAddItem(date, activeTab === 'timeline' ? null : activeTab)}
                  onDocumentClick={handleViewDocument}
                  canEdit={canEdit()}
                />
              )}

              {activeTab === 'checklist' && (
                <div className="p-4">
                  <TripChecklist
                    tripId={tripId}
                    canEdit={canEdit()}
                    checklists={checklists}
                    onChange={setChecklists}
                    isOfflineMode={!online && isAvailableOffline}
                  />
                </div>
              )}
            </div>

            {/* Budget widget */}
            <BudgetWidget tripId={tripId} canEdit={canEdit()} />

            {/* Members footer */}
            <TripMembers
              members={members}
              onManageAccess={() => setIsShareModalOpen(true)}
              onAddMember={() => setIsShareModalOpen(true)}
              canManage={isOwner()}
            />
          </div>
        </div>
      </div>

      {/* Desktop layout - unchanged */}
      <div ref={containerRef} className="hidden md:flex h-full overflow-hidden">
        {/* Left Panel - Trip Timeline */}
        <div
          className="trip-left-panel w-full md:w-auto bg-white dark:bg-gray-800 border-r border-gray-100 dark:border-gray-700 flex flex-col min-h-0 flex-shrink-0"
          style={{
            // CSS variable for panel width - used by media query
            '--panel-width': hasMapboxToken ? `${panelWidth}px` : '100%',
          }}
        >
          {/* Responsive style for panel width */}
          <style>{`
            @media (min-width: 768px) {
              .trip-left-panel {
                width: var(--panel-width) !important;
              }
            }
          `}</style>
          {/* Back button - mobile only */}
          <div className="md:hidden px-4 py-2 border-b border-gray-100 dark:border-gray-700 flex-shrink-0">
            <Link
              to="/trips"
              className="inline-flex items-center text-sm text-gray-600 dark:text-gray-400"
            >
              <ArrowLeft className="mr-1 h-4 w-4" />
              {t('common.back', 'Back')}
            </Link>
          </div>

          {/* Trip header */}
          <div className="flex-shrink-0">
            <TripPanelHeader
              trip={trip}
              members={members}
              isAvailableOffline={isAvailableOffline}
              isSavingOffline={isSavingOffline}
              offlineSavedAt={offlineSavedAt}
              onShare={() => setIsShareModalOpen(true)}
              onSaveOffline={handleSaveOffline}
              currentUserId={user?.id}
              onTripChange={setTrip}
              canEdit={canEdit()}
              endDateOverride={personalEndActive ? myEndDate : null}
            />
          </div>

          {/* Tab navigation */}
          <div className="flex-shrink-0">
            <TabNav
              activeTab={activeTab}
              onChange={setActiveTab}
              tabs={tabs}
            />
            {renderOnlyMineToggle()}
          </div>

          {/* Tab content */}
          <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
            {['timeline', 'transport', 'lodging'].includes(activeTab) && (
              <TripTimeline
                trip={trip}
                transportation={visibleTransportation}
                lodging={visibleLodging}
                activities={visibleActivities}
                allTransportation={transportation}
                allLodging={lodging}
                allActivities={activities}
                currentUserId={user?.id}
                members={members}
                endDateOverride={personalEndActive ? myEndDate : null}
                categoryFilter={activeTab === 'timeline' ? null : activeTab}
                onTransportClick={(item) => openDetail('transport', item?.id)}
                onLodgingClick={(item) => openDetail('lodging', item?.id)}
                onActivityClick={(activity) => openDetail('activity', activity?.id)}
                onAddItem={(date) => handleAddItem(date, activeTab === 'timeline' ? null : activeTab)}
                onDocumentClick={handleViewDocument}
                canEdit={canEdit()}
              />
            )}

            {activeTab === 'checklist' && (
              <div className="p-4">
                <TripChecklist
                  tripId={tripId}
                  canEdit={canEdit()}
                  checklists={checklists}
                  onChange={setChecklists}
                  isOfflineMode={!online && isAvailableOffline}
                />
              </div>
            )}
          </div>

          {/* Budget widget */}
          <div className="flex-shrink-0">
            <BudgetWidget tripId={tripId} canEdit={canEdit()} />
          </div>

          {/* Members footer */}
          <div className="flex-shrink-0">
            <TripMembers
              members={members}
              onManageAccess={() => setIsShareModalOpen(true)}
              onAddMember={() => setIsShareModalOpen(true)}
              canManage={isOwner()}
            />
          </div>
        </div>

        {/* Resize Handle - only show when map is visible */}
        {hasMapboxToken && (
          <div
            className="hidden md:flex w-1 bg-gray-200 dark:bg-gray-700 hover:bg-accent hover:w-1.5 cursor-col-resize transition-all duration-150 flex-shrink-0 group relative"
            onMouseDown={handleResizeStart}
          >
            {/* Visual indicator on hover */}
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-12 rounded-full bg-gray-400 dark:bg-gray-500 opacity-0 group-hover:opacity-100 transition-opacity" />
          </div>
        )}

        {/* Right Panel - Wizard, Documents, or Map */}
        {hasMapboxToken && (
          <div className="hidden md:flex flex-1 h-full relative min-w-0">
            {showWizard ? (
              <ItemWizard
                key={`${wizardType}-${wizardItemId || 'create'}`}
                type={wizardType}
                itemId={wizardItemId}
                tripId={tripId}
                defaultDate={activityDefaultDate}
                tripStartDate={trip?.start_date}
                tripEndDate={trip?.end_date}
                members={members}
                onSuccess={() => {
                  fetchTripData();
                  handleCloseWizard();
                }}
                onClose={handleCloseWizard}
              />
            ) : showDocumentPanel ? (
              <DocumentPanel
                documents={currentDocuments}
                referenceType={currentReferenceType}
                referenceId={currentReferenceId}
                tripId={tripId}
                itemName={currentDocumentItemName}
                isOfflineMode={!online && isAvailableOffline}
                onClose={handleCloseDocumentPanel}
                onDocumentsChange={refreshDocuments}
                canEdit={canEdit()}
              />
            ) : detailData && detailItem?.inPanel ? (
              <ItemDetailView
                type={detailData.type}
                item={detailData.item}
                members={members}
                canEdit={canEdit()}
                onEdit={openEditFromDetail}
                onClose={() => setDetailItem(null)}
                onDocumentClick={handleViewDocument}
              />
            ) : isDesktop ? (
              <TripMap
                trip={trip}
                activities={visibleActivities}
                transportation={visibleTransportation}
                lodging={visibleLodging}
                onActivityClick={(activity) => openDetail('activity', activity?.id)}
                selectedActivityId={selectedActivityId}
                focusCategory={activeTab === 'transport' ? 'transport' : activeTab === 'lodging' ? 'lodging' : null}
              />
            ) : null}
          </div>
        )}
      </div>

      {/* Item recap modal (mobile / no-map desktop; the map layout uses the
          right panel instead) */}
      <Modal
        isOpen={!!detailData && !detailItem?.inPanel}
        onClose={() => setDetailItem(null)}
        size="lg"
        noPadding
      >
        <div className="h-[80vh] max-h-[700px]">
          {detailData && (
            <ItemDetailView
              type={detailData.type}
              item={detailData.item}
              members={members}
              canEdit={canEdit()}
              onEdit={openEditFromDetail}
              onClose={() => setDetailItem(null)}
              onDocumentClick={handleViewDocument}
            />
          )}
        </div>
      </Modal>

      {/* Modals - shared between mobile and desktop */}
      <TransportModal
        isOpen={isTransportModalOpen}
        onClose={() => setIsTransportModalOpen(false)}
        tripId={tripId}
        transportId={selectedTransportId}
        tripStartDate={trip?.start_date}
        tripEndDate={trip?.end_date}
        members={members}
        onSuccess={fetchTripData}
      />

      <LodgingModal
        isOpen={isLodgingModalOpen}
        onClose={() => setIsLodgingModalOpen(false)}
        tripId={tripId}
        lodgingId={selectedLodgingId}
        tripStartDate={trip?.start_date}
        tripEndDate={trip?.end_date}
        members={members}
        onSuccess={fetchTripData}
      />

      <ActivityModal
        isOpen={isActivityModalOpen}
        onClose={() => {
          setIsActivityModalOpen(false);
          setActivityDefaultDate(null);
        }}
        tripId={tripId}
        activityId={selectedActivityId}
        defaultDate={activityDefaultDate}
        tripStartDate={trip?.start_date}
        tripEndDate={trip?.end_date}
        members={members}
        onSuccess={fetchTripData}
      />

      {/* Create-from-timeline modal (mobile) — starts on the type chooser
          unless a filtered tab preset the type */}
      <AddItemModal
        isOpen={!!addModal}
        onClose={() => setAddModal(null)}
        tripId={tripId}
        type={addModal?.type || null}
        defaultDate={addModal?.date || null}
        tripStartDate={trip?.start_date}
        tripEndDate={trip?.end_date}
        members={members}
        onSuccess={() => {
          fetchTripData();
          setAddModal(null);
        }}
      />

      <DocumentsModal
        isOpen={isDocumentsModalOpen}
        onClose={() => setIsDocumentsModalOpen(false)}
        documents={currentDocuments}
        tripId={tripId}
        isOfflineMode={!online && isAvailableOffline}
        onDocumentsChange={refreshDocuments}
        canEdit={canEdit()}
      />

      {/* Share Modal */}
      <ShareModal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        trip={trip}
        members={members}
        tripId={tripId}
        onUpdate={fetchTripData}
        currentUserId={user?.id}
      />
    </>
  );
};

export default TripDetail;

