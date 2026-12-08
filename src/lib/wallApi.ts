import { getSupabase, ensureAnonymousSession } from "./supabase";
import { getStoredReaction, getStoredReactionsFor, setStoredReaction } from "./reactionStorage";
import type { Brick, PublicCommentPreview, Category, CategoryFilter, ReactionKey, SortMode } from "./types";

export interface Wall {
  id: string;
  name: string;
  description: string | null;
  accessMode: "link" | "code";
  status: "active" | "closed" | "expired";
  expiresAt: string | null;
  participantCount: number;
  myDisplayMarker: string;
}

export interface CreatedWall {
  wallId: string;
  inviteToken: string;
  accessCode: string | null;
  expiresAt: string | null;
  displayMarker: string;
  recoveryKey: string | null;
}

export interface JoinedWall {
  wallId: string;
  name: string;
  description: string | null;
  displayMarker: string;
  participantCount: number;
}

export interface PrivateBrick {
  id: string;
  content: string;
  category: Category;
  createdAt: string;
  wallDisplayMarker: string;
}

export interface PrivateComment {
  id: string;
  brickId: string;
  content: string;
  createdAt: string;
  wallDisplayMarker: string;
}

interface PrivateCommentRow {
  id: string;
  brick_id: string;
  content: string;
  created_at: string;
  wall_display_marker: string;
}

interface PrivateBrickRow {
  id: string;
  content: string;
  category: Category;
  created_at: string;
  wall_display_marker: string;
}

export interface RegenerateWallInviteResult {
  inviteToken: string;
  expiresAt: string | null;
}

const PAGE_SIZE = 30;

interface FeedRow {
  id: string;
  content: string;
  category: Category;
  created_at: string;
  felt_count: number;
  funny_count: number;
  same_count: number;
  interesting_count: number;
  comment_count: number;
  comment_preview: Array<{ id: string; content: string; created_at: string }>;
}

function rowToBrick(row: FeedRow): Brick {
  return {
    id: row.id,
    category: row.category,
    text: row.content,
    createdAt: row.created_at,
    reactions: {
      felt: row.felt_count,
      funny: row.funny_count,
      same: row.same_count,
      interesting: row.interesting_count,
    },
    userReaction: getStoredReaction(row.id),
    commentCount: row.comment_count,
    commentPreview: row.comment_preview.map((comment) => ({ id: comment.id, content: comment.content, createdAt: comment.created_at })),
  };
}

export interface FetchFeedParams {
  category: CategoryFilter;
  sort: SortMode;
  offset?: number;
}

export async function fetchBrickFeed({
  category,
  sort,
  offset = 0,
}: FetchFeedParams): Promise<Brick[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase.rpc("get_brick_feed", {
    p_category: category === "All" ? null : category,
    p_sort: sort,
    p_limit: PAGE_SIZE,
    p_offset: offset,
  });

  if (error) throw error;

  const rows = (data ?? []) as FeedRow[];
  // Backfill this browser's own reaction state for the whole page in one
  // localStorage read rather than one lookup per row.
  const stored = getStoredReactionsFor(rows.map((r) => r.id));
  return rows.map((row) => ({ ...rowToBrick(row), userReaction: stored[row.id] ?? null }));
}

/**
 * Fetches a single active brick by id, for deep-link support
 * (/brick/:id). Deliberately a direct table SELECT rather than the
 * feed RPC: get_brick_feed caps at 50 rows and only looks at recent
 * activity, so it can't find an older shared brick. A direct SELECT
 * against `bricks` is allowed by the existing bricks_select_active
 * RLS policy (no schema/RLS change needed) and works for any brick
 * regardless of age.
 *
 * Trade-off worth knowing: this can't include reaction counts, since
 * those only exist via the aggregate RPC (raw reaction rows have no
 * public SELECT policy, by design). A deep-linked brick's reaction
 * bar starts at 0 rather than its true count until the same brick is
 * also seen via the normal feed. The underlying DB counts themselves
 * are unaffected — this is a display-only gap in the newly-added
 * deep-link view specifically.
 */
