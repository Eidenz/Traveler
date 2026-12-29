// client/src/components/trips/ActivityModal.jsx
import React, { useRef } from 'react';
import Modal from '../ui/Modal';
import ItemWizard from './ItemWizard';

/**
 * ActivityModal - Modal wrapper for ItemWizard (activity type)
 * This provides the same step-based wizard experience on mobile as on desktop
 */
const ActivityModal = ({
  isOpen,
  onClose,
  tripId,
  activityId = null,
  onSuccess,
  onDelete,
  defaultDate = null,
  tripStartDate,
  tripEndDate,
  members = []
}) => {
  // Closing from outside the wizard (backdrop, Escape) goes through its
  // unsaved-changes check
  const closeGuardRef = useRef(null);
  const guardedClose = () => {
    if (closeGuardRef.current && !closeGuardRef.current()) return;
    onClose();
  };

  if (!isOpen) return null;

  return (
    <Modal isOpen={isOpen} onClose={guardedClose} size="lg" noPadding>
      <div className="h-[80vh] max-h-[700px]">
        <ItemWizard
          type="activity"
          itemId={activityId}
          tripId={tripId}
          defaultDate={defaultDate}
          onSuccess={onSuccess}
          onDelete={onDelete}
          onClose={onClose}
          closeGuardRef={closeGuardRef}
          tripStartDate={tripStartDate}
          tripEndDate={tripEndDate}
          members={members}
        />
      </div>
    </Modal>
  );
};

export default ActivityModal;