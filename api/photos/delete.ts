import { del } from "@vercel/blob";
import { getAuth } from "../_lib/auth.js";
import { getPool } from "../_lib/db.js";
import { rejectForeignOrigin } from "../_lib/origin.js";
import { PHOTO_ID_RE } from "../_lib/live.js";

// Deletes your own uploaded photos that no saved trip uses: the ones shared
// live on a trip that was then discarded. POST { ids: [...] }
const MAX_IDS = 200;

export async function POST(request: Request): Promise<Response> {
  const foreign = rejectForeignOrigin(request);
  if (foreign) return foreign;
  try {
    const session = await getAuth().api.getSession({ headers: request.headers });
    if (!session) return Response.json({ message: "Please sign in" }, { status: 401 });
    const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
    const ids = Array.isArray(body?.ids) ? body.ids : null;
    if (!ids || ids.length > MAX_IDS || !ids.every((id): id is string => typeof id === "string" && PHOTO_ID_RE.test(id))) {
      return Response.json({ message: "Invalid photos" }, { status: 400 });
    }
    const userId = session.user.id;
    // Never one a saved trip still shows.
    const { rows } = await getPool().query<{ id: string }>(
      `select distinct lower(p->>'id') as id
       from trips, jsonb_array_elements(coalesce(data->'photos', '[]'::jsonb)) p
       where user_id = $1 and lower(p->>'id') = any($2::text[])`,
      [userId, ids.map((id) => id.toLowerCase())],
    );
    const kept = new Set(rows.map((r) => r.id));
    const paths = ids
      .map((id) => id.toLowerCase())
      .filter((id) => !kept.has(id))
      .map((id) => `trips/${userId}/${id}.jpg`);
    if (paths.length) await del(paths);
    return Response.json({ deleted: paths.length, kept: kept.size });
  } catch (error) {
    console.error("Photo delete error:", error);
    return Response.json({ message: "Couldn't delete the photos" }, { status: 503 });
  }
}
