// server/controllers/activityController.js
const { db } = require('../db/database');
const { resolveUpload } = require('../utils/uploadPaths');
const { authorizeTrip } = require('../utils/tripAuth');
const { normalizeExactTime } = require('../utils/timeFields');
const {
  attachParticipants, applyParticipantsFromRequest, checkParticipantsFromRequest,
  getParticipantIds, deleteParticipants
} = require('../utils/itemParticipants');
const { validationResult } = require('express-validator');
const { queueNotificationsForTripMembers } = require('../utils/emailQueueService');
const { formatEmailDate } = require('../utils/emailService');
const { emitToTrip } = require('../utils/socketService');
const path = require('path'); // Import path
const fs = require('fs'); // Import fs

/**
 * Get all activities for a trip
 */
const getTripActivities = (req, res) => {
  try {
    const { tripId } = req.params;
    const userId = req.user.id;

    // Get activities - filter document count to exclude personal documents from other users
    const activities = db.prepare(`
      SELECT a.*,
        (SELECT COUNT(*) FROM documents d WHERE d.reference_type = 'activity' AND d.reference_id = a.id AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)) as has_documents
      FROM activities a
      WHERE a.trip_id = ?
      ORDER BY a.date, COALESCE(NULLIF(a.time_exact, ''), a.time)
    `).all(userId, tripId);

    attachParticipants('activity', activities);

    return res.status(200).json({ activities });
  } catch (error) {
    console.error('Get activities error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Get a single activity
 */
const getActivity = (req, res) => {
  try {
    const { activityId } = req.params;

    // Get activity
    const activity = db.prepare(`
      SELECT a.*
      FROM activities a
      WHERE a.id = ?
    `).get(activityId);

    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    // Authorize against the trip that owns this record — the route middleware
    // resolves the trip from a client-supplied id, which must not be trusted here.
    if (!authorizeTrip(res, activity.trip_id, req.user.id, 'view')) return;

    // Get documents - filter personal documents to only show to uploader
    const documents = db.prepare(`
      SELECT d.id, d.file_name, d.file_type, d.file_path, d.url, d.created_at, d.is_personal
      FROM documents d
      WHERE d.reference_type = 'activity' AND d.reference_id = ?
        AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)
    `).all(activityId, req.user.id);

    activity.participant_ids = getParticipantIds('activity', activityId);

    return res.status(200).json({
      activity,
      documents
    });
  } catch (error) {
    console.error('Get activity error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Create a new activity
 */
const createActivity = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { tripId } = req.params;
    const updaterUserId = req.user.id;
    const {
      name,
      date,
      time,
      location,
      confirmation_code,
      notes
    } = req.body;

    // Canonical clock time (the legacy free-text field stays unvalidated)
    const timeExact = normalizeExactTime(req.body.time_exact);
    if (timeExact === false) {
      return res.status(400).json({ message: 'Exact times must use 24h HH:MM format' });
    }

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Reject a bad participant list before anything is written
    if (!checkParticipantsFromRequest(res, tripId, req.body.participant_ids)) return;

    // Validate date is within trip range
    if (date < trip.start_date || date > trip.end_date) {
      return res.status(400).json({ message: 'Activity date must be within trip dates' });
    }

    // Handle banner image if uploaded
    let bannerImage = null;
    if (req.file) {
      bannerImage = `/uploads/activities/${req.file.filename}`;
    }

    // Insert activity
    const insert = db.prepare(`
      INSERT INTO activities (
        trip_id, name, date, time, time_exact, location,
        confirmation_code, notes, banner_image
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = insert.run(
      tripId, name, date, time, timeExact, location, confirmation_code, notes, bannerImage
    );

    // Get the created activity
    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(result.lastInsertRowid);

    // Participants (subset of trip members; absent/empty field = everyone)
    if (!applyParticipantsFromRequest(res, 'activity', activity.id, tripId, req.body.participant_ids)) return;
    activity.participant_ids = getParticipantIds('activity', activity.id);

    // Queue notification emails for other trip members (batched)
    const updateData = {
      activityName: name,
      activityDate: formatEmailDate(date),
      activityTime: time || '',
      activityLocation: location || 'N/A',
      activityCode: confirmation_code || '',
      activityImage: bannerImage ? `${process.env.FRONTEND_URL}${bannerImage}` : null
    };

    queueNotificationsForTripMembers(tripId, updaterUserId, 'activity', updateData, {
      name: trip.name,
      location: trip.location
    });

    // Broadcast to other users viewing this trip
    emitToTrip(tripId, 'activity:created', activity);

    return res.status(201).json({
      message: 'Activity added successfully',
      activity
    });
  } catch (error) {
    console.error('Create activity error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Update an activity
 */
const updateActivity = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { activityId } = req.params;
    const {
      name,
      date,
      time,
      location,
      confirmation_code,
      notes
    } = req.body;

    // Canonical clock time (the legacy free-text field stays unvalidated)
    const timeExact = normalizeExactTime(req.body.time_exact);
    if (timeExact === false) {
      return res.status(400).json({ message: 'Exact times must use 24h HH:MM format' });
    }

    // Check if activity exists
    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId);
    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    // Authorize against the trip that owns this record — the route middleware
    // resolves the trip from a client-supplied id, which must not be trusted here.
    if (!authorizeTrip(res, activity.trip_id, req.user.id, 'edit')) return;

    // Reject a bad participant list before anything is written
    if (!checkParticipantsFromRequest(res, activity.trip_id, req.body.participant_ids)) return;

    // Check trip dates
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(activity.trip_id);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // Validate date is within trip range
    if (date < trip.start_date || date > trip.end_date) {
      return res.status(400).json({ message: 'Activity date must be within trip dates' });
    }

    // Handle banner image if uploaded
    let bannerImage = activity.banner_image;

    if (req.file) {
      // Set the new banner image path
      bannerImage = `/uploads/activities/${req.file.filename}`;

      // Try to delete the old image file if it exists
      if (activity.banner_image) {
        try {
          const oldImagePath = resolveUpload(activity.banner_image);
          if (fs.existsSync(oldImagePath)) {
            fs.unlinkSync(oldImagePath);
          }
        } catch (fileError) {
          console.error('Error deleting old banner image:', fileError);
        }
      }
    } else if (req.body.remove_banner === 'true') {
      // Handle explicit request to remove the banner
      if (activity.banner_image) {
        try {
          const oldImagePath = resolveUpload(activity.banner_image);
          if (fs.existsSync(oldImagePath)) {
            fs.unlinkSync(oldImagePath);
          }
        } catch (fileError) {
          console.error('Error deleting banner image:', fileError);
        }
      }
      bannerImage = null;
    }

    // Update activity
    const update = db.prepare(`
      UPDATE activities
      SET name = ?, date = ?, time = ?, time_exact = ?, location = ?,
          confirmation_code = ?, notes = ?, banner_image = ?
      WHERE id = ?
    `);

    update.run(
      name, date, time, timeExact, location, confirmation_code, notes, bannerImage, activityId
    );

    // Participants (subset of trip members; absent field = leave unchanged)
    if (!applyParticipantsFromRequest(res, 'activity', activityId, activity.trip_id, req.body.participant_ids)) return;

    // Get updated activity
    const updatedActivity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId);
    updatedActivity.participant_ids = getParticipantIds('activity', activityId);

    // Broadcast to other users viewing this trip
    emitToTrip(updatedActivity.trip_id, 'activity:updated', updatedActivity);

    return res.status(200).json({
      message: 'Activity updated successfully',
      activity: updatedActivity
    });
  } catch (error) {
    console.error('Update activity error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Delete an activity
 */
const deleteActivity = (req, res) => {
  try {
    const { activityId } = req.params;

    // Check if activity exists
    const activity = db.prepare('SELECT * FROM activities WHERE id = ?').get(activityId);
    if (!activity) {
      return res.status(404).json({ message: 'Activity not found' });
    }

    // Authorize against the trip that owns this record — the route middleware
    // resolves the trip from a client-supplied id, which must not be trusted here.
    if (!authorizeTrip(res, activity.trip_id, req.user.id, 'edit')) return;

    // Get associated documents
    const documents = db.prepare(`
      SELECT * FROM documents
      WHERE reference_type = 'activity' AND reference_id = ?
    `).all(activityId);

    // Start transaction
    db.prepare('BEGIN TRANSACTION').run();

    try {
      // Delete banner image if exists
      if (activity.banner_image) {
        try { // Add try-catch for file deletion
          const imagePath = resolveUpload(activity.banner_image);
          if (fs.existsSync(imagePath)) {
            fs.unlinkSync(imagePath);
          }
        } catch (err) {
          console.error("Error deleting activity banner:", err);
        }
      }

      // Update documents to be unlinked (associated with trip directly)
      // They are already associated with the trip via trip_id column (if migration ran),
      // but we update reference_type/id to move them to the general trip pool.
      db.prepare(`
        UPDATE documents
        SET reference_type = 'trip', reference_id = ?
        WHERE reference_type = 'activity' AND reference_id = ?
      `).run(activity.trip_id, activityId);

      // Delete participant rows (no FK to the polymorphic item tables)
      deleteParticipants('activity', activityId);

      // Linked expenses survive as plain budget entries
      db.prepare(`
        UPDATE expenses SET reference_type = NULL, reference_id = NULL
        WHERE reference_type = 'activity' AND reference_id = ?
      `).run(activityId);

      // Delete activity
      db.prepare('DELETE FROM activities WHERE id = ?').run(activityId);

      // Commit transaction
      db.prepare('COMMIT').run();

      // Broadcast to other users viewing this trip
      emitToTrip(activity.trip_id, 'activity:deleted', Number(activityId));

      return res.status(200).json({
        message: 'Activity deleted successfully'
      });
    } catch (error) {
      // Rollback on error
      db.prepare('ROLLBACK').run();
      throw error;
    }
  } catch (error) {
    console.error('Delete activity error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

module.exports = {
  getTripActivities,
  getActivity,
  createActivity,
  updateActivity,
  deleteActivity
};