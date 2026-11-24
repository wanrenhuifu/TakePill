import { useRef, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';

export interface ModalProps {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  drawer?: boolean;
  className?: string;
}

/** Mount to open; unmount from onClose. The opener lives outside this component. */
export function Modal({ title, description, onClose, children, drawer = false, className }: ModalProps) {
  const opener = useRef<HTMLElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const variantClass = drawer
    ? 'modal-content-drawer inset-y-0 right-0 w-full max-w-xl sm:rounded-l-2xl'
    : 'modal-content-centered top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl -translate-x-1/2 -translate-y-1/2 rounded-2xl';

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay fixed inset-0 z-[60] bg-black/45" />
        <Dialog.Content
          aria-modal="true"
          className={`modal-content fixed z-[61] overflow-y-auto overscroll-contain border border-[var(--line)] bg-[var(--surface)] p-4 shadow-xl sm:p-6 ${variantClass}${className ? ` ${className}` : ''}`}
          onOpenAutoFocus={(event) => {
            const active = closeButton.current?.ownerDocument.activeElement;
            if (active instanceof HTMLElement) opener.current = active;
            // Start at the top without opening a mobile keyboard. The close button is tabbable,
            // so either direction of Tab stays in the dialog even on the first keystroke.
            if (closeButton.current) {
              event.preventDefault();
              closeButton.current.focus({ preventScroll: true });
            }
          }}
          onCloseAutoFocus={(event) => {
            // No Radix Trigger is mounted here. Restore the element that opened the dialog.
            const target = opener.current;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus({ preventScroll: true });
            }
          }}
          // Accidental taps outside should not discard an in-progress edit.
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <header className="modal-header mb-4 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <Dialog.Title className="modal-title break-words text-lg font-semibold">
                {title}
              </Dialog.Title>
              {description && <Dialog.Description className="modal-description muted mt-1 break-words">{description}</Dialog.Description>}
            </div>
            <Dialog.Close ref={closeButton} type="button" aria-label="关闭窗口" className="modal-close button button-ghost shrink-0">
              关闭
            </Dialog.Close>
          </header>
          <div className="modal-body min-w-0">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