export async function getBrickById(brickId: string): Promise<Brick | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("bricks")
    .select("id, content, category, created_at")
    .eq("id", brickId)
    .eq("status", "active")
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  const { data: comments, count: commentCount, error: commentsError } = await supabase
    .from("comments")
    .select("id, content, created_at", { count: "exact" })
    .eq("brick_id", brickId)
    .is("wall_display_marker", null)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(3);

  if (commentsError) throw commentsError;

  return {
    id: data.id,
    category: data.category,
    text: data.content,
    createdAt: data.created_at,
    reactions: { felt: 0, funny: 0, same: 0, interesting: 0 },
    userReaction: null,
    commentCount: commentCount ?? 0,
    commentPreview: (comments ?? []).map((comment) => ({
      id: comment.id,
      content: comment.content,
      createdAt: comment.created_at,
    })),
  };
}

export async function createBrick(
  content: string,
  category: Category,
  turnstileToken: string,
): Promise<Brick> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const { data: sessionData } = await getSupabase().auth.getSession();
const accessToken = sessionData.session?.access_token;

if (!accessToken) {
  throw new Error("No active session");
}

const response = await fetch("/api/create-brick", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${accessToken}`,
  },
  body: JSON.stringify({
    content,
    category,
    turnstileToken,
  }),
});

if (!response.ok) {
  const result = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;

  throw new Error(result?.error ?? "Couldn't create brick");
}

const data = (await response.json()) as {
  id: string;
  content: string;
  category: Category;
  created_at: string;
};

  return {
    id: data.id,
    category: data.category,
    text: data.content,
    createdAt: data.created_at,
    reactions: { felt: 0, funny: 0, same: 0, interesting: 0 },
    userReaction: null,
    commentCount: 0,
    commentPreview: [],
  };
}

/**
 * Sets/switches/clears this browser's reaction on a brick.
 *
 * Deliberately never chains .select() after these writes: `reactions`
 * has no public SELECT policy at all (by design — raw reaction rows
 * are never publicly readable), and on Postgres/Supabase, RETURNING on
 * a row the caller can't SELECT back fails the whole write, not just
 * the returned data. Success is judged purely by the absence of an
 * error.
 *
 * The caller is expected to already know the current reaction (it has
 * the Brick in hand) and apply the visual change optimistically before
 * calling this — this function just persists it and updates local
 * storage to match. Throws on failure so the caller can roll back.
 */
export async function setReaction(brickId: string, nextReaction: ReactionKey): Promise<void> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();
  const current = getStoredReaction(brickId);

  if (current === nextReaction) {
    const { error } = await supabase
      .from("reactions")
      .delete()
      .eq("brick_id", brickId)
      .eq("reaction_type", nextReaction);
    if (error) throw error;
    setStoredReaction(brickId, null);
    return;
  }

  if (current) {
    const { error } = await supabase
      .from("reactions")
      .update({ reaction_type: nextReaction })
      .eq("brick_id", brickId);
    if (error) throw error;
  } else {
    const { error } = await supabase
      .from("reactions")
      .insert({ brick_id: brickId, reaction_type: nextReaction });
    if (error) throw error;
  }

  setStoredReaction(brickId, nextReaction);
}

export async function createReport(
  targetId: string,
  reasonDbValue: string,
  targetType: "brick" | "comment" = "brick",
): Promise<void> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { error } = await supabase.rpc("create_report", {
    p_target_id: targetId,
    p_target_type: targetType,
    p_reason: reasonDbValue,
  });

  if (error) {
    if (error.code === "WR429") {
      throw new Error("You've reached the report limit. Try again in a few minutes.");
    }

    if (error.code === "WR409") {
      throw new Error("You've already reported this.");
    }

    throw error;
  }
}


export async function createWall(
  name: string,
  description: string | null,
  accessMode: "link" | "code",
  expiresAt: string | null,
): Promise<CreatedWall> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("create_wall", {
    p_name: name,
    p_description: description,
    p_access_mode: accessMode,
    p_expires_at: expiresAt,
  });

  if (error) throw error;

  const row = data?.[0];

  if (!row) {
    throw new Error("Wall creation returned no data");
  }

  let recoveryKey: string | null = null;

  try {
    const { data: keyData, error: keyError } = await supabase.rpc(
      "issue_wall_host_recovery_key",
      { p_wall_id: row.wall_id },
    );

    if (keyError) throw keyError;

    if (typeof keyData === "string" && keyData.length > 0) {
      recoveryKey = keyData;
    }
  } catch {
    // Wall creation succeeded. Recovery key can be issued later.
  }

  return {
    wallId: row.wall_id,
    inviteToken: row.invite_token,
    accessCode: row.access_code,
    expiresAt: row.expires_at,
    displayMarker: row.display_marker,
    recoveryKey,
  };
}


export async function rotateWallHostRecoveryKey(
  wallId: string,
): Promise<string> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc(
    "rotate_wall_host_recovery_key",
    { p_wall_id: wallId },
  );

  if (error) throw error;

  if (typeof data !== "string" || data.length === 0) {
    throw new Error("Recovery link generation returned no key");
  }

  return data;
}


export interface RecoveredWall {
  wallId: string;
  name: string;
  description: string | null;
  status: "active" | "closed" | "expired";
  createdAt: string | null;
  expiresAt: string | null;
  closedAt: string | null;
  retentionDeadline: string | null;
}


export interface HostWallBrick {
  id: string;
  content: string;
  category: string;
  createdAt: string;
  status: string;
  wallDisplayMarker: string;
  commentCount: number;
}

export interface HostWallComment {
  id: string;
  brickId: string;
  content: string;
  createdAt: string;
  status: string;
  wallDisplayMarker: string;
}

export interface WallModerationEvent {
  id: string;
  targetType: string;
  targetId: string;
  action: string;
  createdAt: string;
}


export async function recoverWallHostAccess(
  recoveryKey: string,
): Promise<RecoveredWall> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc(
    "recover_wall_host_access",
    { p_recovery_key: recoveryKey },
  );

  if (error) throw error;

  const row = data?.[0];

  if (!row) {
    throw new Error("Wall recovery returned no data");
  }

    return {
    wallId: row.wall_id,
    name: row.name,
    description: row.description,
    status: row.status,
    createdAt: null,
    expiresAt: row.expires_at,
    closedAt: row.closed_at,
    retentionDeadline: row.retention_deadline,
  };
}

export async function fetchHostWallOverview(
  wallId: string,
): Promise<RecoveredWall> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const { data, error } = await getSupabase().rpc(
    "get_wall_host_overview",
    { p_wall_id: wallId },
  );

  if (error) throw error;

  const row = data?.[0];
  if (!row) throw new Error("Wall overview returned no data");

  return {
    wallId: row.wall_id,
    name: row.name,
    description: row.description,
    status: row.status,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    closedAt: row.closed_at,
    retentionDeadline: row.retention_deadline,
  };
}
interface HostWallBrickRow {
  id: string;
  content: string;
  category: string;
  created_at: string;
  status: string;
  wall_display_marker: string;
  comment_count: number | string;
}
export async function fetchHostWallBricks(
  wallId: string,
): Promise<HostWallBrick[]> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const { data, error } = await getSupabase().rpc(
    "get_wall_host_bricks",
    { p_wall_id: wallId },
  );

  if (error) throw error;

  return (data ?? []).map((row: HostWallBrickRow) => ({
    id: row.id,
    content: row.content,
    category: row.category,
    createdAt: row.created_at,
    status: row.status,
    wallDisplayMarker: row.wall_display_marker,
    commentCount: Number(row.comment_count),
  }));
}

export async function fetchHostWallComments(
  wallId: string,
): Promise<HostWallComment[]> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const { data, error } = await getSupabase().rpc(
    "get_wall_host_comments",
    { p_wall_id: wallId },
  );

  if (error) throw error;

  return ((data ?? []) as {
    id: string;
    brick_id: string;
    content: string;
    created_at: string;
    status: string;
    wall_display_marker: string;
  }[]).map((row) => ({
    id: row.id,
    brickId: row.brick_id,
    content: row.content,
    createdAt: row.created_at,
    status: row.status,
    wallDisplayMarker: row.wall_display_marker,
  }));
}

export async function moderateWallContent(
  wallId: string,
  targetType: "brick" | "comment",
  targetId: string,
  action: "hide" | "restore",
): Promise<void> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const { data, error } = await getSupabase().rpc(
    "moderate_wall_content",
    {
      p_wall_id: wallId,
      p_target_type: targetType,
      p_target_id: targetId,
      p_action: action,
    },
  );

  if (error) throw error;
  if (data !== true) throw new Error("Moderation action was not confirmed");
}

export async function fetchWallModerationEvents(
  wallId: string,
): Promise<WallModerationEvent[]> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const { data, error } = await getSupabase().rpc(
    "get_wall_moderation_events",
    { p_wall_id: wallId },
  );

  if (error) throw error;

  return ((data ?? []) as {
    id: string;
    target_type: string;
    target_id: string;
    action: string;
    created_at: string;
  }[]).map((row) => ({
    id: row.id,
    targetType: row.target_type,
    targetId: row.target_id,
    action: row.action,
    createdAt: row.created_at,
  }));
}


export async function joinWall(
  inviteToken: string,
  accessCode: string | null = null,
): Promise<JoinedWall> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("join_wall", {
    p_invite_token: inviteToken,
    p_access_code: accessCode,
  });

  if (error) throw error;

  const row = data?.[0];

if (!row) {
  throw new Error("Joining Wall returned no data");
}

return {
  wallId: row.wall_id,
  name: row.name,
  description: row.description,
  displayMarker: row.display_marker,
  participantCount: row.participant_count,
};

}

export async function getWall(wallId: string): Promise<Wall> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("get_wall", {
    p_wall_id: wallId,
  });

  if (error) throw error;

  const row = data?.[0];

if (!row) {
  throw new Error("Wall not found");
}

return {
  id: row.wall_id,
  name: row.name,
  description: row.description,
  accessMode: row.access_mode,
  status: row.status,
  expiresAt: row.expires_at,
  participantCount: row.participant_count,
  myDisplayMarker: row.my_display_marker,
};

}

export async function createPrivateBrick(
  wallId: string,
  content: string,
  category: Category,
): Promise<PrivateBrick> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("create_private_brick", {
    p_wall_id: wallId,
    p_content: content,
    p_category: category,
  });

  if (error) throw error;

  const row = data?.[0];

if (!row) {
  throw new Error("Private Brick creation returned no data");
}

return {
  id: row.id,
  content: row.content,
  category: row.category,
  createdAt: row.created_at,
  wallDisplayMarker: row.wall_display_marker,
};

}

export async function createPrivateComment(
  brickId: string,
  content: string,
): Promise<PrivateComment> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("create_private_comment", {
    p_brick_id: brickId,
    p_content: content,
  });

  if (error) throw error;

  const row = data?.[0];

if (!row) {
  throw new Error("Private Comment creation returned no data");
}

return {
  id: row.id,
  brickId: row.brick_id,
  content: row.content,
  createdAt: row.created_at,
  wallDisplayMarker: row.wall_display_marker,
};

}

export async function fetchPrivateComments(
  brickId: string,
): Promise<PrivateComment[]> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("get_private_comments", {
    p_brick_id: brickId,
  });

  if (error) throw error;

  return ((data ?? []) as PrivateCommentRow[]).map((row) => ({
    id: row.id,
    brickId: row.brick_id,
    content: row.content,
    createdAt: row.created_at,
    wallDisplayMarker: row.wall_display_marker,
  }));
}

export async function updateWallSettings(
  wallId: string,
  name: string,
  description: string | null,
  accessMode: "link" | "code",
  expiresAt: string | null,
): Promise<boolean> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("update_wall_settings", {
    p_wall_id: wallId,
    p_name: name,
    p_description: description,
    p_access_mode: accessMode,
    p_expires_at: expiresAt,
  });

  if (error) throw error;

  return data as boolean;
}

export async function closeWall(wallId: string): Promise<boolean> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("close_wall", {
    p_wall_id: wallId,
  });

  if (error) throw error;

  return data as boolean;
}

export async function regenerateWallInvite(
  wallId: string,
): Promise<RegenerateWallInviteResult> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("regenerate_wall_invite", {
    p_wall_id: wallId,
  });

  if (error) throw error;

  const row = data?.[0];

if (!row) {
  throw new Error("Invite regeneration returned no data");
}

return {
  inviteToken: row.invite_token,
  expiresAt: row.expires_at,
};
}

export async function fetchPrivateBricks(
  wallId: string,
  limit = 30,
): Promise<PrivateBrick[]> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("get_private_bricks", {
    p_wall_id: wallId,
    p_limit: limit,
  });

  if (error) throw error;

  return ((data ?? []) as PrivateBrickRow[]).map((row) => ({
    id: row.id,
    content: row.content,
    category: row.category,
    createdAt: row.created_at,
    wallDisplayMarker: row.wall_display_marker,
  }));
}
export async function fetchPublicComments(
  brickId: string,
): Promise<PublicCommentPreview[]> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase
    .from("comments")
    .select("id, content, created_at")
    .eq("brick_id", brickId)
    .is("wall_display_marker", null)
    .eq("status", "active")
    .order("created_at", { ascending: true });

  if (error) throw error;

  return (data ?? []).map((row) => ({
    id: row.id,
    content: row.content,
    createdAt: row.created_at,
  }));
}

/** Stable, machine-detectable SQLSTATE codes raised by create_public_comment.
 * See supabase/migrations/004_public_comment_rate_limit.sql for the
 * authoritative definitions — callers should branch on these, never on
 * error.message wording. */
export const PUBLIC_COMMENT_ERROR_CODES = {
  rateLimited: "WA429",
} as const;

/**
 * Creates a public comment via the create_public_comment RPC rather
 * than a direct table insert. The RPC re-implements the same
 * authorization invariants the old comments_insert_public_own INSERT
 * policy enforced (auth required, 1-280 chars, target Brick active +
 * public), and additionally enforces a 15s-per-identity server-side
 * rate limit — see the migration for the full rationale. Direct
 * `.from("comments").insert()` for a public comment is no longer
 * possible: that policy was dropped in the same migration.
 *
 * Throws the underlying PostgrestError on failure. Callers that need
 * to distinguish the rate-limit case should check
 * `error.code === PUBLIC_COMMENT_ERROR_CODES.rateLimited`.
 */
export async function createPublicComment(
  brickId: string,
  content: string,
): Promise<PublicCommentPreview> {
  const sessionOk = await ensureAnonymousSession();
  if (!sessionOk) throw new Error("No active session");

  const supabase = getSupabase();

  const { data, error } = await supabase.rpc("create_public_comment", {
    p_brick_id: brickId,
    p_content: content.trim(),
  });

  if (error) throw error;

  const row = data?.[0];

  if (!row) {
    throw new Error("Comment creation returned no data");
  }

  return {
    id: row.id,
    content: row.content,
    createdAt: row.created_at,
  };
}
