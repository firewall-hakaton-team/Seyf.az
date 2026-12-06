import { useState, type ReactNode } from 'react';
import { IconUpload } from './Icons';

/*
 * Drag-to-upload (from the "Drag to upload" interaction board), in Seyf's colours: a rim of dashes that
 * march slowly, a zone that lights up lime and lifts its icon while a file is over it, and a click or
 * Enter/Space that opens the picker. State lives in classes and an SVG rect sized in CSS (no style
 * attributes: CSP). The caller owns the hidden file input and what is done with the files.
 */
export function DropZone({
  title,
  hint,
  onOpen,
  onFiles,
  className,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  onOpen: () => void;
  onFiles: (files: File[]) => void;
  className?: string;
  children?: ReactNode;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`dropzone${over ? ' over' : ''}${className ? ` ${className}` : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles([...e.dataTransfer.files]);
      }}
    >
      <svg className="dz-rim" aria-hidden="true" focusable="false">
        <rect />
      </svg>
      <span className="dz-chip">
        <IconUpload className="dz-glyph" />
      </span>
      <div className="strong">{title}</div>
      {hint ? <div className="muted small">{hint}</div> : null}
      {children}
    </div>
  );
}
