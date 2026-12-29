// client/src/components/trips/TripTimeline.jsx
import React, { useState } from 'react';
import i18n from '../../i18n';
import { formatDate, findItemsOutsideTrip } from '../../utils/dateUtils';
import {
  Plus, MapPin, Clock, Calendar, Ticket, FileText,
  ChevronDown, ChevronRight, Plane, Train, Bus, Car, Ship, MoreHorizontal, Bed, Coffee
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import { displayTime, effectiveTime } from '../../utils/timeFormat';
import ParticipantAvatars from './ParticipantAvatars';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import isSameOrBefore from 'dayjs/plugin/isSameOrBefore';

dayjs.extend(isSameOrAfter);
dayjs.extend(isSameOrBefore);

// Get the appropriate icon component for a transport type
const getTransportIcon = (type, className) => {
  switch (type?.toLowerCase()) {
    case 'flight': return <Plane className={className} />;
    case 'train': return <Train className={className} />;
    case 'bus': return <Bus className={className} />;
    case 'car': return <Car className={className} />;
    case 'ship': case 'ferry': return <Ship className={className} />;
    default: return <MoreHorizontal className={className} />;
  }
};

// A transport belongs to a day when it departs, arrives, or spans it
const transportTouchesDay = (transport, dateStr) => {
  const depDate = dayjs(transport.departure_date).format('YYYY-MM-DD');
  const arrDate = transport.arrival_date ? dayjs(transport.arrival_date).format('YYYY-MM-DD') : depDate;
  return depDate === dateStr || arrDate === dateStr || (depDate < dateStr && arrDate > dateStr);
};

// Format transport time range, adding dates when departure/arrival are on
// different days. Times go through displayTime: exact clock values render in
// the user's 12h/24h preference, free text shows verbatim.
const formatTransportTime = (transport) => {
  const dep = displayTime(transport.departure_time_exact, transport.departure_time);
  const arr = displayTime(transport.arrival_time_exact, transport.arrival_time);
  if (!dep) return transport.type || i18n.t('wizard.kindTransport', 'Transport');
  if (!arr) return dep;

  const sameDay = !transport.arrival_date || transport.departure_date === transport.arrival_date;
  if (sameDay) return `${dep} → ${arr}`;

  const depDay = formatDate(transport.departure_date, 'D MMM');
  const arrDay = formatDate(transport.arrival_date, 'D MMM');
  return `(${depDay}) ${dep} → (${arrDay}) ${arr}`;
};

// Activity card component
const ActivityCard = ({ activity, onClick, onDocumentClick, members }) => {
  return (
    <div
      onClick={() => onClick?.(activity)}
      className="group bg-white dark:bg-gray-800 border border-gray-100 dark:border-gray-700 rounded-xl p-3 cursor-pointer hover:shadow-md hover:border-accent/30 transition-all duration-200 overflow-hidden"
    >
      <div className="flex gap-3">
        {/* Time badge */}
        {(activity.time_exact || activity.time) && (
          <div className="flex-shrink-0 w-14 text-center">
            <span className="text-sm font-medium text-gray-900 dark:text-white">
              {displayTime(activity.time_exact, activity.time)}
            </span>
          </div>
        )}

        {/* Content */}
        <div className="flex-1 min-w-0">
          <h4 className="font-medium text-gray-900 dark:text-white truncate group-hover:text-accent transition-colors">
            {activity.name}
          </h4>

          {activity.location && (
            <p className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-1 mt-0.5">
              <MapPin className="w-3 h-3 flex-shrink-0" />
              <span className="truncate">{activity.location}</span>
            </p>
          )}

          {activity.confirmation_code && (
            <p className="text-xs text-gray-400 dark:text-gray-500 flex items-center gap-1 mt-1">
              <Ticket className="w-3 h-3" />
              {activity.confirmation_code}
            </p>
          )}

          {activity.participant_ids?.length > 0 && (
            <div className="mt-1.5">
              <ParticipantAvatars ids={activity.participant_ids} members={members} />
            </div>
          )}
        </div>

        {/* Document indicator */}
        {activity.has_documents > 0 && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDocumentClick?.('activity', activity);
            }}
            className="flex-shrink-0 px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-900/20 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors flex items-center gap-1.5 border border-amber-200 dark:border-amber-800"
          >
            <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
              {activity.has_documents}
            </span>
          </button>
        )}
      </div>

      {/* Banner image if exists */}
      {activity.banner_image && (
        <div className="mt-2 rounded-lg overflow-hidden h-20">
          <img
            src={activity.banner_image}
            alt={activity.name}
            className="w-full h-full object-cover"
          />
        </div>
      )}
    </div>
  );
};

