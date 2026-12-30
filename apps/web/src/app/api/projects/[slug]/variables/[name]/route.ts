// A route instead of a server action, because Next.js prints the arguments of server actions to the
// terminal in development, and these are secrets.
type Context = { params: Promise<{ slug: string; name: string }> };

async function forward(method: "PUT" | "DELETE", { params }: Context, body?: string) {
  const { slug, name } = await params;
  const path = `/projects/${encodeURIComponent(slug)}/variables/${encodeURIComponent(name)}`;
  try {
    const response = await fetch(`${process.env.API_URL}${path}`, {
      method,
      ...(body !== undefined && { body, headers: { "content-type": "application/json" } }),
    });
    if (response.status === 204) return new Response(null, { status: 204 });
    return Response.json(await response.json(), { status: response.status });
  } catch {
    return Response.json({ error: "The API could not be reached. Try again." }, { status: 502 });
  }
}

export const PUT = async (request: Request, context: Context) => forward("PUT", context, await request.text());
export const DELETE = (_request: Request, context: Context) => forward("DELETE", context);
