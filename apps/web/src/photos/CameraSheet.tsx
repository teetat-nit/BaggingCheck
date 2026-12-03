import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { captureFrame, type EncodedPhoto, PhotoTooLargeError } from './compress.js';

/** Missing on plain-http pages and some in-app browsers, whatever the DOM types say. */
const hasCamera = () =>
  'mediaDevices' in navigator && typeof navigator.mediaDevices.getUserMedia === 'function';

/**
 * In-app camera (spec section 6, prototype "In-app camera"): rear camera through
 * getUserMedia, an overlay naming the Lot, Area, time and photographer, and one shot that
 * returns to the Lot. In-app camera only: nothing is picked from or saved to the gallery,
 * and the stream is released as soon as the screen closes.
 */
export const CameraSheet = ({
  lotNo,
  areaCode,
  areaLabel,
  photographer,
  onCapture,
  onClose,
}: {
  lotNo: string;
  areaCode: string;
  areaLabel: string;
  photographer: string;
  onCapture: (photo: EncodedPhoto) => void;
  onClose: () => void;
}) => {
  const { t, i18n } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(() => !hasCamera());
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const tick = setInterval(() => {
      setNow(new Date());
    }, 1000);
    return () => {
      clearInterval(tick);
    };
  }, []);

  useEffect(() => {
    let stream: MediaStream | null = null;
    const run = { cancelled: false };
    // A function, so the check after `await` is not narrowed away by the compiler.
    const live = () => !run.cancelled;
    if (!hasCamera()) return;
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      })
      .then(async (s) => {
        if (run.cancelled) {
          for (const tr of s.getTracks()) tr.stop();
          return;
        }
        stream = s;
        const el = video.current;
        if (!el) return;
        el.srcObject = s;
        await el.play().catch(() => undefined);
        if (live()) setReady(true);
      })
      .catch(() => {
        if (!run.cancelled) setFailed(true);
      });
    return () => {
      run.cancelled = true;
      for (const tr of stream?.getTracks() ?? []) tr.stop();
    };
  }, []);

  const shoot = async () => {
    const el = video.current;
    if (!el) return;
    setBusy(true);
    setError(null);
    try {
      onCapture(await captureFrame(el));
      onClose();
    } catch (err) {
      setError(err instanceof PhotoTooLargeError ? 'photoTooLarge' : 'cameraCaptureFailed');
      setBusy(false);
    }
  };

  const time = now.toLocaleString(i18n.language.startsWith('th') ? 'th-TH' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });

  return (
    <div className="sheet sheet-dark" role="dialog" aria-modal="true" aria-label={t('takePhoto')}>
      <p className="sheet-title">{t('cameraTitle', { lotNo, code: areaCode })}</p>
      <div className="viewfinder">
        {failed ? (
          <p className="error-on-dark" role="alert">
            {t('cameraUnavailable')}
          </p>
        ) : (
          <video ref={video} className="camera-preview" playsInline muted autoPlay />
        )}
        <div className="camera-overlay">
          {t('cameraOverlay', { lotNo, area: areaLabel })}
          <br />
          {time} · {photographer}
        </div>
      </div>
      {error && (
        <p className="error-on-dark" role="alert">
          {t(error)}
        </p>
      )}
      <div className="camera-controls">
        <button type="button" className="btn btn-ghost-dark" onClick={onClose}>
          {t('cancel')}
        </button>
        <button
          type="button"
          className="shutter"
          aria-label={t('takePhoto')}
          disabled={failed || !ready || busy}
          onClick={() => void shoot()}
        />
        <span className="camera-controls-spacer" />
      </div>
    </div>
  );
};
