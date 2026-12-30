import { forward } from "../../../../../../api";

// A route instead of a server action, because Next.js prints the arguments of server actions to the
// terminal in development, and these are secrets.
type Context = { params: Promise<{ slug: string; name: string }> };

async function pathOf({ params }: Context) {
  const { slug, name } = await params;
  return `/projects/${encodeURIComponent(slug)}/variables/${encodeURIComponent(name)}`;
}

export async function PUT(request: Request, context: Context) {
  const headers = { "content-type": "application/json" };
  return forward(await pathOf(context), { method: "PUT", body: await request.text(), headers });
}

export async function DELETE(_request: Request, context: Context) {
  return forward(await pathOf(context), { method: "DELETE" });
}
