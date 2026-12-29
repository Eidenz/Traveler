// server/utils/tripReminders.js
// "Your trip starts tomorrow" emails. Scheduled once a day from index.js; kept
// in its own module so the job can be run on demand (and from tests).

const { db } = require('../db/database');
const { sendEmail, formatEmailDate } = require('./emailService');
const { getWeatherForTrip } = require('./weatherService');
const { tr, weatherText, transportType } = require('./emailI18n');

/**
 * Email every member (who accepts emails) of each trip starting the day
 * after `now`. Archived trips are skipped.
 *
 * @param {Date} [now]
 * @returns {Promise<number>} how many reminder emails were handed to the mailer
 */
const sendTripReminders = async (now = new Date()) => {
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowDateString = tomorrow.toISOString().split('T')[0]; // YYYY-MM-DD

  const tripsStartingTomorrow = db.prepare(
    'SELECT * FROM trips WHERE start_date = ? AND archived_at IS NULL'
  ).all(tomorrowDateString);

  let sent = 0;

  for (const trip of tripsStartingTomorrow) {
    const members = db.prepare(`
      SELECT u.id, u.name, u.email, u.receiveEmails, u.language
      FROM users u
      JOIN trip_members tm ON u.id = tm.user_id
      WHERE tm.trip_id = ? AND u.receiveEmails = 1
    `).all(trip.id);

    if (members.length === 0) continue;

    // --- First-day details (exact clock times win over the free-text ones) ---
    const firstLodging = db.prepare(
      'SELECT name, address, confirmation_code FROM lodging WHERE trip_id = ? ORDER BY check_in ASC LIMIT 1'
    ).get(trip.id);
    const firstTransport = db.prepare(`
      SELECT type, company, from_location, to_location, confirmation_code,
             COALESCE(NULLIF(departure_time_exact, ''), departure_time) AS departure_time
      FROM transportation
      WHERE trip_id = ? AND departure_date = ?
      ORDER BY COALESCE(NULLIF(departure_time_exact, ''), departure_time) ASC LIMIT 1
    `).get(trip.id, tomorrowDateString);
    const firstActivity = db.prepare(`
      SELECT name, location, confirmation_code,
             COALESCE(NULLIF(time_exact, ''), time) AS time
      FROM activities
      WHERE trip_id = ? AND date = ?
      ORDER BY COALESCE(NULLIF(time_exact, ''), time) ASC LIMIT 1
    `).get(trip.id, tomorrowDateString);
    // Shared lists only: a personal list is nobody else's business
    const checklists = db.prepare(
      'SELECT id FROM checklists WHERE trip_id = ? AND (is_personal = 0 OR is_personal IS NULL)'
    ).all(trip.id);

    // Weather from Open-Meteo (free, no API key needed)
    let weather = null;
    if (trip.location) {
      try {
        weather = await getWeatherForTrip(trip.location, tomorrowDateString);
      } catch (weatherError) {
        console.error(`Failed to fetch weather for trip ${trip.name}:`, weatherError.message);
      }
    }

    // Everything that reads the same in any language; the rest is filled in
    // per member below
    const commonEmailData = {
      tripName: trip.name,
      tripLink: `${process.env.FRONTEND_URL}/trips/${trip.id}`,
      offlineLink: `${process.env.FRONTEND_URL}/trips/${trip.id}?offline=true`,
      // First day details
      hasCheckIn: !!firstLodging,
      firstLodgingCode: firstLodging?.confirmation_code || '',
      hasFirstDayTransport: !!firstTransport,
      firstTransportCompany: firstTransport?.company || '',
      firstTransportFrom: firstTransport?.from_location || '',
      firstTransportTo: firstTransport?.to_location || '',
      firstTransportCode: firstTransport?.confirmation_code || '',
      hasFirstDayActivity: !!firstActivity,
      firstActivityName: firstActivity?.name || '',
      firstActivityLocation: firstActivity?.location || '',
      firstActivityCode: firstActivity?.confirmation_code || '',
      // Weather (only shown when we got valid data)
      hasWeather: !!weather,
      weatherIcon: weather?.icon || '',
      weatherTemp: weather?.temp || '',
      weatherTempMax: weather?.tempMax || '',
      weatherTempMin: weather?.tempMin || '',
      // Checklists
      hasChecklists: checklists.length > 0,
    };

    for (const member of members) {
      // Each member reads it in their own language
      const lang = member.language;
      sendEmail(
        member.email,
        tr(lang, 'subject.reminder', { trip: trip.name }),
        'trip-reminder-template',
        {
          ...commonEmailData,
          userName: member.name,
          userEmail: member.email,
          tripDestination: trip.location || tr(lang, 'unknownDestination'),
          tripStartDate: formatEmailDate(trip.start_date, lang),
          tripEndDate: formatEmailDate(trip.end_date, lang),
          firstLodgingName: firstLodging?.name || tr(lang, 'notAvailable'),
          firstLodgingAddress: firstLodging?.address || tr(lang, 'notAvailable'),
          checkInTime: tr(lang, 'time.afternoon'),
          firstTransportType: transportType(lang, firstTransport?.type),
          firstTransportTime: firstTransport?.departure_time || tr(lang, 'time.morning'),
          firstActivityTime: firstActivity?.time || tr(lang, 'time.anytime'),
          weatherCondition: weather ? weatherText(lang, weather.code, weather.condition) : '',
        },
        { language: lang }
      );
      sent++;
    }
  }

  return sent;
};

module.exports = { sendTripReminders };
