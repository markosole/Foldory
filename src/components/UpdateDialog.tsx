import { useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import { api } from "../api";
import { beforeNavigate } from "../navigation";
import { messageOf } from "../utils";
import Modal from "./Modal";
import { fileWindows, sharedFileDocuments } from "../fileWindows";

export default function UpdateDialog({
  version,
  onClose,
}: {
  version: string;
  onClose: () => void;
}) {
  const [installerPath, setInstallerPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      setInstallerPath(await api.downloadUpdate());
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  async function install() {
    setBusy(true);
    setError("");
    try {
      await beforeNavigate();
      if (sharedFileDocuments) await fileWindows.flush();
      await api.runUpdateInstaller().catch((error) => {
        setInstallerPath("");
        throw error;
      });
      onClose();
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Foldory update available"
      onClose={() => {
        if (!busy) onClose();
      }}
      hideCloseButton={busy}
    >
      <p>Foldory {version} is available.</p>
      {installerPath ? (
        <p style={{ overflowWrap: "anywhere" }}>
          Installer saved to <strong>{installerPath}</strong>. You can run it
          now or open it later. The installer will prompt you to close Foldory
          if needed.
        </p>
      ) : (
        <p>Download the Windows installer and run it when you’re ready.</p>
      )}
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button className="button" disabled={busy} onClick={onClose}>
          {installerPath ? "Close" : "Later"}
        </button>
        {installerPath ? (
          <button
            className="button primary"
            disabled={busy}
            onClick={() => void install()}
          >
            {busy ? "Opening installer…" : "Run installer"}
          </button>
        ) : (
          <button
            className="button primary"
            disabled={busy}
            onClick={() => void download()}
          >
            {busy ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Download size={16} />
            )}
            {busy ? "Downloading…" : "Download update"}
          </button>
        )}
      </div>
    </Modal>
  );
}
