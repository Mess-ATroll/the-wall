
"use client";

import { FormEvent, useState } from "react";
import type { CreatedWall } from "@/lib/wallApi";

interface CreateWallModalProps {
  onClose: () => void;
  onSubmit: (
    name: string,
    description: string,
    accessMode: "link" | "code",
    expiresAt: string | null,
  ) => Promise<CreatedWall>;
  onRetryRecoveryKey: () => Promise<void>;
  createdWall: CreatedWall | null;
  isCreating: boolean;
}

export default function CreateWallModal({
  onClose,
  onSubmit,
  onRetryRecoveryKey,
  createdWall,
  isCreating,
}: CreateWallModalProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [accessMode, setAccessMode] = useState<"link" | "code">("link");
  const [expiresAt, setExpiresAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isRetryingKey, setIsRetryingKey] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const trimmedDescription = description.trim();

    if (!trimmedName) {
      setError("Give your Wall a name.");
      return;
    }

    if (trimmedName.length > 80) {
      setError("Wall name must be 80 characters or fewer.");
      return;
    }

    if (trimmedDescription.length > 280) {
      setError("Description must be 280 characters or fewer.");
      return;
    }

    try {
      await onSubmit(
        trimmedName,
        trimmedDescription,
        accessMode,
        expiresAt ? new Date(expiresAt).toISOString() : null,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't create the Wall.");
    }
  }

  async function handleRetryRecoveryKey() {
    setIsRetryingKey(true);
    setRecoveryError(null);

    try {
      await onRetryRecoveryKey();
    } catch (err) {
      setRecoveryError(
        err instanceof Error
          ? err.message
          : "Couldn't generate a management link. Try again.",
      );
    } finally {
      setIsRetryingKey(false);
    }
  }

  const inviteLink = createdWall
    ? `${window.location.origin}/borrow/${createdWall.inviteToken}`
    : "";

  async function copyText(value: string) {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setError("Couldn't copy. Please copy it manually.");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
      <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-xl">
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 className="font-stamp text-lg uppercase tracking-wide text-text">
              Borrow a Wall
            </h2>
            <p className="mt-1 text-sm text-text-muted">
              A private Wall for your group&rsquo;s anonymous thoughts.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isCreating || isRetryingKey}
            className="text-xl leading-none text-text-muted hover:text-text"
            aria-label="Close"
          >
            ×
          </button>
        </div>

        {createdWall ? (
          <div className="space-y-5">
            <div className="rounded-xl border border-border bg-bg p-4">
              <p className="font-stamp text-xs tracking-wider text-text-muted">
                WALL BORROWED
              </p>
              <p className="mt-2 text-sm text-text">
                Your Wall is ready. Keep your management link private and share only
                the participant invite.
              </p>
            </div>

            <div>
              <label
                htmlFor="wall-invite-link"
                className="mb-1.5 block text-sm font-medium text-text"
              >
                Participant invite link
              </label>
              <div className="flex gap-2">
                <input
                  id="wall-invite-link"
                  type="text"
                  value={inviteLink}
                  readOnly
                  className="min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 py-2.5 text-base text-text outline-none"
                />
                <button
                  type="button"
                  onClick={() => copyText(inviteLink)}
                  className="rounded-xl border border-border px-3 py-2.5 text-sm font-medium text-text transition-colors hover:bg-surface-hover"
                >
                  Copy
                </button>
              </div>
            </div>

            {createdWall.accessCode && (
              <div>
                <label
                  htmlFor="wall-access-code"
                  className="mb-1.5 block text-sm font-medium text-text"
                >
                  Access code
                </label>
                <div className="flex gap-2">
                  <input
                    id="wall-access-code"
                    type="text"
                    value={createdWall.accessCode}
                    readOnly
                    className="min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 py-2.5 text-base font-mono tracking-wider text-text outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => copyText(createdWall.accessCode!)}
                    className="rounded-xl border border-border px-3 py-2.5 text-sm font-medium text-text transition-colors hover:bg-surface-hover"
                  >
                    Copy
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-border p-4">
              <p className="font-stamp text-xs tracking-wider text-text-muted">
                HOST MANAGEMENT
              </p>

              {createdWall.recoveryKey ? (
                <>
                  <p className="mt-2 text-sm text-text">
                    This private link gives you access to manage your Wall and
                    moderate its content. Do not share it with participants.
                  </p>

                  <div className="mt-3 flex gap-2">
                    <input
                      id="wall-management-link"
                      type="text"
                      value={`${window.location.origin}/borrow/manage.html#${createdWall.recoveryKey}`}
                      readOnly
                      className="min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 py-2.5 text-xs text-text outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        copyText(
                          `${window.location.origin}/borrow/manage.html#${createdWall.recoveryKey}`,
                        )
                      }
                      className="rounded-xl border border-border px-3 py-2.5 text-sm font-medium text-text transition-colors hover:bg-surface-hover"
                    >
                      Copy
                    </button>
                  </div>

                  <p className="mt-2 text-xs text-text-faint">
                    Save this link somewhere safe. You will need it to recover
                    management access.
                  </p>
                </>
              ) : (
                <div className="mt-2 space-y-3">
                  <p className="text-sm text-text-muted">
                    Your Wall was created, but its private management link
                    could not be generated. Generate one before closing this window.
                  </p>

                  {recoveryError && (
                    <p role="alert" className="text-sm text-text">
                      {recoveryError}
                    </p>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleRetryRecoveryKey()}
                    disabled={isRetryingKey}
                    className="rounded-full border border-border px-4 py-2 text-sm font-medium text-text hover:bg-surface-hover disabled:opacity-40"
                  >
                    {isRetryingKey ? "Generating…" : "Generate management link"}
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              disabled={isRetryingKey}
              className="w-full rounded-full bg-text px-5 py-3 text-sm font-medium text-bg transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="wall-name"
                className="mb-1.5 block text-sm font-medium text-text"
              >
                Wall name
              </label>
              <input
                id="wall-name"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                placeholder="e.g. Class of 2026"
                disabled={isCreating}
                className="w-full rounded-xl border border-border bg-bg px-3 py-2.5 text-base text-text outline-none focus:border-text-muted"
                autoFocus
              />
            </div>

            <div>
              <label
                htmlFor="wall-description"
                className="mb-1.5 block text-sm font-medium text-text"
              >
                Description
              </label>
              <textarea
                id="wall-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={280}
                rows={3}
                placeholder="What is this Wall for?"
                disabled={isCreating}
                className="w-full resize-none rounded-xl border border-border bg-bg px-3 py-2.5 text-base text-text outline-none focus:border-text-muted"
              />
            </div>

            <fieldset>
              <legend className="mb-2 text-sm font-medium text-text">
                Access
              </legend>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAccessMode("link")}
                  disabled={isCreating}
                  className={`rounded-xl border px-3 py-2.5 text-sm transition-colors ${
                    accessMode === "link"
                      ? "border-text bg-text text-bg"
                      : "border-border text-text hover:bg-surface-hover"
                  }`}
                >
                  Invite link
                </button>

                <button
                  type="button"
                  onClick={() => setAccessMode("code")}
                  disabled={isCreating}
                  className={`rounded-xl border px-3 py-2.5 text-sm transition-colors ${
                    accessMode === "code"
                      ? "border-text bg-text text-bg"
                      : "border-border text-text hover:bg-surface-hover"
                  }`}
                >
                  Link + code
                </button>
              </div>

              <p className="mt-2 text-xs text-text-faint">
                {accessMode === "link"
                  ? "Anyone with the private invite link can join."
                  : "Participants need the invite link and access code."}
              </p>
            </fieldset>

            <div>
              <label
                htmlFor="wall-expires"
                className="mb-1.5 block text-sm font-medium text-text"
              >
                Expiry <span className="font-normal text-text-faint">(optional)</span>
              </label>
              <input
                id="wall-expires"
                type="datetime-local"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
                disabled={isCreating}
                className="w-full rounded-xl border border-border bg-bg px-3 py-2.5 text-base text-text outline-none focus:border-text-muted"
              />
            </div>

            {error && (
              <p className="rounded-xl border border-border px-3 py-2.5 text-sm text-text">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={isCreating}
              className="w-full rounded-full bg-text px-5 py-3 text-sm font-medium text-bg transition-opacity disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isCreating ? "Borrowing…" : "Borrow the Wall"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
