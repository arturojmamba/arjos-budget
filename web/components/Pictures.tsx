/**
 * Pictures kept with a transaction, such as a receipt: thumbnails under its notes, Add picture (on a phone
 * that offers the camera), and a full-screen viewer. A photo is shrunk on this device before it's sent,
 * so a 12-megapixel receipt is a few hundred KB. Stored by server/pictures.ts.
 */
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type Picture } from '../api.ts';
import { useApp, useConfirm } from './ui.tsx';
import { Icon } from './Icon.tsx';

/** Longest side a kept picture has: enough to read a receipt. */
const LONGEST = 2000;
const MAX = 10;

/** A picture not saved yet (a new transaction's), or one waiting to be sent. */
export interface PendingPicture { key: string; name: string; data: string; width: number; height: number }

/** Shrink a photo to LONGEST pixels as a JPEG, the way it will be kept. */
export async function shrink(file: File): Promise<PendingPicture> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => fail(new Error(`Coil can’t read “${file.name}”. Use a JPEG or PNG photo`));
      i.src = url;
    });
    const scale = Math.min(1, LONGEST / Math.max(img.naturalWidth, img.naturalHeight));
    const width = Math.max(1, Math.round(img.naturalWidth * scale)), height = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); // transparent PNGs get a white page, not black
    ctx.drawImage(img, 0, 0, width, height);
    const name = file.name.replace(/\.[^.]+$/, '') || 'Picture';
    return { key: `${Date.now()}-${Math.random()}`, name: `${name}.jpg`, data: canvas.toDataURL('image/jpeg', 0.82), width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Send pictures for a transaction that's just been saved. */
export async function uploadPictures(transactionId: number, pending: PendingPicture[]) {
  for (const p of pending) await api.post(`/api/transactions/${transactionId}/pictures`, { name: p.name, data: p.data, width: p.width, height: p.height });
}

type Shown = { key: string; name: string; src: string; saved?: Picture; pending?: PendingPicture };

/**
 * The Pictures field. With a saved transaction, adding and deleting happen straight away; with a new one
 * they wait in `pending` until the transaction is saved.
 */
export function PicturesField({ transactionId, saved, onSavedChange, pending, onPendingChange }: {
  transactionId: number | null;
  saved: Picture[]; onSavedChange: (p: Picture[]) => void;
  pending: PendingPicture[]; onPendingChange: (p: PendingPicture[]) => void;
}) {
  const { toast, refresh } = useApp();
  const [confirm, confirmNode] = useConfirm();
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const shown: Shown[] = [
    ...saved.map((p) => ({ key: `s${p.id}`, name: p.name, src: `/api/pictures/${p.id}`, saved: p })),
    ...pending.map((p) => ({ key: p.key, name: p.name, src: p.data, pending: p })),
  ];
  const room = MAX - shown.length;

  async function add(files: FileList | null) {
    if (!files?.length) return;
    const list = [...files].slice(0, room);
    if (files.length > room) toast(`A transaction can keep up to ${MAX} pictures`);
    setBusy(true);
    try {
      const made: PendingPicture[] = [];
      for (const f of list) made.push(await shrink(f));
      if (transactionId == null) { onPendingChange([...pending, ...made]); return; }
      const added: Picture[] = [];
      for (const p of made) added.push(await api.post<Picture>(`/api/transactions/${transactionId}/pictures`, { name: p.name, data: p.data, width: p.width, height: p.height }));
      onSavedChange([...saved, ...added]);
      refresh();
    } catch (err: any) {
      toast(err.message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function remove(s: Shown) {
    if (s.pending) { onPendingChange(pending.filter((p) => p.key !== s.pending!.key)); return true; }
    // The viewer closes first (PictureViewer's onDelete), so this question is never hidden behind it.
    if (!await confirm('Delete this picture? This can’t be undone.', { label: 'Delete', danger: true })) return false;
    try {
      await api.del(`/api/pictures/${s.saved!.id}`);
      onSavedChange(saved.filter((p) => p.id !== s.saved!.id));
      refresh();
      return true;
    } catch (err: any) { toast(err.message); return false; }
  }

  return (
    <div className="pictures">
      {shown.length > 0 && (
        <ul className="picture-grid">
          {shown.map((s, i) => (
            <li key={s.key}>
              <button type="button" className="picture-thumb" onClick={() => setViewing(i)} aria-label={`Open ${s.name}`} title={s.name}>
                <img src={s.src} alt="" loading="lazy" />
              </button>
              <button type="button" className="icon-btn sm picture-del" onClick={() => remove(s)} aria-label={`Delete ${s.name}`} title="Delete"><Icon name="x" size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      {room > 0 && (
        <label className={`btn btn-sm picture-add ${busy ? 'disabled' : ''}`}>
          <input ref={input} type="file" accept="image/*" multiple disabled={busy} onChange={(e) => add(e.target.files)} />
          <Icon name="photo" size={16} />{busy ? 'Adding…' : 'Add picture'}
        </label>
      )}
      {viewing != null && shown[viewing] && (
        <PictureViewer items={shown} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)}
          onDelete={(s) => { setViewing(null); remove(s); }} />
      )}
      {/* Outside the transaction's <form>: its buttons would otherwise submit it. */}
      {confirmNode && createPortal(confirmNode, document.body)}
    </div>
  );
}

/** One picture at a time, as large as the window, with arrows between them. */
function PictureViewer({ items, index, onIndex, onClose, onDelete }: {
  items: Shown[]; index: number; onIndex: (i: number) => void; onClose: () => void; onDelete: (s: Shown) => void;
}) {
  const s = items[index];
  const many = items.length > 1;
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowLeft' && many) { e.stopPropagation(); onIndex((index - 1 + items.length) % items.length); }
      else if (e.key === 'ArrowRight' && many) { e.stopPropagation(); onIndex((index + 1) % items.length); }
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); if (opener?.isConnected) opener.focus(); };
  }, [index, items.length, many, onClose, onIndex]);
  // Drawn on the page itself, so the dialog it was opened from can't clip or shift it.
  return createPortal(
    <div className="picture-viewer" role="dialog" aria-modal="true" aria-label={s.name} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="picture-viewer-bar">
        <span className="picture-viewer-name">{s.name}{many && <span className="muted"> · {index + 1} of {items.length}</span>}</span>
        <button type="button" className="icon-btn" onClick={() => onDelete(s)} aria-label="Delete this picture" title="Delete"><Icon name="trash" size={18} /></button>
        <button ref={closeRef} type="button" className="icon-btn" onClick={onClose} aria-label="Close" title="Close"><Icon name="x" size={18} /></button>
      </div>
      <img className="picture-viewer-img" src={s.src} alt={s.name} />
      {many && <>
        <button type="button" className="icon-btn picture-prev" onClick={() => onIndex((index - 1 + items.length) % items.length)} aria-label="Previous picture"><Icon name="chevron-left" size={20} /></button>
        <button type="button" className="icon-btn picture-next" onClick={() => onIndex((index + 1) % items.length)} aria-label="Next picture"><Icon name="chevron-right" size={20} /></button>
      </>}
    </div>,
    document.body,
  );
}
