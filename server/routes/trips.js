// server/routes/trips.js
const express = require('express');
const { body } = require('express-validator');
const {
  getUserTrips,
  getTripById,
  createTrip,
  updateTrip,
  deleteTrip,
  shareTrip,
  setTripArchived,
  getTripRecap,
  removeTripMember,
  leaveTrip,
  transferOwnership,
  updateMemberRole,
  updateMyEndDate,
  generatePublicShareToken,
  revokePublicShareToken,
  getTripByPublicToken,
  toggleBrainstormPublic
} = require('../controllers/tripController');
const { getAllTripDocuments } = require('../controllers/documentController');
const { authenticate, checkTripAccess, requireEditAccess, requireOwnerAccess } = require('../middleware/auth');
const upload = require('../utils/fileUpload');

const router = express.Router();

// Public route - Get trip by public share token (no auth required)
router.get('/public/:token', getTripByPublicToken);

// Authentication required for all other trip routes
router.use(authenticate);

// Get user's trips
router.get('/', getUserTrips);

// Get single trip by ID
router.get('/:tripId', checkTripAccess(), getTripById);

// Get all documents for a trip
router.get('/:tripId/documents', checkTripAccess(), getAllTripDocuments);

// Create a new trip
router.post(
  '/',
  upload.image('cover_image'),
  [
    body('name').not().isEmpty().withMessage('Trip name is required'),
    body('start_date').not().isEmpty().withMessage('Start date is required'),
    body('end_date').not().isEmpty().withMessage('End date is required')
  ],
  createTrip
);

// Update a trip
router.put(
  '/:tripId',
  requireEditAccess,
  upload.image('cover_image'),
  [
    body('name').not().isEmpty().withMessage('Trip name is required'),
    body('start_date').not().isEmpty().withMessage('Start date is required'),
    body('end_date').not().isEmpty().withMessage('End date is required')
  ],
  updateTrip
);

// Delete a trip
router.delete('/:tripId', requireOwnerAccess, deleteTrip);

// Share a trip with another user
router.post(
  '/:tripId/share',
  requireOwnerAccess,
  [
    body('email').isEmail().withMessage('Valid email is required'),
    body('role').isIn(['editor', 'viewer']).withMessage('Role must be editor or viewer')
  ],
  shareTrip
);

// Leave a trip yourself (any member but the owner). Registered before the
// :userId route below, which would otherwise take "me" for a user id.
router.delete('/:tripId/members/me', checkTripAccess(), leaveTrip);

// Remove a user from a trip
router.delete('/:tripId/members/:userId', requireOwnerAccess, removeTripMember);

// Hand the trip over to another member (owner only)
router.put('/:tripId/owner', requireOwnerAccess, transferOwnership);

// Update a member's role
router.put(
  '/:tripId/members/:userId/role',
  requireOwnerAccess,
  [
    body('role').isIn(['editor', 'viewer']).withMessage('Role must be editor or viewer')
  ],
  updateMemberRole
);

// Set your own end date on the trip (any member, own row only)
router.put('/:tripId/members/me/end-date', checkTripAccess(), updateMyEndDate);

// Generate public share token (owner only)
router.post('/:tripId/public-share', requireOwnerAccess, generatePublicShareToken);

// Revoke public share token (owner only)
router.delete('/:tripId/public-share', requireOwnerAccess, revokePublicShareToken);

// Toggle public brainstorming access (owner only)
router.put('/:tripId/brainstorm-visibility', requireOwnerAccess, toggleBrainstormPublic);

// Archive / unarchive (owner only)
router.patch('/:tripId/archive', requireOwnerAccess, setTripArchived);

// Aggregate recap (any member; the money section is per-requester)
router.get('/:tripId/recap', checkTripAccess(), getTripRecap);

module.exports = router;
