import { AnimatePresence, motion } from 'framer-motion';
import { CloudOff, WifiOff } from 'lucide-react';

interface Props {
  online: boolean;
  /** A globe texture or the country outlines failed to load. */
  assetError: boolean;
}

/**
 * Orbis leans on the network for textures, outlines and live data. When any of
 * that is missing it used to fail silently — an invisible planet and a panel
 * that still claimed to know what was underneath it. Say so instead.
 */
export default function ConnectionBanner({ online, assetError }: Readonly<Props>) {
  const offline = !online;
  const show = offline || assetError;

  let Icon = WifiOff;
  let text = 'You’re offline. Live weather, place names and the ISS tracker are paused.';
  if (!offline && assetError) {
    Icon = CloudOff;
    text = 'Some map data didn’t load, so parts of the globe may look bare. Reload to try again.';
  }

  return (
    <AnimatePresence>
      {show && (
        <motion.div
          className="conn-banner"
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, y: -14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ type: 'spring', stiffness: 380, damping: 32 }}
        >
          <Icon size={15} strokeWidth={2} aria-hidden="true" />
          <span>{text}</span>
          {assetError && !offline && (
            <button type="button" className="conn-retry" onClick={() => globalThis.location.reload()}>
              Reload
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
