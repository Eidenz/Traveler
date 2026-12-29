// server/controllers/lodgingController.js
const { db } = require('../db/database');
const { resolveUpload } = require('../utils/uploadPaths');
const { authorizeTrip } = require('../utils/tripAuth');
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
 * Get all lodging for a trip
 */
const getTripLodging = (req, res) => {
  try {
    const { tripId } = req.params;
    const userId = req.user.id;

    // Get lodging - filter document count to exclude personal documents from other users
    const lodging = db.prepare(`
      SELECT l.*,
        (SELECT COUNT(*) FROM documents d WHERE d.reference_type = 'lodging' AND d.reference_id = l.id AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)) as has_documents
      FROM lodging l
      WHERE l.trip_id = ?
      ORDER BY l.check_in
    `).all(userId, tripId);

    attachParticipants('lodging', lodging);

    return res.status(200).json({ lodging });
  } catch (error) {
    console.error('Get lodging error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Get a single lodging item
 */
const getLodging = (req, res) => {
  try {
    const { lodgingId } = req.params;

    // Get lodging
    const lodging = db.prepare(`
      SELECT l.*
      FROM lodging l
      WHERE l.id = ?
    `).get(lodgingId);

    if (!lodging) {
      return res.status(404).json({ message: 'Lodging not found' });
    }

    // Authorize against the trip that owns this record — the route middleware
    // resolves the trip from a client-supplied id, which must not be trusted here.
    if (!authorizeTrip(res, lodging.trip_id, req.user.id, 'view')) return;

    // Get documents - filter personal documents to only show to uploader
    const documents = db.prepare(`
      SELECT d.id, d.file_name, d.file_type, d.file_path, d.url, d.created_at, d.is_personal
      FROM documents d
      WHERE d.reference_type = 'lodging' AND d.reference_id = ?
        AND (d.is_personal = 0 OR d.is_personal IS NULL OR d.uploaded_by = ?)
    `).all(lodgingId, req.user.id);

    lodging.participant_ids = getParticipantIds('lodging', lodgingId);

    return res.status(200).json({
      lodging,
      documents
    });
  } catch (error) {
    console.error('Get lodging error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Create a new lodging item
 */
const createLodging = (req, res) => {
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
      address,
      check_in,
      check_out,
      confirmation_code,
      notes
    } = req.body;

    // Check if trip exists
    const trip = db.prepare('SELECT * FROM trips WHERE id = ?').get(tripId);
    if (!trip) {
      return res.status(404).json({ message: 'Trip not found' });
    }

    // A stay cannot end before it starts ('YYYY-MM-DD' compares as text)
    if (check_in && check_out && String(check_out).slice(0, 10) < String(check_in).slice(0, 10)) {
      return res.status(400).json({ message: 'Check-out cannot be before check-in' });
    }

    // Reject a bad participant list before anything is written
    if (!checkParticipantsFromRequest(res, tripId, req.body.participant_ids)) return;

    // Handle banner image if uploaded
    let bannerImage = null;
    if (req.file) {
      bannerImage = `/uploads/lodging/${req.file.filename}`;
    }

    // Insert lodging
    const insert = db.prepare(`
      INSERT INTO lodging (
        trip_id, name, address, check_in, check_out,
        confirmation_code, notes, banner_image
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const result = insert.run(
      tripId, name, address, check_in, check_out, confirmation_code, notes, bannerImage
    );

    // Get the created lodging
    const lodging = db.prepare('SELECT * FROM lodging WHERE id = ?').get(result.lastInsertRowid);

    // Participants (subset of trip members; absent/empty field = everyone)
    if (!applyParticipantsFromRequest(res, 'lodging', lodging.id, tripId, req.body.participant_ids)) return;
    lodging.participant_ids = getParticipantIds('lodging', lodging.id);

    // Queue notification emails for other trip members (batched)
    const updateData = {
      lodgingName: name,
      lodgingAddress: address || 'N/A',
      lodgingCheckIn: formatEmailDate(check_in),
      lodgingCheckOut: formatEmailDate(check_out),
      lodgingCode: confirmation_code || '',
      lodgingImage: bannerImage ? `${process.env.FRONTEND_URL}${bannerImage}` : null
    };

    queueNotificationsForTripMembers(tripId, updaterUserId, 'lodging', updateData, {
      name: trip.name,
      location: trip.location
    });

    // Broadcast to other users viewing this trip
    emitToTrip(tripId, 'lodging:created', lodging);

    return res.status(201).json({
      message: 'Lodging added successfully',
      lodging
    });
  } catch (error) {
    console.error('Create lodging error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Update a lodging item
 */
const updateLodging = (req, res) => {
  try {
    // Validate input
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const { lodgingId } = req.params;
    const {
      name,
      address,
      check_in,
      check_out,
      confirmation_code,
      notes
    } = req.body;

    // Check if lodging exists
    const lodging = db.prepare('SELECT * FROM lodging WHERE id = ?').get(lodgingId);
    if (!lodging) {
      return res.status(404).json({ message: 'Lodging not found' });
    }

    // Authorize against the trip that owns this record — the route middleware
    // resolves the trip from a client-supplied id, which must not be trusted here.
    if (!authorizeTrip(res, lodging.trip_id, req.user.id, 'edit')) return;

    // A stay cannot end before it starts ('YYYY-MM-DD' compares as text)
    if (check_in && check_out && String(check_out).slice(0, 10) < String(check_in).slice(0, 10)) {
      return res.status(400).json({ message: 'Check-out cannot be before check-in' });
    }

    // Reject a bad participant list before anything is written
    if (!checkParticipantsFromRequest(res, lodging.trip_id, req.body.participant_ids)) return;

    // Handle banner image if uploaded
    let bannerImage = lodging.banner_image;

    if (req.file) {
      // Set the new banner image path
      bannerImage = `/uploads/lodging/${req.file.filename}`;

      // Try to delete the old image file if it exists
      if (lodging.banner_image) {
        try {
          const oldImagePath = resolveUpload(lodging.banner_image);
          if (fs.existsSync(oldImagePath)) {
            fs.unlinkSync(oldImagePath);
          }
        } catch (fileError) {
          console.error('Error deleting old banner image:', fileError);
        }
      }
    } else if (req.body.remove_banner === 'true') {
      // Handle explicit request to remove the banner
      if (lodging.banner_image) {
        try {
          const oldImagePath = resolveUpload(lodging.banner_image);
          if (fs.existsSync(oldImagePath)) {
            fs.unlinkSync(oldImagePath);
          }
        } catch (fileError) {
          console.error('Error deleting banner image:', fileError);
        }
      }
      bannerImage = null;
    }

    // Update lodging
    const update = db.prepare(`
      UPDATE lodging
      SET name = ?, address = ?, check_in = ?, check_out = ?,
          confirmation_code = ?, notes = ?, banner_image = ?
      WHERE id = ?
    `);

    update.run(
      name, address, check_in, check_out, confirmation_code, notes, bannerImage, lodgingId
    );

    // Participants (subset of trip members; absent field = leave unchanged)
    if (!applyParticipantsFromRequest(res, 'lodging', lodgingId, lodging.trip_id, req.body.participant_ids)) return;

    // Get updated lodging
    const updatedLodging = db.prepare('SELECT * FROM lodging WHERE id = ?').get(lodgingId);
    updatedLodging.participant_ids = getParticipantIds('lodging', lodgingId);

    // Broadcast to other users viewing this trip
    emitToTrip(updatedLodging.trip_id, 'lodging:updated', updatedLodging);

    return res.status(200).json({
      message: 'Lodging updated successfully',
      lodging: updatedLodging
    });
  } catch (error) {
    console.error('Update lodging error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Delete a lodging item
 */
const deleteLodging = (req, res) => {
  try {
    const { lodgingId } = req.params;

    // Check if lodging exists
    const lodging = db.prepare('SELECT * FROM lodging WHERE id = ?').get(lodgingId);
    if (!lodging) {
      return res.status(404).json({ message: 'Lodging not found' });
    }

    // Authorize against the trip that owns this record — the route middleware
    // resolves the trip from a client-supplied id, which must not be trusted here.
    if (!authorizeTrip(res, lodging.trip_id, req.user.id, 'edit')) return;

    // Get associated documents
    const documents = db.prepare(`
      SELECT * FROM documents
      WHERE reference_type = 'lodging' AND reference_id = ?
    `).all(lodgingId);

    // Start transaction
    db.prepare('BEGIN TRANSACTION').run();

    try {
      // Delete banner image if exists
      if (lodging.banner_image) {
        try { // Add try-catch for file deletion
          const imagePath = resolveUpload(lodging.banner_image);
          if (fs.existsSync(imagePath)) {
            fs.unlinkSync(imagePath);
          }
        } catch (err) {
          console.error("Error deleting lodging banner:", err);
        }
      }

      // Update documents to be unlinked (associated with trip directly)
      db.prepare(`
        UPDATE documents
        SET reference_type = 'trip', reference_id = ?
        WHERE reference_type = 'lodging' AND reference_id = ?
      `).run(lodging.trip_id, lodgingId);

      // Delete participant rows (no FK to the polymorphic item tables)
      deleteParticipants('lodging', lodgingId);

      // Linked expenses survive as plain budget entries
      db.prepare(`
        UPDATE expenses SET reference_type = NULL, reference_id = NULL
        WHERE reference_type = 'lodging' AND reference_id = ?
      `).run(lodgingId);

      // Delete lodging
      db.prepare('DELETE FROM lodging WHERE id = ?').run(lodgingId);

      // Commit transaction
      db.prepare('COMMIT').run();

      // Broadcast to other users viewing this trip
      emitToTrip(lodging.trip_id, 'lodging:deleted', Number(lodgingId));

      return res.status(200).json({
        message: 'Lodging deleted successfully'
      });
    } catch (error) {
      // Rollback on error
      db.prepare('ROLLBACK').run();
      throw error;
    }
  } catch (error) {
    console.error('Delete lodging error:', error);
    return res.status(500).json({ message: 'Server error' });
  }
};

module.exports = {
  getTripLodging,
  getLodging,
  createLodging,
  updateLodging,
  deleteLodging
};