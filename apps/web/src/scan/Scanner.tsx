import { parseLotNo } from '@bagcheck/contracts';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { confirmFeedback } from './feedback.js';

/**
 * QR + PDF417 scanner (spec section 6). Lazy-loaded: ZXing is only downloaded when the
 * operator taps Scan, so it does not count against the initial bundle budget.
 * Decodes at most 10 times a second and releases the camera when it closes.
 */
const SCAN_INTERVAL_MS = 100;

export default function Scanner({
  onDetected,
  onClose,
}: {
  onDetected: (lotNo: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [notLot, setNotLot] = useState<string | null>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let controls: IScannerControls | null = null;
    let cancelled = false;
    const reader = new BrowserMultiFormatReader(
      new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE, BarcodeFormat.PDF_417]]]),
      { delayBetweenScanAttempts: SCAN_INTERVAL_MS, delayBetweenScanSuccess: SCAN_INTERVAL_MS },
    );
    reader
      .decodeFromConstraints(
        { audio: false, video: { facingMode: 'environment' } },
        el,
        (result, _err, ctl) => {
          if (!result || done.current) return;
          const text = result.getText();
          const parsed = parseLotNo(text);
          if (!parsed.ok) {
            setNotLot(text.length > 40 ? `${text.slice(0, 40)}…` : text);
            return;
          }
          done.current = true;
          ctl.stop();
          confirmFeedback();
          onDetected(parsed.lotNo);
        },
      )
      .then((c) => {
        if (cancelled) c.stop();
        else controls = c;
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      controls?.stop();
    };
  }, [onDetected]);

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={t('scan')}>
      {failed ? (
        <p className="error" role="alert">
          {t('scanUnavailable')}
        </p>
      ) : (
        <video ref={video} className="camera-preview" playsInline muted autoPlay />
      )}
      <p className="muted" aria-live="polite">
        {notLot ? t('scanNotLot', { text: notLot }) : t('scanHint')}
      </p>
      <button type="button" className="btn btn-secondary" onClick={onClose}>
        {t('cancel')}
      </button>
    </div>
  );
}
