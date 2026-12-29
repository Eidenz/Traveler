// client/src/components/ui/Modal.jsx
import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';

// Open modals, in the order they were opened. Escape closes only the one on
// top (it used to close every open modal at once), and page scrolling is
// given back only when the last one goes — with the value it had before.
const openModals = [];
let bodyOverflowBefore = '';

const Modal = ({
  isOpen,
  onClose,
  title,
  children,
  size = 'md',
  closeOnOutsideClick = true,
  showCloseButton = true,
  noPadding = false,
  className = '',
}) => {
  const modalRef = useRef(null);
  // The latest onClose without re-registering the key listener on each render
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Escape key + page scroll lock
  useEffect(() => {
    if (!isOpen) return undefined;

    const id = {};
    if (openModals.length === 0) {
      bodyOverflowBefore = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openModals.push(id);

    const handleEsc = (e) => {
      if (e.key === 'Escape' && openModals[openModals.length - 1] === id) {
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', handleEsc);

    return () => {
      document.removeEventListener('keydown', handleEsc);
      const index = openModals.indexOf(id);
      if (index !== -1) openModals.splice(index, 1);
      if (openModals.length === 0) {
        document.body.style.overflow = bodyOverflowBefore;
      }
    };
  }, [isOpen]);

  // Close on a click on the backdrop — one that both started and ended
  // there. Selecting text in a field and letting go outside the box is a
  // click on the backdrop as far as the browser is concerned, and used to
  // throw the whole form away.
  const pressedOnBackdrop = useRef(false);
  const isBackdrop = (e) => modalRef.current && !modalRef.current.contains(e.target);
  const handleBackdropPress = (e) => {
    pressedOnBackdrop.current = isBackdrop(e);
  };
  const handleOutsideClick = (e) => {
    const started = pressedOnBackdrop.current;
    pressedOnBackdrop.current = false;
    if (closeOnOutsideClick && started && isBackdrop(e)) {
      onClose();
    }
  };

  // Modal sizes
  const sizes = {
    sm: 'max-w-md',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
    full: 'max-w-full mx-4',
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black bg-opacity-50 animate-fade-in"
      onMouseDown={handleBackdropPress}
      onClick={handleOutsideClick}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className={`
          w-full ${sizes[size]} bg-white dark:bg-gray-800 rounded-xl shadow-lg 
          animate-slide-up overflow-hidden
          ${className}
        `}
      >
        {title && (
          <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-700">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white">{title}</h3>
            {showCloseButton && (
              <button
                onClick={onClose}
                className="p-1 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-white rounded-full hover:bg-gray-100 dark:hover:bg-gray-700 focus:outline-none"
              >
                <X size={20} />
              </button>
            )}
          </div>
        )}
        <div className={noPadding ? '' : 'overflow-y-auto max-h-[calc(100vh-200px)]'}>
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
};

export default Modal;