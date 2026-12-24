import {useEffect, useState, type ReactNode} from 'react';

// Mount only while a frame is pending. Keep one timer across seeks until a
// frame actually arrives, so continuous waiting still gets feedback.
export function FrameStatus({buffered, failed, children}: {
  buffered: boolean;
  failed: boolean;
  children: ReactNode;
}) {
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!buffered || failed) return;
    const timer = window.setTimeout(() => setDelayed(true), 500);
    return () => window.clearTimeout(timer);
  }, [buffered, failed]);
  return !buffered || failed || delayed ? children : null;
}
