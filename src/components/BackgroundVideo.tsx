import { useEffect, useRef, useState } from 'react';

const VIDEO_SRC = '/assets/bg-trading.mp4?v=2';
const POSTER_SRC = '/assets/bg-trading-poster.jpg?v=2';

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

function shouldSkipMotion(): boolean {
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
    const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    if (conn?.saveData) return true;
    if (conn?.effectiveType && /(^|-)2g$/.test(conn.effectiveType)) return true;
  } catch {
    // fall through to playing the video
  }
  return false;
}

/** Fixed, muted, looping trading-desk video behind the whole app, with a theme-aware scrim. */
export function BackgroundVideo() {
  const [playVideo, setPlayVideo] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const update = () => setPlayVideo(!shouldSkipMotion());
    update();
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.addEventListener('change', update);
    return () => motion.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !playVideo) return;
    v.muted = true;
    v.play().catch(() => {
      // Autoplay blocked: the poster frame stays visible.
    });
  }, [playVideo]);

  return (
    <div className="xvii-bg-video" aria-hidden="true">
      {playVideo && (
        <video
          ref={videoRef}
          autoPlay
          muted
          loop
          playsInline
          preload="auto"
          poster={POSTER_SRC}
          disablePictureInPicture
          tabIndex={-1}
        >
          <source src={VIDEO_SRC} type="video/mp4" />
        </video>
      )}
      <div className="xvii-bg-scrim" />
    </div>
  );
}
