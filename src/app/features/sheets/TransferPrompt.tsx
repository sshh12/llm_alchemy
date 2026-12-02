// Opened from a transfer link (`/#transfer=<code>`, the QR code in Settings) once bootstrap is
// done: confirm before this browser switches to the scanned player.
import { useEffect, useState } from "react";
import { showToast } from "../../state/ui.ts";
import type { TransferLink } from "../../lib/transferLink.ts";
import { SwitchConfirm } from "./SwitchConfirm.tsx";
import { INVALID_CODE_TEXT, failureText, isCurrentPlayer, switchToPlayer } from "./transfer.ts";

type Step = "checking" | "confirm" | "switching" | "done";

let started = false; // once per page load (StrictMode runs mount effects twice in dev)

export default function TransferPrompt({ link }: { link: TransferLink }) {
  const [step, setStep] = useState<Step>("checking");

  useEffect(() => {
    if (started) return;
    started = true;
    void (async () => {
      if (!link.valid) {
        showToast({ kind: "error", text: INVALID_CODE_TEXT, duration: 6_000 });
        setStep("done");
      } else if (await isCurrentPlayer(link.code)) {
        showToast({ kind: "info", text: "You're already playing as this player", duration: 5_000 });
        setStep("done");
      } else {
        setStep("confirm");
      }
    })();
  }, [link]);

  const switchNow = async () => {
    setStep("switching");
    try {
      await switchToPlayer(link.code); // reloads
    } catch (e) {
      setStep("done");
      showToast({ kind: "error", text: failureText(e), duration: 6_000 });
    }
  };

  return (
    <SwitchConfirm
      open={step === "confirm" || step === "switching"}
      switching={step === "switching"}
      title="Continue as another player?"
      onSwitch={() => void switchNow()}
      onCancel={() => setStep("done")}
    >
      This browser will switch to the scanned player and their library. The progress on this device stays with its own player: to
      come back to it later, cancel and save its transfer code in Settings first.
    </SwitchConfirm>
  );
}
