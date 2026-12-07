import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button } from './ui/Button';
import { containDialogFocus } from '../utils/dialog-focus';
import { errorMessage } from '../utils/errors';

interface BarcodeScannerProps {
  onDetect: (value: string) => void;
  onClose: () => void;
  /** Keep the camera open and keep scanning (the register): each new code calls onDetect */
  continuous?: boolean;
  /** Shown under the camera in continuous mode: what was just added, the cart total, Done */
  footer?: ReactNode;
  /** Sit in the page instead of a pop-up (the phone sell screen): a short camera strip with torch and close */
  inline?: boolean;
}

/** The camera reads one barcode many times a second: the same code within this window counts once */
export const SAME_CODE_MS = 1500;

/** Lets a code through unless it's the same one seen a moment ago */
export function makeRepeatGuard(windowMs = SAME_CODE_MS, now = () => Date.now()) {
  let last = '';
  let at = 0;
  return (code: string): boolean => {
    const t = now();
    if (code === last && t - at < windowMs) { at = t; return false; }
    last = code; at = t;
    return true;
  };
}

const SHAPE_DETECTOR_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];

// Most-specific constraints first; we fall back to looser ones if the
// device/browser rejects them (OverconstrainedError).
const VIDEO_CONSTRAINTS: MediaStreamConstraints[] = [
  {
    video: {
      facingMode: 'environment',
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      advanced: [{ focusMode: 'continuous' }],
    } as unknown as MediaTrackConstraints,
  },
  { video: { facingMode: 'environment' } },
  { video: true },
];

