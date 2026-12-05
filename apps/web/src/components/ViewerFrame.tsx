import { useEffect, useRef } from 'react';
import { ENV } from '../lib/env';
import { ViewerChannel } from '../lib/viewer';
import { onWipe } from '../lib/wipe';

/**
 * The sandboxed viewer / policy-check frame. sandbox="allow-scripts" ONLY: no same-origin, no forms,
 * no popups, no top navigation, no downloads. The frame document therefore has an opaque origin.
 *
 * The handshake happens once, on the first `load`. If the frame ever loads a second document
 * (it navigated itself), the channel is closed and never re-offered: a new document in that frame is
 * not one we started.
 */
export function ViewerFrame({
  visible,
  title,
  onChannel,
  onBroken,
}: {
  visible: boolean;
  title: string;
  onChannel: (ch: ViewerChannel | null) => void;
  onBroken?: (message: string) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const loads = useRef(0);
  const channel = useRef<ViewerChannel | null>(null);
  const cb = useRef({ onChannel, onBroken });
  cb.current = { onChannel, onBroken };

  useEffect(() => {
    // The protocol never uses window messages after the handshake. Anything arriving on window is
    // checked against our frame and otherwise ignored; we never act on window messages.
    const onMessage = (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow) return;
    };
    window.addEventListener('message', onMessage);
    const close = () => {
      channel.current?.close();
      channel.current = null;
    };
    const unwipe = onWipe(close);
    return () => {
      window.removeEventListener('message', onMessage);
      close();
      unwipe();
      cb.current.onChannel(null);
    };
  }, []);

  const onLoad = () => {
    loads.current += 1;
    if (loads.current > 1) {
      channel.current?.close();
      channel.current = null;
      cb.current.onChannel(null);
      cb.current.onBroken?.('The viewer frame loaded an unexpected document and was disconnected.');
      return;
    }
    const w = ref.current?.contentWindow;
    if (!w) return;
    ViewerChannel.connect(w).then(
      (ch) => {
        channel.current = ch;
        cb.current.onChannel(ch);
      },
      () => cb.current.onBroken?.('The secure viewer did not start. Check that the viewer origin is reachable.'),
    );
  };

  return (
    <iframe
      ref={ref}
      title={title}
      src={`${ENV.VIEWER_ORIGIN}/`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className={visible ? 'viewer-frame' : 'viewer-frame hidden'}
      onLoad={onLoad}
      aria-hidden={visible ? undefined : true}
      tabIndex={visible ? undefined : -1}
    />
  );
}
