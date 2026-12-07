"use client";

// Settings → Connected calendars → Connect iCloud Calendar.
// iCloud has no OAuth: the member types their Apple ID and an app-specific
// password. The server checks them with iCloud before storing anything; the
// password never comes back to the browser.

import { useId, useState, type FormEvent } from "react";
import { ExternalLink } from "lucide-react";
import { useSettingsCopy } from "./settings-copy";
import type { SettingsMessage } from "@/i18n/settings";

const ERROR_KEYS: Record<string, SettingsMessage> = {
  invalid_apple_id: "icloudInvalidAppleId",
  invalid_app_password: "icloudInvalidPassword",
  icloud_rejected: "icloudRejected",
  icloud_unreachable: "icloudUnreachable",
  rate_limited: "icloudTooMany",
  limit: "connectionLimit",
  forbidden: "connectionForbidden",
};

export interface ICloudConnected {
  id: string;
}

export default function ICloudConnectForm({
  onConnected,
  onCancel,
}: {
  onConnected: (connection: ICloudConnected) => void;
  onCancel: () => void;
}) {
  const copy = useSettingsCopy();
  const ids = useId();
  const [appleId, setAppleId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SettingsMessage | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/calendar/connections/icloud/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apple_id: appleId, app_password: password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.connection || typeof data.connection.id !== "string") {
        const code = typeof data?.code === "string" ? data.code : "";
        setError(
          Object.prototype.hasOwnProperty.call(ERROR_KEYS, code)
            ? ERROR_KEYS[code]
            : "connectionError",
        );
        return;
      }
      // Drop the password from memory as soon as it has been used.
      setPassword("");
      onConnected({ id: data.connection.id });
    } catch {
      setError("connectionError");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="rounded-lg border border-border p-3 mb-4 space-y-3"
      aria-labelledby={`${ids}-title`}
      data-testid="icloud-connect-form"
    >
      <h3 id={`${ids}-title`} className="font-medium text-foreground">
        {copy("connectICloud")}
      </h3>
      <p className="text-sm text-muted-foreground">{copy("icloudHowTo")}</p>
      <ol className="list-decimal pl-5 text-sm text-muted-foreground space-y-1">
        <li>{copy("icloudStep1")}</li>
        <li>{copy("icloudStep2")}</li>
        <li>{copy("icloudStep3")}</li>
      </ol>
      <a
        href="https://appleid.apple.com/account/manage"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center min-h-[44px] text-sm text-primary underline"
      >
        {copy("icloudLink")}
        <ExternalLink className="w-4 h-4 ml-1" aria-hidden="true" />
      </a>
      <div>
        <label htmlFor={`${ids}-apple-id`} className="block text-sm font-medium text-foreground mb-1">
          {copy("icloudAppleId")}
        </label>
        <input
          id={`${ids}-apple-id`}
          type="email"
          autoComplete="username"
          inputMode="email"
          required
          maxLength={254}
          className="input-field w-full min-h-[44px]"
          value={appleId}
          onChange={(e) => setAppleId(e.target.value)}
        />
      </div>
      <div>
        <label htmlFor={`${ids}-password`} className="block text-sm font-medium text-foreground mb-1">
          {copy("icloudAppPassword")}
        </label>
        <input
          id={`${ids}-password`}
          type="password"
          autoComplete="off"
          required
          maxLength={40}
          spellCheck={false}
          aria-describedby={`${ids}-hint`}
          className="input-field w-full min-h-[44px]"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p id={`${ids}-hint`} className="text-xs text-muted-foreground mt-1">
          {copy("icloudPasswordHint")}
        </p>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger-text">
          {copy(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-primary inline-flex items-center min-h-[44px]" disabled={busy}>
          {busy ? copy("icloudChecking") : copy("icloudSubmit")}
        </button>
        <button
          type="button"
          className="inline-flex items-center min-h-[44px] px-3 rounded-lg border border-input text-foreground hover:bg-muted disabled:opacity-60"
          onClick={onCancel}
          disabled={busy}
        >
          {copy("cancel")}
        </button>
      </div>
    </form>
  );
}