export function BarcodeScanner({ onDetect, onClose, continuous = false, footer, inline = false }: BarcodeScannerProps) {
  // the latest handler, without restarting the camera when it changes
  const onDetectRef = useRef(onDetect);
  onDetectRef.current = onDetect;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const manualId = useId();
  useEffect(() => {
    if (inline) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { dialog?.close(); document.body.style.overflow = overflow; };
  }, [inline]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualValue, setManualValue] = useState('');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let frameId = 0;
    let controls: { stop: () => void } | null = null;
    const fresh = makeRepeatGuard();
    /** true when scanning should stop (single-scan mode) */
    const found = (code: string): boolean => {
      if (!continuous) { onDetectRef.current(code); return true; }
      if (fresh(code)) onDetectRef.current(code);
      return false;
    };

    const setupTrack = (mediaStream: MediaStream) => {
      const track = mediaStream.getVideoTracks()[0];
      if (!track) return;
      trackRef.current = track;
      const capabilities = track.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
      if (capabilities?.torch) setTorchSupported(true);
    };

    const getStream = async (): Promise<MediaStream> => {
      let lastErr: unknown;
      for (const constraints of VIDEO_CONSTRAINTS) {
        try {
          return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('Unable to access the camera.');
    };

    const startShapeDetector = async () => {
      const detector = new window.BarcodeDetector!({ formats: SHAPE_DETECTOR_FORMATS });

      const scan = async () => {
        if (stopped || !videoRef.current) return;
        try {
          const codes = await detector.detect(videoRef.current);
          if (codes.length > 0 && found(codes[0].rawValue)) return;
        } catch {
          // Ignore transient per-frame detection errors and keep scanning.
        }
        frameId = requestAnimationFrame(scan);
      };

      const mediaStream = await getStream();
      if (stopped) {
        mediaStream.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = mediaStream;
      setupTrack(mediaStream);
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
        await videoRef.current.play().catch(() => {});
      }
      frameId = requestAnimationFrame(scan);
    };

    const startZXing = async () => {
      const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
        import('@zxing/browser'),
        import('@zxing/library'),
      ]);
      if (stopped || !videoRef.current) return;

      const hints = new Map();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128,
        BarcodeFormat.CODE_39,
        BarcodeFormat.QR_CODE,
      ]);
      hints.set(DecodeHintType.TRY_HARDER, true);

      const reader = new BrowserMultiFormatReader(hints);

      let lastErr: unknown;
      for (const constraints of VIDEO_CONSTRAINTS) {
        if (stopped || !videoRef.current) return;
        try {
          const scanControls = await reader.decodeFromConstraints(constraints, videoRef.current, (result) => {
            if (result && found(result.getText())) scanControls.stop();
          });
          if (stopped) {
            scanControls.stop();
            return;
          }
          controls = scanControls;
          const mediaStream = videoRef.current.srcObject as MediaStream | null;
          if (mediaStream) setupTrack(mediaStream);
          return;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('Unable to access the camera.');
    };

    const start = async () => {
      if (window.BarcodeDetector) {
        try {
          await startShapeDetector();
          return;
        } catch {
          // Fall back to ZXing below. Release any stream the attempt opened.
          stream?.getTracks().forEach((t) => t.stop());
          stream = null;
          cancelAnimationFrame(frameId);
        }
      }
      try {
        await startZXing();
      } catch (err) {
        if (!stopped) setError(errorMessage(err, 'access the camera'));
      }
    };

    start();

    return () => {
      stopped = true;
      cancelAnimationFrame(frameId);
      stream?.getTracks().forEach((t) => t.stop());
      controls?.stop();
    };
  }, [continuous]);

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn }] } as unknown as MediaTrackConstraints);
      setTorchOn(!torchOn);
    } catch {
      // Torch toggle is best-effort; ignore unsupported devices.
    }
  };

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const value = manualValue.trim();
    if (value) onDetect(value);
    if (continuous) setManualValue('');
  };

  if (inline) {
    return (
      <div className="relative overflow-hidden rounded-2xl bg-black" aria-label="Camera scanner">
        {error
          ? <p className="m-0 flex min-h-[180px] items-center justify-center p-5 text-center text-sm text-white/85">{error}</p>
          : <video ref={videoRef} className="block h-[32vh] max-h-[280px] min-h-[180px] w-full object-cover" muted playsInline />}
        {!error && (
          <span aria-hidden="true" className="pointer-events-none absolute inset-x-[14%] top-[18%] h-[46%] rounded-xl border-2 border-white/85">
            <span className="scan-line absolute inset-x-3 h-0.5 rounded-full bg-brand shadow-[0_0_12px_var(--color-brand)]" />
          </span>
        )}
        <div className="absolute right-2 top-2 flex gap-2">
          {torchSupported && (
            <button type="button" onClick={toggleTorch} aria-pressed={torchOn} className="inline-flex h-11 items-center rounded-full bg-black/55 px-4 text-[13px] font-semibold text-white backdrop-blur">
              {torchOn ? 'Torch off' : 'Torch'}
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Turn the camera off" className="inline-flex size-11 items-center justify-center rounded-full bg-black/55 text-lg text-white backdrop-blur">✕</button>
        </div>
        {footer && <div className="absolute inset-x-2 bottom-2">{footer}</div>}
      </div>
    );
  }

  return (
    <dialog ref={dialogRef} className="scanner-overlay" aria-label="Scan barcode" aria-modal="true" onKeyDown={containDialogFocus} onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="scanner-frame">
        {error ? (
          <div className="alert alert-error">{error}</div>
        ) : (
          <div className="scanner-video-wrap">
            <video ref={videoRef} className="scanner-video" muted playsInline />
            <div className="scanner-guide" />
          </div>
        )}
        <p className="scanner-hint">{continuous ? 'Scan each item. The camera stays on.' : 'Point the camera at a barcode'}</p>
        <div className="btn-row">
          {torchSupported && (
            <Button type="button" variant="ghost" className="btn-sm" onClick={toggleTorch}>
              {torchOn ? 'Torch off' : 'Torch on'}
            </Button>
          )}
          {!continuous && (
            <Button type="button" variant="ghost" className="btn-sm" onClick={onClose}>
              Cancel
            </Button>
          )}
        </div>
        {continuous && footer}
        <form className="scanner-manual" onSubmit={handleManualSubmit}>
          <label className="form-label" htmlFor={manualId}>Barcode</label>
          <input
            id={manualId}
            className="form-input"
            placeholder="Or type the code manually"
            value={manualValue}
            onChange={(e) => setManualValue(e.target.value)}
          />
          <Button type="submit" className="btn-sm">
            Use code
          </Button>
        </form>
      </div>
    </dialog>
  );
}
