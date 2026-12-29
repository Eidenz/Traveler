// server/controllers/tripController.js
const { db } = require('../db/database');
const { resolveUpload } = require('../utils/uploadPaths');
const { validationResult } = require('express-validator');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { generateTripId, isValidTripId } = require('../utils/idGenerator');
const { sendEmail, formatEmailDate } = require('../utils/emailService');
const { getRate, isValidCode } = require('../utils/currencyService');
const { attachParticipants } = require('../utils/itemParticipants');
const { computeSettlement } = require('./budgetController');
const { removeUserFromTrip, emitToTrip } = require('../utils/socketService');
const { findUserByEmail } = require('../utils/userLookup');
const { isEmailVerified } = require('../utils/emailVerification');
const { tr } = require('../utils/emailI18n');

// Helper function to get user details
const getUserById = (userId) => {
  return db.prepare('SELECT id, name, email, profile_image, receiveEmails, language FROM users WHERE id = ?').get(userId);
};

/**
 * Get all trips for the current user
 */
const getUserTrips = (req, res) => {
  try {
    const userId = req.user.id;

    // Get all trips where user is a member
    const trips = db.prepare(`
      SELECT t.*, tm.role
      FROM trips t
      JOIN trip_members tm ON t.id = tm.trip_id
      WHERE tm.user_id = ?
      ORDER BY t.start_date DESC
    `).all(userId);

    return res.status(200).json({ trips });
  } catch (error) {
    console.error('Get user trips error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Get a single trip by ID
 */
const getTripById = (req, res) => {
  try {
    const { tripId } = req.params;

    // Get basic trip info
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Get trip members. end_date is a member's own last day (NULL = stays
    // until the trip's end_date).
    const members = db.prepare(`
      SELECT u.id, u.name, u.email, u.profile_image, tm.role, tm.end_date
      FROM trip_members tm
      JOIN users u ON tm.user_id = u.id
      WHERE tm.trip_id = ?
    `).all(tripId);

    const userId = req.user.id;

    // Get transportation
    const transportation = db.prepare(`
      SELECT t.*,
        (SELECT COUNT(*) FROM documents d WHERE d.reference_type = 'transportation' AND d.reference_id = t.id AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)) as has_documents
      FROM transportation t
      WHERE t.trip_id = ?
      ORDER BY t.departure_date, COALESCE(NULLIF(t.departure_time_exact, ''), t.departure_time)
    `).all(userId, tripId);

    // Get lodging
    const lodging = db.prepare(`
      SELECT l.*,
        (SELECT COUNT(*) FROM documents d WHERE d.reference_type = 'lodging' AND d.reference_id = l.id AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)) as has_documents
      FROM lodging l
      WHERE l.trip_id = ?
      ORDER BY l.check_in
    `).all(userId, tripId);

    // Get activities
    const activities = db.prepare(`
      SELECT a.*,
        (SELECT COUNT(*) FROM documents d WHERE d.reference_type = 'activity' AND d.reference_id = a.id AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)) as has_documents
      FROM activities a
      WHERE a.trip_id = ?
      ORDER BY a.date, COALESCE(NULLIF(a.time_exact, ''), a.time)
    `).all(userId, tripId);

    // Who takes part in each item ([] = everyone)
    attachParticipants('transportation', transportation);
    attachParticipants('lodging', lodging);
    attachParticipants('activity', activities);

    return res.status(200).json({
      trip,
      members,
      transportation,
      lodging,
      activities
    });
  } catch (error) {
    console.error('Get trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Create a new trip with a random ID
 */
const createTrip = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { name, description, location, start_date, end_date } = req.body;
    const userId = req.user.id;

    let coverImage = null;
    if (req.file) {
      coverImage = `/uploads/trips/${req.file.filename}`;
    }

    // Start a transaction
    db.prepare('BEGIN TRANSACTION').run();

    try {
      // Generate a random trip ID
      const tripId = generateTripId();

      // Insert trip with the random ID
      const insertTrip = db.prepare(`
        INSERT INTO trips (id, name, description, location, start_date, end_date, cover_image, owner_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertTrip.run(tripId, name, description, location, start_date, end_date, coverImage, userId);

      // Add user as owner in trip_members
      const insertMember = db.prepare(`
        INSERT INTO trip_members (trip_id, user_id, role)
        VALUES (?, ?, ?)
      `);
      insertMember.run(tripId, userId, 'owner');

      // Commit transaction
      db.prepare('COMMIT').run();

      // Get the created trip
      const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);

      return res.status(201).json({
        message: 'Trip created successfully',
        trip
      });
    } catch (error) {
      // Rollback on error
      db.prepare('ROLLBACK').run();
      throw error;
    }
  } catch (error) {
    console.error('Create trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Update a trip
 */
const updateTrip = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { tripId } = req.params;
    const { name, description, location, start_date, end_date, photo_album_url } = req.body;

    // Get current trip
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Photo album link: http(s) only — it is rendered as an href, so a
    // javascript: URL here would be stored XSS (same rule as link documents).
    // Absent field keeps the current value; empty string clears it.
    let albumUrl = trip.photo_album_url;
    if (photo_album_url !== undefined) {
      const trimmed = String(photo_album_url).trim();
      if (trimmed === '') {
        albumUrl = null;
      } else {
        try {
          const parsed = new URL(trimmed);
          if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('bad protocol');
          albumUrl = trimmed;
        } catch {
          return res.status(400).json({ message: 'Photo album link must be a valid http(s) URL' });
        }
      }
    }

    // Handle cover image
    let coverImage = trip.cover_image;
    if (req.file) {
      // Delete old image if exists and not the default
      if (trip.cover_image && !trip.cover_image.includes('default')) {
        const oldImagePath = resolveUpload(trip.cover_image);
        if (fs.existsSync(oldImagePath)) {
          fs.unlinkSync(oldImagePath);
        }
      }
      coverImage = `/uploads/trips/${req.file.filename}`;
    } else if (req.body.remove_cover === 'true' || req.body.remove_cover === true) {
      // Explicit removal (the edit form's "remove cover" button)
      if (trip.cover_image && !trip.cover_image.includes('default')) {
        try {
          const oldImagePath = resolveUpload(trip.cover_image);
          if (fs.existsSync(oldImagePath)) fs.unlinkSync(oldImagePath);
        } catch (err) {
          console.error('Error deleting removed cover image:', err);
        }
      }
      coverImage = null;
    }

    // Update trip
    const updateTrip = db.prepare(`
      UPDATE trips
      SET name = ?, description = ?, location = ?, start_date = ?, end_date = ?, cover_image = ?, photo_album_url = ?
      WHERE id = ?
    `);

    updateTrip.run(name, description, location, start_date, end_date, coverImage, albumUrl, tripId);

    // Get updated trip
    const updatedTrip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);

    // Members with the trip open see the new name, dates or cover at once
    emitToTrip(tripId, 'trip:updated', updatedTrip);

    return res.status(200).json({
      message: 'Trip updated successfully',
      trip: updatedTrip
    });
  } catch (error) {
    console.error('Update trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Archive / unarchive a trip. Archived trips are hidden from default lists
 * and skip reminder emails but stay fully editable.
 */
const setTripArchived = (req, res) => {
  try {
    const { tripId } = req.params;
    const archived = req.body.archived === true || req.body.archived === 'true';

    const trip = db.prepare('SELECT id FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    db.prepare('UPDATE trips SET archived_at = ? WHERE id = ?')
      .run(archived ? new Date().toISOString() : null, tripId);

    const updatedTrip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    return res.status(200).json({
      message: archived ? 'Trip archived' : 'Trip unarchived',
      trip: updatedTrip
    });
  } catch (error) {
    console.error('Archive trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Aggregate recap for a trip: itinerary stats, distance, money, artifacts.
 * Shared sections are identical for every member; the `personal` section is
 * computed for the requester only (their expenses + their shared splits).
 */
const EARTH_RADIUS_KM = 6371;
const haversineKm = (lat1, lon1, lat2, lon2) => {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
};

const getTripRecap = async (req, res) => {
  try {
    const { tripId } = req.params;
    const userId = req.user.id;

    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    const members = db.prepare(`
      SELECT u.id, u.name, u.profile_image, tm.role
      FROM trip_members tm JOIN users u ON tm.user_id = u.id
      WHERE tm.trip_id = ?
    `).all(tripId);

    const activities = db.prepare('SELECT * FROM activities WHERE trip_id = ?').all(tripId);
    const transports = db.prepare('SELECT * FROM transportation WHERE trip_id = ?').all(tripId);
    const lodgings = db.prepare('SELECT COUNT(*) as c FROM lodging WHERE trip_id = ?').get(tripId).c;
    const documents = db.prepare(`
      SELECT COUNT(*) as c FROM documents
      WHERE trip_id = ? AND (is_personal = 0 OR is_personal IS NULL OR uploaded_by = ?)
    `).get(tripId, userId).c;
    const brainstormItems = db.prepare('SELECT COUNT(*) as c FROM brainstorm_items WHERE trip_id = ?').get(tripId).c;
    const brainstormDone = db.prepare('SELECT COUNT(*) as c FROM brainstorm_items WHERE trip_id = ? AND done_at IS NOT NULL').get(tripId).c;
    const brainstormGroups = db.prepare('SELECT COUNT(*) as c FROM brainstorm_groups WHERE trip_id = ?').get(tripId).c;

    // Checklist completion (shared lists, collective status)
    const checklist = db.prepare(`
      SELECT COUNT(*) as total,
             SUM(CASE WHEN ci.collective_status = 'complete' THEN 1 ELSE 0 END) as completed
      FROM checklist_items ci
      JOIN checklists c ON c.id = ci.checklist_id
      WHERE c.trip_id = ? AND (c.is_personal = 0 OR c.is_personal IS NULL)
    `).get(tripId);

    // Transport breakdown + distance over legs with full coordinates
    const transportTypes = {};
    let distanceKm = 0;
    for (const t of transports) {
      transportTypes[t.type] = (transportTypes[t.type] || 0) + 1;
      if (t.from_latitude != null && t.from_longitude != null &&
          t.to_latitude != null && t.to_longitude != null) {
        distanceKm += haversineKm(t.from_latitude, t.from_longitude, t.to_latitude, t.to_longitude);
      }
    }

    // Distinct visited places (activity locations; coordinates are not
    // stored — the client map geocodes at render time)
    const seen = new Set();
    const places = [];
    for (const a of activities) {
      const name = (a.location || '').trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      places.push({ name });
    }

    // Shared money: totals + per-viewer home conversion + settlement state
    const sharedBudget = db.prepare('SELECT * FROM budgets WHERE trip_id = ?').get(tripId);
    let shared = null;
    if (sharedBudget) {
      const categoryTotals = {};
      db.prepare('SELECT category, SUM(amount) as total FROM expenses WHERE budget_id = ? GROUP BY category')
        .all(sharedBudget.id)
        .forEach((r) => { categoryTotals[r.category] = r.total; });
      const totalSpent = Object.values(categoryTotals).reduce((a, b) => a + b, 0);

      const profileHome = db.prepare('SELECT home_currency_code FROM users WHERE id = ?')
        .get(userId)?.home_currency_code;
      const homeCode = isValidCode(profileHome) ? profileHome : sharedBudget.home_currency_code;
      let conversion = null;
      if (isValidCode(sharedBudget.currency_code) && isValidCode(homeCode)
          && sharedBudget.currency_code !== homeCode) {
        const rate = await getRate(sharedBudget.currency_code, homeCode);
        if (rate) conversion = { home_currency_code: homeCode, rate: rate.rate };
      }

      const settlement = computeSettlement(tripId);
      shared = {
        currency: sharedBudget.currency || '$',
        currency_code: sharedBudget.currency_code || null,
        total_amount: sharedBudget.total_amount,
        total_spent: Math.round(totalSpent * 100) / 100,
        category_totals: categoryTotals,
        conversion,
        settlement: {
          settled: settlement.transfers.length === 0,
          remaining: settlement.progress.remaining,
          ratio: settlement.progress.ratio,
        },
      };
    }

    // Private per-requester money: personal expenses (converted into the
    // personal budget's trip currency) + their share of shared expenses
    let personal = null;
    const personalBudget = db.prepare('SELECT * FROM personal_budgets WHERE trip_id = ? AND user_id = ?')
      .get(tripId, userId);
    {
      const pExpenses = personalBudget
        ? db.prepare('SELECT * FROM personal_expenses WHERE personal_budget_id = ?').all(personalBudget.id)
        : [];

      const tripCode = personalBudget?.currency_code || sharedBudget?.currency_code || null;
      const profileHome = db.prepare('SELECT home_currency_code FROM users WHERE id = ?')
        .get(userId)?.home_currency_code;
      const homeCode = isValidCode(profileHome) ? profileHome : sharedBudget?.home_currency_code;
      let rate = null;
      if (isValidCode(tripCode) && isValidCode(homeCode) && tripCode !== homeCode) {
        rate = (await getRate(tripCode, homeCode))?.rate ?? null;
      }
      // Into the trip currency from whatever an amount is in. Each foreign
      // currency's rate is looked up once. An amount with no rate is left
      // out and counted — it used to be added as it was, so a personal
      // budget in euros next to a shared one in yen summed yen as euros.
      const ratesIntoTrip = new Map();
      let unconverted = 0;
      const toTrip = async (amount, code) => {
        const c = code || tripCode;
        if (!c || !tripCode || c === tripCode) return amount;
        if (!ratesIntoTrip.has(c)) {
          let found = null;
          if (rate && c === homeCode) found = 1 / rate;
          else if (isValidCode(c) && isValidCode(tripCode)) found = (await getRate(c, tripCode))?.rate ?? null;
          ratesIntoTrip.set(c, found);
        }
        const into = ratesIntoTrip.get(c);
        if (!into) { unconverted++; return 0; }
        return amount * into;
      };

      let personalSpent = 0;
      for (const e of pExpenses) personalSpent += await toTrip(e.amount, e.currency_code);

      let sharesTotal = 0;
      if (sharedBudget) {
        const rows = db.prepare(`
          SELECT e.amount, (SELECT COUNT(*) FROM expense_splits s2 WHERE s2.expense_id = e.id) as parts
          FROM expenses e
          JOIN expense_splits s ON s.expense_id = e.id
          WHERE e.budget_id = ? AND e.paid_by IS NOT NULL AND s.user_id = ?
        `).all(sharedBudget.id, userId);
        for (const r of rows) {
          if (r.parts > 0) sharesTotal += await toTrip(r.amount / r.parts, sharedBudget.currency_code);
        }
      }

      const total = personalSpent + sharesTotal;
      if (total > 0 || personalBudget) {
        personal = {
          currency_code: tripCode,
          personal_spent: Math.round(personalSpent * 100) / 100,
          shares_total: Math.round(sharesTotal * 100) / 100,
          total: Math.round(total * 100) / 100,
          // Amounts left out because no exchange rate links them to the trip currency
          unconverted,
          home: rate ? {
            currency_code: homeCode,
            total: Math.round(total * rate * 100) / 100,
          } : null,
        };
      }
    }

    const days = Math.round(
      (new Date(trip.end_date) - new Date(trip.start_date)) / 86400000
    ) + 1;

    return res.status(200).json({
      trip: {
        id: trip.id,
        name: trip.name,
        description: trip.description,
        location: trip.location,
        start_date: trip.start_date,
        end_date: trip.end_date,
        cover_image: trip.cover_image,
        photo_album_url: trip.photo_album_url,
        archived_at: trip.archived_at,
      },
      members,
      days,
      counts: {
        activities: activities.length,
        transports: transports.length,
        lodgings,
        documents,
        brainstorm_items: brainstormItems,
        brainstorm_done: brainstormDone,
        brainstorm_groups: brainstormGroups,
      },
      transport_types: transportTypes,
      distance_km: Math.round(distanceKm),
      places,
      checklist: {
        total: checklist.total || 0,
        completed: checklist.completed || 0,
      },
      shared,
      personal,
    });
  } catch (error) {
    console.error('Get trip recap error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Delete a trip
 */

const deleteTrip = (req, res) => {
  try {
    const { tripId } = req.params;

    // Get current trip
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Start transaction
    db.prepare('BEGIN TRANSACTION').run();

    try {
      // Every document of the trip, whatever it is attached to. Selected by
      // the document's own trip_id (with the reference lookups as a fallback
      // for rows older than that column). The documents table has no foreign
      // key to trips, so the rows are deleted here too — they used to stay
      // behind for ever after their files were removed.
      const allDocs = db.prepare(`
        SELECT d.id, d.file_path FROM documents d
        WHERE d.trip_id = ?
           OR (d.reference_type = 'trip' AND d.reference_id = ?)
           OR (d.reference_type = 'transportation' AND d.reference_id IN (SELECT id FROM transportation WHERE trip_id = ?))
           OR (d.reference_type = 'lodging' AND d.reference_id IN (SELECT id FROM lodging WHERE trip_id = ?))
           OR (d.reference_type = 'activity' AND d.reference_id IN (SELECT id FROM activities WHERE trip_id = ?))
      `).all(tripId, tripId, tripId, tripId, tripId);

      // Pictures stored for the trip's items and brainstorm board
      const pictures = [
        ...db.prepare('SELECT banner_image AS p FROM transportation WHERE trip_id = ? AND banner_image IS NOT NULL').all(tripId),
        ...db.prepare('SELECT banner_image AS p FROM lodging WHERE trip_id = ? AND banner_image IS NOT NULL').all(tripId),
        ...db.prepare('SELECT banner_image AS p FROM activities WHERE trip_id = ? AND banner_image IS NOT NULL').all(tripId),
        ...db.prepare('SELECT image_path AS p FROM brainstorm_items WHERE trip_id = ? AND image_path IS NOT NULL').all(tripId),
      ].map((row) => row.p);

      const removeFile = (storedPath) => {
        try {
          const filePath = resolveUpload(storedPath);
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch (err) {
          console.error(`Error deleting file: ${storedPath}`, err);
        }
      };

      allDocs.forEach((doc) => removeFile(doc.file_path));
      pictures.forEach(removeFile);

      if (allDocs.length > 0) {
        const placeholders = allDocs.map(() => '?').join(',');
        db.prepare(`DELETE FROM documents WHERE id IN (${placeholders})`).run(...allDocs.map((d) => d.id));
      }

      // Delete cover image
      if (trip.cover_image && !trip.cover_image.includes('default')) {
        try {
          const coverPath = resolveUpload(trip.cover_image);
          if (fs.existsSync(coverPath)) {
            fs.unlinkSync(coverPath);
          }
        } catch (err) {
          console.error(`Error deleting cover image: ${trip.cover_image}`, err);
        }
      }

      // Participant rows don't cascade from the item tables (polymorphic) —
      // clear them before the items go
      db.prepare(`
        DELETE FROM item_participants
        WHERE (item_type = 'activity' AND item_id IN (SELECT id FROM activities WHERE trip_id = ?)) OR
              (item_type = 'lodging' AND item_id IN (SELECT id FROM lodging WHERE trip_id = ?)) OR
              (item_type = 'transportation' AND item_id IN (SELECT id FROM transportation WHERE trip_id = ?))
      `).run(tripId, tripId, tripId);

      // Delete trip (cascades to transportation, lodging, activities, trip_members)
      db.prepare('DELETE FROM trips WHERE id = ?').run(tripId);

      // Commit transaction
      db.prepare('COMMIT').run();

      return res.status(200).json({
        message: 'Trip deleted successfully'
      });
    } catch (error) {
      // Rollback on error
      db.prepare('ROLLBACK').run();
      throw error;
    }
  } catch (error) {
    console.error('Delete trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Share a trip with another user
 */
const shareTrip = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { tripId } = req.params;
    const { email, role } = req.body;
    const ownerId = req.user.id;

    // Validate role
    if (!['editor', 'viewer'].includes(role)) {
      return res.status(400).json({ message: 'Invalid role. Must be editor or viewer.' });
    }

    // Find user by email
    const userToShareWith = getUserById(findUserByEmail(email)?.id);
    if (!userToShareWith) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Cannot share with self
    if (userToShareWith.id === ownerId) {
      return res.status(400).json({ message: 'Cannot share trip with yourself.' });
    }

    // Only with an account that has confirmed its address: otherwise whoever
    // registered that address first — not necessarily its owner — would
    // receive the trip.
    if (!isEmailVerified(db.prepare('SELECT email_verified_at FROM users WHERE id = ?').get(userToShareWith.id))) {
      return res.status(400).json({
        message: 'This person has not confirmed their email address yet. Ask them to open the confirmation email they received when signing up.'
      });
    }

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Get owner details
    const owner = getUserById(ownerId);

    // Check if user is already a member of this trip
    const existingMember = db.prepare('SELECT * FROM trip_members WHERE trip_id = ? AND user_id = ?')
      .get(tripId, userToShareWith.id);

    let message = '';
    if (existingMember) {
      // Update role if user is already a member
      db.prepare('UPDATE trip_members SET role = ? WHERE trip_id = ? AND user_id = ?')
        .run(role, tripId, userToShareWith.id);
      message = `User's role updated to ${role}`;
    } else {
      // Add user as a member
      db.prepare('INSERT INTO trip_members (trip_id, user_id, role) VALUES (?, ?, ?)')
        .run(tripId, userToShareWith.id, role);
      message = `Trip shared with ${userToShareWith.name}`;
    }

    // Tell the members who have the trip open
    if (existingMember) {
      emitToTrip(tripId, 'member:roleChanged', { userId: userToShareWith.id, role });
    } else {
      emitToTrip(tripId, 'member:added', {
        id: userToShareWith.id,
        name: userToShareWith.name,
        email: userToShareWith.email,
        profile_image: userToShareWith.profile_image,
        role,
        end_date: null,
      });
    }

    // Send invitation email if user allows emails
    if (userToShareWith.receiveEmails) {
      // Written in the invitee's language
      const lang = userToShareWith.language;
      const emailData = {
        userName: userToShareWith.name,
        userEmail: userToShareWith.email,
        ownerName: owner.name,
        // null = the template shows no picture (never a broken image)
        ownerAvatar: owner.profile_image ? `${process.env.FRONTEND_URL}${owner.profile_image}` : null,
        tripName: trip.name,
        tripDestination: trip.location || tr(lang, 'unknownDestination'),
        tripStartDate: formatEmailDate(trip.start_date, lang),
        tripEndDate: formatEmailDate(trip.end_date, lang),
        accessLevel: tr(lang, `role.${role}`),
        accessDescription: tr(lang, `role.${role}Description`),
        tripLink: `${process.env.FRONTEND_URL}/trips/${tripId}`
      };

      sendEmail(
        userToShareWith.email,
        tr(lang, 'subject.invitation', { owner: owner.name, trip: trip.name }),
        'trip-invitation-template',
        emailData,
        { language: lang }
      );
    }

    return res.status(200).json({ message });
  } catch (error) {
    console.error('Share trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Take a (non-owner) member out of a trip: membership, their place in item
 * participant lists, their live connection. Used when the owner removes
 * someone and when someone leaves by themselves.
 */
const detachMember = (tripId, userId) => {
  db.prepare('DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?')
    .run(tripId, userId);

  // Drop them from this trip's item participant lists so items don't stay
  // pinned to someone who left
  db.prepare(`
    DELETE FROM item_participants
    WHERE user_id = ? AND (
      (item_type = 'activity' AND item_id IN (SELECT id FROM activities WHERE trip_id = ?)) OR
      (item_type = 'lodging' AND item_id IN (SELECT id FROM lodging WHERE trip_id = ?)) OR
      (item_type = 'transportation' AND item_id IN (SELECT id FROM transportation WHERE trip_id = ?))
    )
  `).run(userId, tripId, tripId, tripId);

  // Stop their open tabs from receiving this trip's live events
  removeUserFromTrip(tripId, userId);
  emitToTrip(tripId, 'member:removed', Number(userId));
};

/**
 * Leave a trip yourself (any member except the owner, who has to hand the
 * trip over or delete it instead).
 */
const leaveTrip = (req, res) => {
  try {
    const { tripId } = req.params;
    const userId = req.user.id;

    const member = db.prepare('SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?')
      .get(tripId, userId);
    if (!member) {
      return res.status(404).json({ message: 'You are not a member of this trip' });
    }
    if (member.role === 'owner') {
      return res.status(400).json({
        message: 'The owner cannot leave a trip. Make someone else the owner first, or delete the trip.'
      });
    }

    detachMember(tripId, userId);
    return res.status(200).json({ message: 'You left the trip' });
  } catch (error) {
    console.error('Leave trip error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Hand a trip over to another member (owner only). The previous owner stays
 * on the trip as an editor.
 */
const transferOwnership = (req, res) => {
  try {
    const { tripId } = req.params;
    const currentOwnerId = req.user.id;
    const newOwnerId = parseInt(req.body.user_id, 10);

    if (Number.isNaN(newOwnerId)) {
      return res.status(400).json({ message: 'user_id is required' });
    }
    if (newOwnerId === currentOwnerId) {
      return res.status(400).json({ message: 'You already own this trip' });
    }
    const target = db.prepare('SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?')
      .get(tripId, newOwnerId);
    if (!target) {
      return res.status(404).json({ message: 'The new owner must already be a member of the trip' });
    }

    // Both places that record ownership change together or not at all
    db.transaction(() => {
      db.prepare('UPDATE trips SET owner_id = ? WHERE id = ?').run(newOwnerId, tripId);
      db.prepare("UPDATE trip_members SET role = 'editor' WHERE trip_id = ? AND user_id = ?")
        .run(tripId, currentOwnerId);
      db.prepare("UPDATE trip_members SET role = 'owner' WHERE trip_id = ? AND user_id = ?")
        .run(tripId, newOwnerId);
    })();

    emitToTrip(tripId, 'member:roleChanged', { userId: currentOwnerId, role: 'editor' });
    emitToTrip(tripId, 'member:roleChanged', { userId: newOwnerId, role: 'owner' });

    return res.status(200).json({ message: 'Ownership transferred' });
  } catch (error) {
    console.error('Transfer ownership error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Remove a user from a trip
 */
const removeTripMember = (req, res) => {
  try {
    const { tripId, userId } = req.params;

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Cannot remove the owner
    const member = db.prepare('SELECT * FROM trip_members WHERE trip_id = ? AND user_id = ?')
      .get(tripId, userId);

    if (!member) {
      return res.status(404).json({ message: 'User is not a member of this trip' });
    }

    if (member.role === 'owner') {
      return res.status(403).json({ message: 'Cannot remove the owner of the trip' });
    }

    detachMember(tripId, userId);

    return res.status(200).json({
      message: 'User removed from trip'
    });
  } catch (error) {
    console.error('Remove trip member error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Update a trip member's role
 */
const updateMemberRole = (req, res) => {
  try {
    const { tripId, userId } = req.params;
    const { role } = req.body;

    // Validate role
    if (!['editor', 'viewer'].includes(role)) {
      return res.status(400).json({ message: 'Invalid role. Must be editor or viewer.' });
    }

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Check if member exists
    const member = db.prepare('SELECT * FROM trip_members WHERE trip_id = ? AND user_id = ?')
      .get(tripId, userId);

    if (!member) {
      return res.status(404).json({ message: 'User is not a member of this trip' });
    }

    // Cannot change owner's role
    if (member.role === 'owner') {
      return res.status(403).json({ message: 'Cannot change the role of the trip owner' });
    }

    // Update role
    db.prepare('UPDATE trip_members SET role = ? WHERE trip_id = ? AND user_id = ?')
      .run(role, tripId, userId);

    emitToTrip(tripId, 'member:roleChanged', { userId: Number(userId), role });

    return res.status(200).json({
      message: `Member role updated to ${role}`
    });
  } catch (error) {
    console.error('Update member role error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Set the requesting member's own end date — their last day on the trip
 * when they leave before the group does. Self-service on purpose: any
 * member manages only their own row (route has no :userId). Null/empty or
 * the trip's own end date clears it back to "stays the whole trip".
 */
const updateMyEndDate = (req, res) => {
  try {
    const { tripId } = req.params;
    const userId = req.user.id;
    const raw = req.body.end_date;

    const trip = db.prepare('SELECT start_date, end_date FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    let endDate = null;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      endDate = String(raw).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
        return res.status(400).json({ message: 'End date must be YYYY-MM-DD' });
      }
      const tripStart = String(trip.start_date).slice(0, 10);
      const tripEnd = String(trip.end_date).slice(0, 10);
      if (endDate < tripStart || endDate > tripEnd) {
        return res.status(400).json({ message: 'Your end date must fall within the trip dates' });
      }
      if (endDate === tripEnd) endDate = null; // full trip = no custom date
    }

    db.prepare('UPDATE trip_members SET end_date = ? WHERE trip_id = ? AND user_id = ?')
      .run(endDate, tripId, userId);

    return res.status(200).json({
      message: endDate ? 'Your end date was updated' : 'Your end date was cleared',
      end_date: endDate
    });
  } catch (error) {
    console.error('Update my end date error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Generate a public share token for a trip (owner only)
 */
const generatePublicShareToken = (req, res) => {
  try {
    const { tripId } = req.params;

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Generate a new token
    const token = crypto.randomBytes(32).toString('hex');

    // Update trip with the token
    db.prepare('UPDATE trips SET public_share_token = ? WHERE id = ?')
      .run(token, tripId);

    return res.status(200).json({
      message: 'Public share link created',
      token
    });
  } catch (error) {
    console.error('Generate public share token error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Revoke the public share token for a trip (owner only)
 */
const revokePublicShareToken = (req, res) => {
  try {
    const { tripId } = req.params;

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Remove the token
    db.prepare('UPDATE trips SET public_share_token = NULL WHERE id = ?')
      .run(tripId);

    return res.status(200).json({
      message: 'Public share link revoked'
    });
  } catch (error) {
    console.error('Revoke public share token error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Get trip data by public share token (no auth required)
 * Filters sensitive information like confirmation codes and documents
 */
const getTripByPublicToken = (req, res) => {
  try {
    const { token } = req.params;

    if (!token || token.length !== 64) {
      return res.status(400).json({ message: 'Invalid share token' });
    }

    // Find trip by token
    const trip = db.prepare('SELECT * FROM trips WHERE public_share_token = ?').get(token);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found or link has expired' });
    }

    // Remove sensitive fields from trip
    const publicTrip = {
      id: trip.id,
      name: trip.name,
      description: trip.description,
      location: trip.location,
      start_date: trip.start_date,
      end_date: trip.end_date,
      cover_image: trip.cover_image,
      is_brainstorm_public: trip.is_brainstorm_public
    };

    // Get trip members (without email for privacy)
    const members = db.prepare(`
      SELECT u.id, u.name, u.profile_image, tm.role
      FROM trip_members tm
      JOIN users u ON tm.user_id = u.id
      WHERE tm.trip_id = ?
    `).all(trip.id);

    // What a public link shows: the itinerary. Left out on purpose —
    // confirmation codes, documents, and the free-text notes, which is where
    // door codes, wifi passwords and booking references end up. The
    // "hidden from the map" switches travel along so those places stay hidden.

    // Get transportation (without confirmation codes or notes)
    const transportation = db.prepare(`
      SELECT id, trip_id, type, company, from_location, to_location, 
             departure_date, departure_time, departure_time_exact,
             arrival_date, arrival_time, arrival_time_exact,
             from_latitude, from_longitude, to_latitude, to_longitude,
             from_location_disabled, to_location_disabled,
             banner_image
      FROM transportation
      WHERE trip_id = ?
      ORDER BY departure_date, COALESCE(NULLIF(departure_time_exact, ''), departure_time)
    `).all(trip.id);

    // Get lodging (without confirmation codes or notes)
    const lodging = db.prepare(`
      SELECT id, trip_id, name, address, check_in, check_out, 
             banner_image
      FROM lodging
      WHERE trip_id = ?
      ORDER BY check_in
    `).all(trip.id);

    // Get activities (without confirmation codes or notes)
    const activities = db.prepare(`
      SELECT id, trip_id, name, date, time, time_exact, location, 
             banner_image
      FROM activities
      WHERE trip_id = ?
      ORDER BY date, COALESCE(NULLIF(time_exact, ''), time)
    `).all(trip.id);

    return res.status(200).json({
      trip: publicTrip,
      members,
      transportation,
      lodging,
      activities,
      brainstorm_items: trip.is_brainstorm_public ? db.prepare('SELECT * FROM brainstorm_items WHERE trip_id = ?').all(trip.id) : []
    });
  } catch (error) {
    console.error('Get trip by public token error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};



/**
 * Toggle public access to brainstorming page
 */
const toggleBrainstormPublic = (req, res) => {
  try {
    const { tripId } = req.params;
    const { isPublic } = req.body;

    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    db.prepare('UPDATE trips SET is_brainstorm_public = ? WHERE id = ?')
      .run(isPublic ? 1 : 0, tripId);

    return res.status(200).json({
      message: `Brainstorming page is now ${isPublic ? 'public' : 'private'}`
    });
  } catch (error) {
    console.error('Toggle brainstorm public error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

module.exports = {
  setTripArchived,
  getTripRecap,
  getUserTrips,
  getTripById,
  createTrip,
  updateTrip,
  deleteTrip,
  shareTrip,
  removeTripMember,
  leaveTrip,
  transferOwnership,
  updateMemberRole,
  updateMyEndDate,
  generatePublicShareToken,
  revokePublicShareToken,
  getTripByPublicToken,
  toggleBrainstormPublic,
  getUserById
};
