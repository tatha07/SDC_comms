import { useEffect, useState } from 'react';
import Button from './Button';
import Modal from './Modal';

/**
 * Generic confirmation modal used for destructive actions (task/subtask deletion).
 * Busy-guarded: the confirm button disables itself while the action is in flight,
 * so a double click cannot fire two requests.
 */
export default function ConfirmModal({ open, onClose, title, message, confirmLabel, danger, onSubmit }: {
  open: boolean; onClose: () => void; title: string; message: React.ReactNode;
  confirmLabel: string; danger?: boolean; onSubmit: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setBusy(false); }, [open]);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    const ok = await onSubmit();
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal open={open} onClose={busy ? () => undefined : onClose} title={title}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={run}>{confirmLabel}</Button>
        </>
      }>
      <div className="text-2" style={{ fontSize: 13.5 }}>{message}</div>
    </Modal>
  );
}
