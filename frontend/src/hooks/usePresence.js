import { useEffect, useState } from 'react';

// The caller deactivates focus and accessibility immediately on close.
// Keep just the visual layer for the short exit transition, even on rapid toggles.
export function usePresence(open) {
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  useEffect(() => {
    if (open || !present) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => setPresent(false), reduced ? 0 : 165);
    return () => clearTimeout(timer);
  }, [open, present]);
  return present;
}
