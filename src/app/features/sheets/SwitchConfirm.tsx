// "Switch this browser to another player?": the confirm step before a transfer link
// (TransferPrompt.tsx) or a typed lab key (LabKey.tsx) is redeemed.
import { AlertDialog } from "radix-ui";
import { useRef, type ReactNode } from "react";

interface SwitchConfirmProps {
  open: boolean;
  /** The redeem request is on its way: both buttons wait. */
  switching: boolean;
  title: string;
  /** The explanation under the title. */
  children: ReactNode;
  onSwitch: () => void;
  onCancel: () => void;
}

export function SwitchConfirm({ open, switching, title, children, onSwitch, onCancel }: SwitchConfirmProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => !o && !switching && onCancel()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay card-overlay" />
        <AlertDialog.Content
          ref={contentRef}
          className="card-dialog p-6 text-left"
          data-testid="transfer-confirm"
          onOpenAutoFocus={(e) => {
            // It opens on its own, not from a tap: focus the card, so no focus ring flashes on Cancel.
            e.preventDefault();
            contentRef.current?.focus({ preventScroll: true });
          }}
        >
          <AlertDialog.Title className="font-display text-[24px] font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-[14.5px] text-ink-muted">{children}</AlertDialog.Description>
          <div className="mt-5 flex flex-col gap-2">
            <button type="button" className="btn btn-primary w-full" data-testid="transfer-switch" disabled={switching} onClick={onSwitch}>
              {switching ? "Switching…" : "Switch"}
            </button>
            <AlertDialog.Cancel asChild>
              <button type="button" className="btn btn-quiet w-full" data-testid="transfer-cancel" disabled={switching}>
                Cancel
              </button>
            </AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
