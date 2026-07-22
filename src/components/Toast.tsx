import { AnimatePresence, motion } from 'framer-motion';

interface ToastProps {
  message: string | null;
}

export default function Toast({ message }: Readonly<ToastProps>) {
  // The live region is always mounted (empty when idle) and only its text
  // changes — several screen readers announce mutations only to a region that
  // was already present, so mounting the region together with its first message
  // (the old behaviour) could silently drop that announcement.
  return (
    <div className="toast-region" role="status" aria-live="polite" aria-atomic="true">
      <AnimatePresence>
        {message && (
          <motion.div
            className="toast glass-pill"
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 380, damping: 30 }}
          >
            {message}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