// Transport mini card
const TransportMini = ({ transport, onClick, onDocumentClick, members }) => (
  <div
    onClick={() => onClick?.(transport)}
    className="flex items-center gap-3 p-2 bg-blue-50 dark:bg-blue-900/20 rounded-lg cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-900/30 transition-colors overflow-hidden"
  >
    <div className="w-8 h-8 rounded-lg bg-blue-100 dark:bg-blue-900/50 flex items-center justify-center">
      {getTransportIcon(transport.type, "w-4 h-4 text-blue-600 dark:text-blue-400")}
    </div>
    <div className="flex-1 min-w-0">
      <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
        {transport.company || `${transport.from_location} → ${transport.to_location}`}
      </p>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {formatTransportTime(transport)}
      </p>
    </div>
    <ParticipantAvatars ids={transport.participant_ids} members={members} />
    {transport.has_documents > 0 && (
      <button
        onClick={(e) => {
          e.stopPropagation();
          onDocumentClick?.('transport', transport);
        }}
        className="flex-shrink-0 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors flex items-center gap-1 border border-amber-200 dark:border-amber-800"
      >
        <FileText className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
        <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
          {transport.has_documents}
        </span>
      </button>
    )}
  </div>
);

// Lodging mini card
const LodgingMini = ({ lodging, onClick, onDocumentClick, members }) => {
  const { t } = useTranslation();
  const nights = dayjs(lodging.check_out).diff(dayjs(lodging.check_in), 'day');

  return (
    <div
      onClick={() => onClick?.(lodging)}
      className="flex items-center gap-3 p-2 bg-emerald-50 dark:bg-emerald-900/20 rounded-lg cursor-pointer hover:bg-emerald-100 dark:hover:bg-emerald-900/30 transition-colors overflow-hidden"
    >
      <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-900/50 flex items-center justify-center">
        <Bed className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
          {lodging.name}
        </p>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          {nights} {nights === 1 ? t('common.night', 'night') : t('common.nights', 'nights')}
        </p>
      </div>
      <ParticipantAvatars ids={lodging.participant_ids} members={members} />
      {lodging.has_documents > 0 && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDocumentClick?.('lodging', lodging);
          }}
          className="flex-shrink-0 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/20 hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors flex items-center gap-1 border border-amber-200 dark:border-amber-800"
        >
          <FileText className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
          <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
            {lodging.has_documents}
          </span>
        </button>
      )}
    </div>
  );
};

// Timeline icon button component for transport/lodging indicators
const TimelineIcon = ({ type, items, onClick, tooltip }) => {
  const isTransport = type === 'transport';
  const isCheckout = type === 'checkout';
  const count = Array.isArray(items) ? items.length : (items ? 1 : 0);

  if (count === 0) return null;

  const handleClick = (e) => {
    e.stopPropagation();
    if (Array.isArray(items)) {
      // For multiple items, click the first one (or show a picker)
      onClick?.(items[0]);
    } else {
      onClick?.(items);
    }
  };

  // Determine colors based on type
  const getStyles = () => {
    if (isTransport) {
      return 'bg-blue-100 dark:bg-blue-900/40 hover:bg-blue-200 dark:hover:bg-blue-900/60';
    }
    if (isCheckout) {
      return 'bg-orange-100 dark:bg-orange-900/40 hover:bg-orange-200 dark:hover:bg-orange-900/60';
    }
    // Check-in (lodging)
    return 'bg-emerald-100 dark:bg-emerald-900/40 hover:bg-emerald-200 dark:hover:bg-emerald-900/60';
  };

  const getIconColor = () => {
    if (isTransport) return 'text-blue-600 dark:text-blue-400';
    if (isCheckout) return 'text-orange-600 dark:text-orange-400';
    return 'text-emerald-600 dark:text-emerald-400';
  };

  const getBadgeColor = () => {
    if (isTransport) return 'bg-blue-500 text-white';
    if (isCheckout) return 'bg-orange-500 text-white';
    return 'bg-emerald-500 text-white';
  };

  return (
    <button
      onClick={handleClick}
      className={`
        relative flex items-center justify-center w-7 h-7 rounded-full
        transition-all duration-200 group
        hover:scale-110 hover:shadow-md
        ${getStyles()}
      `}
      title={tooltip}
    >
      {isTransport ? (
        getTransportIcon(
          Array.isArray(items) ? items[0]?.type : items?.type,
          `w-3.5 h-3.5 ${getIconColor()}`
        )
      ) : (
        <Bed className={`w-3.5 h-3.5 ${getIconColor()}`} />
      )}
      {/* Count badge for multiple items */}
      {count > 1 && (
        <span className={`
          absolute -top-1 -right-1 w-4 h-4 text-[10px] font-bold rounded-full
          flex items-center justify-center
          ${getBadgeColor()}
        `}>
          {count}
        </span>
      )}
    </button>
  );
};

