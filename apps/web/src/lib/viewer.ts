/**
 * The app side of the viewer-frame protocol (@seyf/contracts: VIEWER_HANDSHAKE, ViewerRequest/Response).
 *
 * The frame is <iframe sandbox="allow-scripts"> on the viewer origin, so its document has an OPAQUE
 * origin. An opaque origin cannot be named as a postMessage targetOrigin, so the single handshake
 * message is posted with '*'. That message carries nothing but a MessagePort; every later message
 * (file bytes in, verdicts out) travels over the private channel only.
 * Keys, tokens and sealed keys never enter the frame: only plaintext the user is about to view or scan.
 */
import { VIEWER_HANDSHAKE, type ViewerRequest, type ViewerResponse } from '@seyf/contracts';

const READY_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 180_000;

export class ViewerChannel {
  private port: MessagePort | null = null;
  private pending: { resolve: (r: ViewerResponse) => void; reject: (e: Error) => void; timer: number } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;

  /** Run the handshake against the frame's window; resolves when the frame answers `ready`. */
  static connect(frameWindow: Window): Promise<ViewerChannel> {
    const ch = new ViewerChannel();
    const mc = new MessageChannel();
    ch.port = mc.port1;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        ch.close();
        reject(new Error('viewer-timeout'));
      }, READY_TIMEOUT_MS);
      mc.port1.onmessage = (e: MessageEvent) => {
        const msg = e.data as ViewerResponse;
        if (!ch.pending && msg?.kind === 'ready') {
          window.clearTimeout(timer);
          mc.port1.onmessage = (ev: MessageEvent) => ch.onResponse(ev.data as ViewerResponse);
          resolve(ch);
        }
      };
      // '*' because the frame's origin is opaque; the message carries only the port.
      frameWindow.postMessage({ type: VIEWER_HANDSHAKE }, '*', [mc.port2]);
    });
  }

  private onResponse(msg: ViewerResponse): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    window.clearTimeout(p.timer);
    p.resolve(msg);
  }

  /** One request at a time (the protocol has no ids). `data` is transferred, i.e. detached here. */
  request(req: ViewerRequest): Promise<ViewerResponse> {
    const run = () =>
      new Promise<ViewerResponse>((resolve, reject) => {
        if (this.closed || !this.port) return reject(new Error('viewer-closed'));
        const timer = window.setTimeout(() => {
          this.pending = null;
          reject(new Error('viewer-timeout'));
        }, REQUEST_TIMEOUT_MS);
        this.pending = { resolve, reject, timer };
        this.port.postMessage(req, [req.data]);
      });
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  close(): void {
    this.closed = true;
    if (this.pending) {
      window.clearTimeout(this.pending.timer);
      this.pending.reject(new Error('viewer-closed'));
      this.pending = null;
    }
    this.port?.close();
    this.port = null;
  }
}
