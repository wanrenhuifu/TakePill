import { useRef, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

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

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content
          aria-modal="true"
          className={`modal-content ${drawer ? 'modal-content-drawer' : 'modal-content-centered'}${className ? ` ${className}` : ''}`}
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
          onInteractOutside={(event) => event.preventDefault()}
          onFocusOutside={(event) => event.preventDefault()}
        >
          <header className="modal-header">
            <div>
              <Dialog.Title className="modal-title">{title}</Dialog.Title>
              {description && <Dialog.Description className="modal-description">{description}</Dialog.Description>}
            </div>
            <Dialog.Close ref={closeButton} type="button" aria-label="关闭窗口" className="modal-close button button-ghost">
              <X size={18} strokeWidth={1.5} aria-hidden="true" />
            </Dialog.Close>
          </header>
          <div className="modal-body">{children}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
