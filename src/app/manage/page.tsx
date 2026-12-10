
"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Header from "@/components/Header";
import SkipLink from "@/components/SkipLink";
import {
  closeWall,
  fetchHostWallBricks,
  fetchHostWallComments,
  fetchHostWallOverview,
  fetchWallModerationEvents,
  moderateWallContent,
  regenerateWallInvite,
  recoverWallHostAccess,
  rotateWallHostRecoveryKey,
  type HostWallBrick,
  type HostWallComment,
  type RecoveredWall,
  type WallModerationEvent,
} from "@/lib/wallApi";

type ContentTab = "bricks" | "comments" | "activity";

function formatDate(value: string | null) {
  if (!value) return "Not set";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "Unknown";

  return date.toLocaleString();
}

function getErrorMessage(_error: unknown) {
  return "Something went wrong. Please try again.";
}

function StatusLabel({ status }: { status: string }) {
  const normalized = status.toLowerCase();

  return (
    <span className="inline-flex rounded-full border border-border px-2.5 py-1 text-xs font-medium capitalize text-text-muted">
      {normalized}
    </span>
  );
}

export default function ManageWallPage() {
  const router = useRouter();

  const [wall, setWall] = useState<RecoveredWall | null>(null);
  const [bricks, setBricks] = useState<HostWallBrick[]>([]);
  const [comments, setComments] = useState<HostWallComment[]>([]);
  const [events, setEvents] = useState<WallModerationEvent[]>([]);

  const [activeTab, setActiveTab] = useState<ContentTab>("bricks");
  const [inviteLink, setInviteLink] = useState("");
  const [managementLink, setManagementLink] = useState("");

  const [isRecovering, setIsRecovering] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const wallIsActive = wall?.status === "active";

  const loadDashboard = useCallback(async (wallId: string) => {
    const [overview, wallBricks, wallComments, moderationEvents] =
      await Promise.all([
        fetchHostWallOverview(wallId),
        fetchHostWallBricks(wallId),
        fetchHostWallComments(wallId),
        fetchWallModerationEvents(wallId),
      ]);

    setWall(overview);
    setBricks(wallBricks);
    setComments(wallComments);
    setEvents(moderationEvents);
  }, []);


  useEffect(() => {
    let cancelled = false;

    async function recover() {
      const key = window.location.hash.slice(1).trim();

      if (!key) {
        setError(
          "No management key found. Open the private management link you saved.",
        );
        setIsRecovering(false);
        return;
      }

      let recoveredWall: RecoveredWall;

      // Step 1: Verify the management key and recover host access.
      try {
        recoveredWall = await recoverWallHostAccess(key);
      } catch {
        if (!cancelled) {
          setError(
            "Couldn't verify this management link. It may be invalid, rotated, or outside its retention period.",
          );
        }
        setIsRecovering(false);
        return;
      }

      if (cancelled) return;

      setWall(recoveredWall);

      const normalizedKey = encodeURIComponent(key);
      const privateLink =
        `${window.location.origin}/borrow/manage.html#${normalizedKey}`;

      setManagementLink(privateLink);

      // Keep the verified management link in the address bar.
      window.history.replaceState(
        null,
        "",
        `/borrow/manage.html#${normalizedKey}`,
      );

      // Step 2: Load dashboard data independently.
      try {
        await loadDashboard(recoveredWall.wallId);
      } catch {
        if (!cancelled) {
          setError(
            "Management access was recovered, but dashboard data couldn't be loaded. Use Refresh to try again.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsRecovering(false);
        }
      }
    }

    void recover();

    return () => {
      cancelled = true;
    };
  }, [loadDashboard]);


  async function refreshDashboard() {
    if (!wall) return;

    setIsRefreshing(true);
    setError(null);

    try {
      await loadDashboard(wall.wallId);
      setNotice("Wall data refreshed.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setIsRefreshing(false);
    }
  }

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label} copied.`);
    } catch {
      setError("Couldn't copy automatically. Please select and copy the link.");
    }
  }

  async function handleModeration(
    targetType: "brick" | "comment",
    targetId: string,
    action: "hide" | "restore",
  ) {
    if (!wall) return;

    const label = targetType === "brick" ? "Brick" : "Comment";

    setBusyAction(`${targetType}-${targetId}`);
    setError(null);
    setNotice(null);

    try {
      await moderateWallContent(wall.wallId, targetType, targetId, action);
      await loadDashboard(wall.wallId);
      setNotice(`${label} ${action === "hide" ? "hidden" : "restored"}.`);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRegenerateInvite() {
    if (!wall) return;

    const confirmed = window.confirm(
      "Regenerate the participant invite? The existing participant link will stop working.",
    );

    if (!confirmed) return;

    setBusyAction("invite");
    setError(null);
    setNotice(null);

    try {
      const result = await regenerateWallInvite(wall.wallId);

      const newLink =
        `${window.location.origin}/borrow/${result.inviteToken}`;

      setInviteLink(newLink);
      setNotice(
        "New participant invite created. The previous invite is no longer valid.",
      );
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotateManagementKey() {
    if (!wall) return;

    const confirmed = window.confirm(
      "Rotate the private management link? Your current management link will immediately stop working. Save the new link.",
    );

    if (!confirmed) return;

    setBusyAction("recovery");
    setError(null);
    setNotice(null);

    try {
      const newKey = await rotateWallHostRecoveryKey(wall.wallId);
      const newLink =
        `${window.location.origin}/borrow/manage.html#${encodeURIComponent(newKey)}`;

      setManagementLink(newLink);

      window.history.replaceState(
        null,
        "",
        `/borrow/manage.html#${encodeURIComponent(newKey)}`,
      );

      setNotice(
        "Management link rotated. Save the new private link; the previous one is invalid.",
      );
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCloseWall() {
    if (!wall) return;

    const confirmed = window.confirm(
      "Close this Wall? Participants will no longer be able to use it. This action cannot be undone here.",
    );

    if (!confirmed) return;

    setBusyAction("close");
    setError(null);
    setNotice(null);

    try {
      const result = await closeWall(wall.wallId);

      if (!result) {
        throw new Error("Wall closure was not confirmed.");
      }

      await loadDashboard(wall.wallId);
      setNotice("Wall closed.");
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }


  if (isRecovering) {
    return (
      <>
        <SkipLink />
        <Header homeHref="/" />
        <main
          id="top"
          className="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-3xl items-center justify-center px-4"
        >
          <p className="text-sm text-text-muted">
            Recovering Wall management access…
          </p>
        </main>
      </>
    );
  }

  if (!wall) {
    return (
      <>
        <SkipLink />
        <Header homeHref="/" />
        <main
          id="top"
          className="mx-auto max-w-2xl px-4 py-16"
        >
          <section className="rounded-2xl border border-border bg-surface p-6">
            <p className="font-stamp text-xs tracking-wider text-text-muted">
              BORROW A WALL
            </p>

            <h1 className="mt-3 font-display text-2xl font-bold text-text">
              Management unavailable
            </h1>

            <p className="mt-3 text-sm leading-6 text-text-muted">
              {error ?? "This management link could not be verified."}
            </p>

            <button
              type="button"
              onClick={() => router.push("/borrow")}
              className="mt-6 rounded-full bg-text px-5 py-2.5 text-sm font-medium text-bg"
            >
              Back to Borrow a Wall
            </button>
          </section>
        </main>
      </>
    );
  }

  return (
    <>
      <SkipLink />
      <Header homeHref="/" />

      <main
        id="top"
        className="mx-auto max-w-3xl px-4 pb-20 pt-10 outline-none"
      >
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-stamp text-xs tracking-wider text-text-muted">
              BORROW A WALL / HOST
            </p>

            <h1 className="mt-2 font-display text-3xl font-bold text-text">
              Wall management
            </h1>

            <p className="mt-2 text-sm text-text-muted">
              Manage access, review contributions and moderate content.
            </p>
          </div>

          <button
            type="button"
            onClick={refreshDashboard}
            disabled={isRefreshing}
            className="rounded-full border border-border px-4 py-2 text-sm font-medium text-text transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            {isRefreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-border bg-surface p-4 text-sm text-text"
          >
            {error}
            <button
              type="button"
              onClick={() => setError(null)}
              className="ml-3 underline"
            >
              Dismiss
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="mb-5 rounded-xl border border-border bg-surface p-4 text-sm text-text"
          >
            {notice}
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="ml-3 underline"
            >
              Dismiss
            </button>
          </div>
        )}

        <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-stamp text-xs tracking-wider text-text-muted">
                YOUR WALL
              </p>
              <h2 className="mt-2 font-display text-2xl font-bold text-text">
                {wall.name}
              </h2>
            </div>
            <StatusLabel status={wall.status} />
          </div>

          {wall.description && (
            <p className="mt-3 text-sm leading-6 text-text-muted">
              {wall.description}
            </p>
          )}

          <div className="mt-5 grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
            <div>
              <p className="text-xs text-text-faint">Created</p>
              <p className="mt-1 text-sm text-text">
                {formatDate(wall.createdAt)}
              </p>
            </div>

            <div>
              <p className="text-xs text-text-faint">Expires</p>
              <p className="mt-1 text-sm text-text">
                {formatDate(wall.expiresAt)}
              </p>
            </div>

            {wall.closedAt && (
              <div>
                <p className="text-xs text-text-faint">Closed</p>
                <p className="mt-1 text-sm text-text">
                  {formatDate(wall.closedAt)}
                </p>
              </div>
            )}

            {wall.retentionDeadline && (
              <div>
                <p className="text-xs text-text-faint">Data retention deadline</p>
                <p className="mt-1 text-sm text-text">
                  {formatDate(wall.retentionDeadline)}
                </p>
              </div>
            )}
          </div>
        </section>

        <section className="mt-6 rounded-2xl border border-border bg-surface p-5 sm:p-6">
          <p className="font-stamp text-xs tracking-wider text-text-muted">
            ACCESS MANAGEMENT
          </p>

          <div className="mt-5 space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-text">
                Participant invite
              </h3>
              <p className="mt-1 text-sm leading-6 text-text-muted">
                Share this link with participants. Regenerating it invalidates
                the previous invite.
              </p>

              {inviteLink && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    aria-label="New participant invite link"
                    readOnly
                    value={inviteLink}
                    className="min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 py-2.5 text-xs text-text"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void copyValue(inviteLink, "Participant invite")
                    }
                    className="rounded-xl border border-border px-4 py-2 text-sm text-text hover:bg-surface-hover"
                  >
                    Copy
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleRegenerateInvite()}
                disabled={!wallIsActive || busyAction !== null}
                className="mt-3 rounded-full border border-border px-4 py-2 text-sm font-medium text-text hover:bg-surface-hover disabled:opacity-40"
              >
                {busyAction === "invite"
                  ? "Regenerating…"
                  : "Regenerate participant invite"}
              </button>
            </div>

            <div className="border-t border-border pt-5">
              <h3 className="text-sm font-semibold text-text">
                Private management link
              </h3>
              <p className="mt-1 text-sm leading-6 text-text-muted">
                This link gives its holder control over this Wall. Never share
                it with participants.
              </p>

              {managementLink && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    aria-label="Private management link"
                    readOnly
                    value={managementLink}
                    className="min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 py-2.5 text-xs text-text"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void copyValue(managementLink, "Management link")
                    }
                    className="rounded-xl border border-border px-4 py-2 text-sm text-text hover:bg-surface-hover"
                  >
                    Copy
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleRotateManagementKey()}
                disabled={busyAction !== null}
                className="mt-3 rounded-full border border-border px-4 py-2 text-sm font-medium text-text hover:bg-surface-hover disabled:opacity-40"
              >
                {busyAction === "recovery"
                  ? "Rotating…"
                  : "Rotate management link"}
              </button>
            </div>
          </div>
        </section>

        <section className="mt-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-stamp text-xs tracking-wider text-text-muted">
                WALL CONTENT
              </p>
              <h2 className="mt-2 font-display text-xl font-bold text-text">
                Contributions and activity
              </h2>
            </div>

            <div className="flex gap-1 rounded-full border border-border p-1">
              {(["bricks", "comments", "activity"] as ContentTab[]).map(
                (tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setActiveTab(tab)}
                    aria-pressed={activeTab === tab}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                      activeTab === tab
                        ? "bg-text text-bg"
                        : "text-text-muted hover:bg-surface-hover"
                    }`}
                  >
                    {tab}
                  </button>
                ),
              )}
            </div>
          </div>

          {activeTab === "bricks" && (
            <div className="mt-4 space-y-3">
              {bricks.length === 0 ? (
                <p className="rounded-xl border border-border bg-surface p-5 text-sm text-text-muted">
                  No contributions yet.
                </p>
              ) : (
                bricks.map((brick) => (
                  <article
                    key={brick.id}
                    className="rounded-xl border border-border bg-surface p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-text-muted">
                        {brick.wallDisplayMarker} · {brick.category} ·{" "}
                        {formatDate(brick.createdAt)}
                      </p>
                      <StatusLabel status={brick.status} />
                    </div>

                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-text">
                      {brick.content}
                    </p>

                    <div className="mt-3 flex items-center justify-between gap-3">
                      <span className="text-xs text-text-faint">
                        {brick.commentCount} comments
                      </span>

                      {wallIsActive && (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void handleModeration(
                              "brick",
                              brick.id,
                              brick.status === "hidden" ? "restore" : "hide",
                            )
                          }
                          className="rounded-full border border-border px-3 py-1.5 text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-40"
                        >
                          {busyAction === `brick-${brick.id}`
                            ? "Updating…"
                            : brick.status === "hidden"
                              ? "Restore"
                              : "Hide"}
                        </button>
                      )}
                    </div>
                  </article>
                ))
              )}
            </div>
          )}

          {activeTab === "comments" && (
            <div className="mt-4 space-y-3">
              {comments.length === 0 ? (
                <p className="rounded-xl border border-border bg-surface p-5 text-sm text-text-muted">
                  No comments yet.
                </p>
              ) : (
                comments.map((comment) => (
                  <article
                    key={comment.id}
                    className="rounded-xl border border-border bg-surface p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-text-muted">
                        {comment.wallDisplayMarker} ·{" "}
                        {formatDate(comment.createdAt)}
                      </p>
                      <StatusLabel status={comment.status} />
                    </div>

                    <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6 text-text">
                      {comment.content}
                    </p>

                    {wallIsActive && (
                      <div className="mt-3 flex justify-end">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() =>
                            void handleModeration(
                              "comment",
                              comment.id,
                              comment.status === "hidden" ? "restore" : "hide",
                            )
                          }
                          className="rounded-full border border-border px-3 py-1.5 text-xs font-medium text-text hover:bg-surface-hover disabled:opacity-40"
                        >
                          {busyAction === `comment-${comment.id}`
                            ? "Updating…"
                            : comment.status === "hidden"
                              ? "Restore"
                              : "Hide"}
                        </button>
                      </div>
                    )}
                  </article>
                ))
              )}
            </div>
          )}

          {activeTab === "activity" && (
            <div className="mt-4 space-y-2">
              {events.length === 0 ? (
                <p className="rounded-xl border border-border bg-surface p-5 text-sm text-text-muted">
                  No moderation activity recorded.
                </p>
              ) : (
                events.map((event) => (
                  <article
                    key={event.id}
                    className="rounded-xl border border-border bg-surface p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-medium capitalize text-text">
                        {event.action} {event.targetType}
                      </p>
                      <p className="text-xs text-text-muted">
                        {formatDate(event.createdAt)}
                      </p>
                    </div>
                  </article>
                ))
              )}
            </div>
          )}
        </section>

        <section className="mt-8 rounded-2xl border border-border bg-surface p-5 sm:p-6">
          <p className="font-stamp text-xs tracking-wider text-text-muted">
            WALL CONTROLS
          </p>

          <h2 className="mt-2 text-lg font-semibold text-text">
            Close this Wall
          </h2>

          <p className="mt-2 text-sm leading-6 text-text-muted">
            Closing prevents further participation. The Wall remains subject
            to its configured retention period.
          </p>

          {wallIsActive ? (
            <button
              type="button"
              onClick={() => void handleCloseWall()}
              disabled={busyAction !== null}
              className="mt-4 rounded-full border border-border px-4 py-2 text-sm font-medium text-text hover:bg-surface-hover disabled:opacity-40"
            >
              {busyAction === "close" ? "Closing…" : "Close Wall"}
            </button>
          ) : (
            <p className="mt-4 text-sm text-text-muted">
              This Wall is no longer active.
            </p>
          )}
        </section>

        <p className="mt-8 text-center text-xs text-text-faint">
          Keep your management link private. Anyone with the link can manage
          this Wall.
        </p>
      </main>
    </>
  );
}
