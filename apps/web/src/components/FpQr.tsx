/**
 * Fingerprint QR (#30): show one's own fingerprint as a QR code, and scan the other person's with the camera.
 *
 * The QR is drawn as an SVG path from React (no innerHTML, no data URL, nothing for Trusted Types to block).
 * The camera starts only after a click; frames are decoded in this tab and never stored or sent anywhere.
 */
import jsQR from 'jsqr';
import { useEffect, useMemo, useRef, useState } from 'react';
import { qrMatrix, qrPath } from '../lib/fpqr';
import { Button } from './ui';

export function QrCode({ text, label, size = 200 }: { text: string; label: string; size?: number }) {
  const { n, d } = useMemo(() => {
    const m = qrMatrix(text);
    return { n: m.length + 8, d: qrPath(m) };
  }, [text]);
  return (
    <svg className="qr" role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

type ScanState = { kind: 'starting' } | { kind: 'scanning' } | { kind: 'error'; message: string };

/** Live camera view that calls onResult once with the first QR text it decodes, then stops the camera. */
export function QrScanner({ onResult, onCancel }: { onResult: (text: string) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<ScanState>({ kind: 'starting' });
  const done = useRef(onResult);
  done.current = onResult;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const stop = () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
      if (video.current) video.current.srcObject = null;
    };

    const tick = () => {
      if (stopped) return;
      const v = video.current;
      if (v && ctx && v.readyState >= v.HAVE_CURRENT_DATA && v.videoWidth > 0) {
        // Decode a downscaled frame: enough for a QR held up to the camera, and cheap.
        const scale = Math.min(1, 640 / v.videoWidth);
        canvas.width = Math.round(v.videoWidth * scale);
        canvas.height = Math.round(v.videoHeight * scale);
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const hit = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (hit?.data) {
          stop();
          done.current(hit.data);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setState({ kind: 'error', message: 'This browser gives no camera access here. Type the groups instead.' });
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch (e) {
        const name = e instanceof DOMException ? e.name : '';
        setState({
          kind: 'error',
          message:
            name === 'NotAllowedError'
              ? 'Camera access was refused. Allow it for this site, or type the groups instead.'
              : name === 'NotFoundError'
                ? 'No camera was found. Type the groups instead.'
                : 'The camera could not be started. Type the groups instead.',
        });
        return;
      }
      if (stopped || !video.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      setState({ kind: 'scanning' });
      frame = requestAnimationFrame(tick);
    })();

    return stop;
  }, []);

  return (
    <div className="qr-scanner stack">
      <video ref={video} className="qr-video" muted playsInline aria-label="Camera view" />
      <div className="small muted" role="status" aria-live="polite">
        {state.kind === 'starting'
          ? 'Starting the camera…'
          : state.kind === 'scanning'
            ? 'Hold their fingerprint QR in front of the camera. The picture stays in this browser.'
            : state.message}
      </div>
      <div>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Stop the camera
        </Button>
      </div>
    </div>
  );
}
