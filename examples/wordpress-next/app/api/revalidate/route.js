import { revalidatePath } from "next/cache";
import { timingSafeEqual } from "node:crypto";

export function POST(request) {
  const token = process.env.FIELD_REVALIDATE_TOKEN;
  if (!token || process.env.CROSSWIND_TRANSPORT !== "source")
    return new Response(null, { status: 404 });
  const expected = Buffer.from("Bearer " + token);
  const header = Buffer.from(request.headers.get("authorization") ?? "");
  if (header.length !== expected.length || !timingSafeEqual(header, expected))
    return new Response(null, { status: 401 });
  revalidatePath("/", "layout");
  return Response.json({ ok: true });
}