// Multiple transport picker dropdown
const TransportPicker = ({ transports, onSelect, onClose }) => {
  const { t } = useTranslation();

  return (
    <div className="absolute left-0 top-full mt-1 z-50 bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 py-1 min-w-[200px]">
      <div className="px-3 py-1.5 text-xs font-medium text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700">
        {t('transport.selectTransport', 'Select transport')}
      </div>
      {transports.map((transport, index) => (
        <button
          key={transport.id || index}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(transport);
            onClose();
          }}
          className="w-full px-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700/50 flex items-center gap-2 transition-colors"
        >
          {getTransportIcon(transport.type, "w-4 h-4 text-blue-500 dark:text-blue-400 flex-shrink-0")}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
              {transport.company || `${transport.from_location} → ${transport.to_location}`}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {formatTransportTime(transport)}
            </p>
          </div>
        </button>
      ))}
    </div>
  );
};

// Day group component
const DayGroup = ({
  date,
  dayNumber,
  activities,
  transports = [],
  lodgingCheckIns = [],
  lodgingCheckouts = [],
  isToday,
  isPast,
  onActivityClick,
  onTransportClick,
  onLodgingClick,
  onAddItem,
  onDocumentClick,
  canEdit,
  members,
  hasAny,
  hasMine,
  categoryFilter = null // null = full timeline, 'transport' | 'lodging' = filtered view
}) => {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(true);

  const showActivities = !categoryFilter;
  const showTransports = !categoryFilter || categoryFilter === 'transport';
  const showLodging = !categoryFilter || categoryFilter === 'lodging';

  const hasContent = showActivities && activities.length > 0;
  const hasTransports = showTransports && transports.length > 0;
  const hasLodging = showLodging && lodgingCheckIns.length > 0;
  const hasLodgingCheckout = showLodging && lodgingCheckouts.length > 0;
  const hasAnyContent = hasContent || hasTransports || hasLodging || hasLodgingCheckout;

  const addLabel = categoryFilter === 'transport'
    ? t('transportation.add', 'Add transport')
    : categoryFilter === 'lodging'
      ? t('lodging.add', 'Add lodging')
      : t('timeline.addToDay', 'Add to this day');

  return (
    <div className="relative">
      {/* Connector line */}
      <div className="absolute left-[19px] top-10 bottom-0 w-0.5 bg-gray-200 dark:bg-gray-700" />

      <div className="flex gap-4">
        {/* Day circle. Color states (from the unfiltered lists): accent tint
            = the day has plans that include you, dashed dim accent = only
            plans you're not part of, muted gray = free day. */}
        <div className={`
          relative z-10 w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0
          transition-all duration-300 border-2
          ${isToday
            ? 'bg-accent text-white border-accent ring-4 ring-accent/20'
            : isPast
              ? 'bg-gray-200 dark:bg-gray-700 text-gray-500 dark:text-gray-400 border-gray-300 dark:border-gray-600'
              : hasMine
                ? 'bg-accent/10 text-accent border-accent/50'
                : hasAny
                  ? 'bg-transparent text-accent/60 border-accent/40 border-dashed'
                  : 'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500 border-gray-200 dark:border-gray-600'
          }
        `}>
          <span className="text-sm font-semibold">{dayNumber}</span>
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0 pb-6 overflow-hidden">
          {/* Date header */}
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex items-center gap-2 mb-3 group"
          >
            <h3 className={`
              font-medium
              ${isToday
                ? 'text-accent'
                : 'text-gray-900 dark:text-white'
              }
            `}>
              {formatDate(date, 'dddd, MMM D')}
            </h3>
            {isToday && (
              <span className="text-xs px-2 py-0.5 bg-accent/10 text-accent rounded-full">
                {t('common.today', 'Today')}
              </span>
            )}
            {hasAnyContent && (
              <span className="text-gray-400 group-hover:text-gray-600 dark:group-hover:text-gray-300 transition-colors">
                {isExpanded ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
              </span>
            )}
          </button>

          {isExpanded && (
            <div className="space-y-2">
              {/* Lodging checkouts (orange) - show first */}
              {showLodging && lodgingCheckouts.map(checkout => (
                <div
                  key={`out-${checkout.id}`}
                  onClick={() => onLodgingClick?.(checkout)}
                  className="flex items-center gap-2 px-2 py-1.5 bg-orange-50 dark:bg-orange-900/20 rounded-lg cursor-pointer hover:bg-orange-100 dark:hover:bg-orange-900/30 transition-colors"
                >
                  <div className="w-6 h-6 rounded bg-orange-100 dark:bg-orange-900/50 flex items-center justify-center flex-shrink-0">
                    <Bed className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
                  </div>
                  <span className="text-xs font-medium text-orange-700 dark:text-orange-300">
                    {t('lodging.checkOut', 'Check-out')}:
                  </span>
                  <span className="text-xs text-gray-600 dark:text-gray-400 truncate flex-1">
                    {checkout.name}
                  </span>
                  <ParticipantAvatars ids={checkout.participant_ids} members={members} />
                </div>
              ))}

              {/* Transports */}
              {showTransports && transports.map(transport => (
                <TransportMini
                  key={transport.id}
                  transport={transport}
                  onClick={onTransportClick}
                  onDocumentClick={onDocumentClick}
                  members={members}
                />
              ))}

              {/* Lodging check-ins (green) */}
              {showLodging && lodgingCheckIns.map(checkIn => (
                <LodgingMini
                  key={`in-${checkIn.id}`}
                  lodging={checkIn}
                  onClick={onLodgingClick}
                  onDocumentClick={onDocumentClick}
                  members={members}
                />
              ))}

              {/* Activities */}
              {showActivities && activities.map(activity => (
                <ActivityCard
                  key={activity.id}
                  activity={activity}
                  onClick={onActivityClick}
                  onDocumentClick={onDocumentClick}
                  canEdit={canEdit}
                  members={members}
                />
              ))}

              {/* Add button — generic on the full timeline (type chosen in
                  the wizard), pre-typed on filtered views */}
              {canEdit && (
                <button
                  onClick={() => onAddItem?.(date)}
                  className="w-full p-2 border border-dashed border-gray-200 dark:border-gray-700 rounded-lg text-sm text-gray-400 hover:border-accent hover:text-accent hover:bg-accent/5 transition-all flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  {addLabel}
                </button>
              )}
            </div>
          )}

          {/* Collapsed state */}
          {!isExpanded && hasAnyContent && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {hasContent && `${activities.length} ${activities.length === 1 ? 'activity' : 'activities'}`}
              {hasContent && (hasTransports || hasLodging || hasLodgingCheckout) && ' • '}
              {hasTransports && `${transports.length} transport${transports.length > 1 ? 's' : ''}`}
              {hasTransports && (hasLodging || hasLodgingCheckout) && ', '}
              {hasLodging && `${t('lodging.checkIn', 'Check-in')}${lodgingCheckIns.length > 1 ? ` ×${lodgingCheckIns.length}` : ''}`}
              {hasLodging && hasLodgingCheckout && ', '}
              {hasLodgingCheckout && `${t('lodging.checkOut', 'Check-out')}${lodgingCheckouts.length > 1 ? ` ×${lodgingCheckouts.length}` : ''}`}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

const TripTimeline = ({
  trip,
  transportation = [],
  lodging = [],
  activities = [],
  // Unfiltered lists + viewer, for day-circle coloring. Default to the
  // rendered lists so callers without a participant filter (public view)
  // need no extra wiring.
  allTransportation = transportation,
  allLodging = lodging,
  allActivities = activities,
  currentUserId = null,
  onTransportClick,
  onLodgingClick,
  onActivityClick,
  onAddActivity, // legacy name, kept for older callers
  onAddItem,
  onDocumentClick,
  canEdit = true,
  members = [],
  categoryFilter = null, // 'transport' | 'lodging' turn the timeline into a filtered view
  // Viewer's own last day ("just my plans" + a custom end date): the day
  // list, header range and end marker stop there instead of trip.end_date
  endDateOverride = null,
}) => {
  const { t } = useTranslation();
  const addItem = onAddItem || onAddActivity;

  if (!trip) return null;

  const effectiveEnd = endDateOverride || trip.end_date;
  const isPersonalEnd = !!endDateOverride;

  // Generate array of days for the trip
  const getDays = () => {
    const days = [];
    const start = dayjs(trip.start_date);
    const end = dayjs(effectiveEnd);
    const today = dayjs();

    let current = start;
    let dayNumber = 1;

    while (current.isSameOrBefore(end, 'day')) {
      const dateStr = current.format('YYYY-MM-DD');

      // Get activities for this day, ordered by effective time so edits
      // reorder immediately (state updates items in place, so the incoming
      // array order can be stale)
      const dayActivities = activities
        .filter(a => dayjs(a.date).format('YYYY-MM-DD') === dateStr)
        .sort((a, b) => effectiveTime(a.time_exact, a.time)
          .localeCompare(effectiveTime(b.time_exact, b.time)));

      // Get all transports for this day
      // Include transports that: depart this day, arrive this day, or overlap with this day
      const dayTransports = transportation
        .filter(t => transportTouchesDay(t, dateStr))
        .sort((a, b) => effectiveTime(a.departure_time_exact, a.departure_time)
          .localeCompare(effectiveTime(b.departure_time_exact, b.departure_time)));

      // ALL lodgings checking in / out this day — a group splitting across
      // places means several lodgings can share a date
      const dayLodgingCheckIns = lodging.filter(l =>
        dayjs(l.check_in).format('YYYY-MM-DD') === dateStr
      );
      const dayLodgingCheckouts = lodging.filter(l =>
        dayjs(l.check_out).format('YYYY-MM-DD') === dateStr
      );

      // Day-circle coloring works off the UNFILTERED lists so a "just my
      // plans" filter can't make a day look free when the group has plans
      const everythingToday = [
        ...allActivities.filter(a => dayjs(a.date).format('YYYY-MM-DD') === dateStr),
        ...allTransportation.filter(t => transportTouchesDay(t, dateStr)),
        ...allLodging.filter(l =>
          dayjs(l.check_in).format('YYYY-MM-DD') === dateStr ||
          dayjs(l.check_out).format('YYYY-MM-DD') === dateStr
        ),
      ];
      const includesMe = (item) =>
        !item.participant_ids?.length || item.participant_ids.includes(currentUserId);
      const hasAny = everythingToday.length > 0;
      // Without a viewer (public link), every planned day counts as "yours"
      const hasMine = currentUserId == null ? hasAny : everythingToday.some(includesMe);

      days.push({
        date: current.toDate(),
        dayNumber,
        activities: dayActivities,
        transports: dayTransports,
        lodgingCheckIns: dayLodgingCheckIns,
        lodgingCheckouts: dayLodgingCheckouts,
        hasAny,
        hasMine,
        isToday: current.isSame(today, 'day'),
        isPast: current.isBefore(today, 'day'),
      });

      current = current.add(1, 'day');
      dayNumber++;
    }

    return days;
  };

  const days = getDays();

  // Items dated outside the trip (after its dates were shortened or moved):
  // no day shows them, so they get a section of their own — otherwise they
  // exist, count in the tab badges, and cannot be reached from anywhere.
  // Measured against the trip's real dates, not a personal end date.
  const outside = findItemsOutsideTrip({
    startDate: trip.start_date,
    endDate: trip.end_date,
    activities: categoryFilter ? [] : activities,
    lodging: categoryFilter === 'transport' ? [] : lodging,
    transportation: categoryFilter === 'lodging' ? [] : transportation,
  });

  return (
    <div className="p-6">
      {/* Trip header */}
      <div className="mb-6 flex items-start gap-4">
        <div className="w-10 h-10 rounded-full bg-accent flex items-center justify-center flex-shrink-0">
          <MapPin className="w-5 h-5 text-white" />
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="font-display font-semibold text-lg text-gray-900 dark:text-white truncate">
            {trip.location || trip.name}
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 flex items-center gap-1">
            <Calendar className="w-4 h-4" />
            <span className={isPersonalEnd ? 'text-accent font-medium' : undefined}>
              {formatDate(trip.start_date, 'MMM D')} - {formatDate(effectiveEnd, 'MMM D, YYYY')}
            </span>
            <span className="mx-1">•</span>
            {days.length} {days.length === 1 ? t('common.day', 'day') : t('common.days', 'days')}
          </p>
        </div>
      </div>

      {/* Timeline */}
      <div className="relative">
        {/* Pre-trip transports - those departing before trip but arriving during or after */}
        {(() => {
          if (categoryFilter === 'lodging') return null;
          const preTripTransports = transportation.filter(t => {
            const depDate = dayjs(t.departure_date);
            const tripStart = dayjs(trip.start_date);

            // Departs before trip starts
            if (depDate.isBefore(tripStart, 'day')) {
              // And arrives during or after the trip (not a transport that ends before trip)
              const arrDate = t.arrival_date ? dayjs(t.arrival_date) : depDate;
              // Show in pre-trip only if it arrives before the trip starts
              // (if it arrives on a trip day, it will appear in that day's section instead)
              return arrDate.isSameOrAfter(tripStart.subtract(1, 'day'), 'day') && arrDate.isBefore(tripStart, 'day');
            }
            return false;
          });

          if (preTripTransports.length === 0) return null;

          return (
            <div className="mb-6">
              <div className="flex items-center gap-2 mb-3">
                {getTransportIcon(preTripTransports[0]?.type, "w-4 h-4 text-blue-500")}
                <span className="text-sm font-medium text-gray-600 dark:text-gray-400">
                  {t('transport.preTrip', 'Pre-trip transportation')}
                </span>
              </div>
              <div className="space-y-2 pl-6">
                {preTripTransports.map(transport => (
                  <TransportMini
                    key={transport.id}
                    transport={transport}
                    onClick={onTransportClick}
                    onDocumentClick={onDocumentClick}
                    members={members}
                  />
                ))}
              </div>
            </div>
          );
        })()}

        {days.map((day) => (
          <DayGroup
            key={day.date.toISOString()}
            {...day}
            onActivityClick={onActivityClick}
            onTransportClick={onTransportClick}
            onLodgingClick={onLodgingClick}
            onAddItem={addItem}
            onDocumentClick={onDocumentClick}
            canEdit={canEdit}
            members={members}
            categoryFilter={categoryFilter}
          />
        ))}

        {outside.count > 0 && (
          <div className="mb-6 ml-14 rounded-xl border border-dashed border-amber-300 dark:border-amber-700 bg-amber-50/60 dark:bg-amber-900/10 p-3">
            <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
              {t('timeline.outsideTitle', 'Outside the trip dates')}
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/80 mt-0.5 mb-2">
              {t('timeline.outsideHint', 'Dated before or after the trip, so no day shows them. Open one to change its date, or adjust the trip dates.')}
            </p>
            <div className="space-y-2">
              {outside.transportation.map(transport => (
                <TransportMini
                  key={`outside-transport-${transport.id}`}
                  transport={transport}
                  onClick={onTransportClick}
                  onDocumentClick={onDocumentClick}
                  members={members}
                />
              ))}
              {outside.lodging.map(stay => (
                <LodgingMini
                  key={`outside-lodging-${stay.id}`}
                  lodging={stay}
                  onClick={onLodgingClick}
                  onDocumentClick={onDocumentClick}
                  members={members}
                />
              ))}
              {outside.activities.map(activity => (
                <ActivityCard
                  key={`outside-activity-${activity.id}`}
                  activity={activity}
                  onClick={onActivityClick}
                  onDocumentClick={onDocumentClick}
                  canEdit={canEdit}
                  members={members}
                />
              ))}
            </div>
          </div>
        )}

        {/* End marker — with a personal end date it's your departure, not
            the group's, so say so */}
        <div className="flex gap-4">
          <div className="w-10 h-10 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center flex-shrink-0">
            <span className="text-lg">{isPersonalEnd ? '👋' : '🏁'}</span>
          </div>
          <div className="pt-2">
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {isPersonalEnd
                ? t('trips.yourTripEnds', 'Your trip ends — the group continues until {{date}}', { date: formatDate(trip.end_date, 'MMM D') })
                : t('trips.tripEnds', 'Trip ends')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

export default TripTimeline;
