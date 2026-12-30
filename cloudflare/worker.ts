interface R2Item {
  key: string;
  size: number;
  etag?: string;
  customMetadata?: Record<string, string>;
  httpMetadata?: { contentType?: string; cacheControl?: string };
  body?: ReadableStream<Uint8Array>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface R2Listing {
  objects: R2Item[];
  truncated: boolean;
  cursor?: string;
}

interface ProductImagesBucket {
  get(key: string): Promise<R2Item | null>;
  put(
    key: string,
    value: ArrayBuffer,
    options: {
      httpMetadata: { contentType: string; cacheControl: string };
      customMetadata: Record<string, string>;
    },
  ): Promise<unknown>;
  delete(key: string): Promise<void>;
  list(options: {
    prefix: string;
    cursor?: string;
    limit: number;
  }): Promise<R2Listing>;
}

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  PRODUCT_IMAGES: ProductImagesBucket;
  API_ORIGIN?: string;
  DEFAULT_STORE_SLUG?: string;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
]);
const IMAGE_KEY_PATTERN = /^uploads\/[0-9a-f-]{36}$/i;
const OBJECT_PATH_PATTERN = /^\/objects\/(uploads\/[0-9a-f-]{36})$/i;

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function apiOrigin(env: Env): URL | null {
  if (!env.API_ORIGIN) return null;

  try {
    const origin = new URL(env.API_ORIGIN);
    if (
      origin.protocol !== "https:" ||
      origin.pathname !== "/" ||
      origin.search ||
      origin.hash ||
      origin.username ||
      origin.password
    ) {
      return null;
    }
    return origin;
  } catch {
    return null;
  }
}

function apiRequest(
  request: Request,
  origin: URL,
  pathname: string,
  env: Env,
  search = "",
): Request {
  const incomingUrl = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete("host");
  const storeSlug =
    headers.get("x-store-slug") ??
    incomingUrl.searchParams.get("storeSlug") ??
    env.DEFAULT_STORE_SLUG ??
    "gadget-store";
  headers.set("x-store-slug", storeSlug);
  headers.set("x-forwarded-host", incomingUrl.host);
  headers.set("x-forwarded-proto", incomingUrl.protocol.slice(0, -1));

  const clientIp = request.headers.get("cf-connecting-ip");
  if (clientIp) headers.set("x-forwarded-for", clientIp);

  return new Request(new URL(`${pathname}${search}`, origin), {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
  });
}

async function forwardApi(
  request: Request,
  env: Env,
  pathname = new URL(request.url).pathname,
): Promise<Response> {
  const origin = apiOrigin(env);
  if (!origin) return json({ error: "The store API origin is not configured" }, 503);
  const url = new URL(request.url);
  if (origin.origin === url.origin) {
    return json({ error: "The store API must run on a separate origin" }, 503);
  }
  return fetch(apiRequest(request, origin, pathname, env, url.search));
}

async function requireAdmin(request: Request, env: Env): Promise<Response | null> {
  const origin = apiOrigin(env);
  if (!origin) return json({ error: "The store API origin is not configured" }, 503);
  if (origin.origin === new URL(request.url).origin) {
    return json({ error: "The store API must run on a separate origin" }, 503);
  }

  const requestHeaders = new Headers();
  const cookie = request.headers.get("cookie");
  const storeSlug = request.headers.get("x-store-slug");
  const clientIp = request.headers.get("cf-connecting-ip");
  if (cookie) requestHeaders.set("cookie", cookie);
  if (storeSlug) requestHeaders.set("x-store-slug", storeSlug);
  if (clientIp) requestHeaders.set("cf-connecting-ip", clientIp);
  const check = apiRequest(
    new Request(request.url, {
      method: "GET",
      headers: requestHeaders,
    }),
    origin,
    "/api/admin/products",
    env,
  );
  const response = await fetch(check);
  if (response.ok) return null;
  if (response.status === 401 || response.status === 403) {
    return json({ error: "Administrator authorization is required" }, response.status);
  }
  return json({ error: "Administrator authorization could not be verified" }, 502);
}

function validImage(bytes: Uint8Array, contentType: string): boolean {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return false;

  const isJpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  const isPng =
    bytes.length >= 8 &&
    bytes.slice(0, 8).join(",") === "137,80,78,71,13,10,26,10";
  const isWebp =
    bytes.length >= 12 &&
    new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" &&
    new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
  const isAvif =
    bytes.length >= 12 &&
    new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp" &&
    /^(avif|avis)$/.test(new TextDecoder().decode(bytes.slice(8, 12)));

  return (
    (contentType === "image/jpeg" && isJpeg) ||
    (contentType === "image/png" && isPng) ||
    (contentType === "image/webp" && isWebp) ||
    (contentType === "image/avif" && isAvif)
  );
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function requestUploadUrl(request: Request, env: Env): Promise<Response> {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  const name = body?.name;
  const size = body?.size;
  const contentType = body?.contentType;
  if (
    typeof name !== "string" ||
    name.trim().length === 0 ||
    name.length > 255 ||
    typeof size !== "number" ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > MAX_IMAGE_BYTES ||
    typeof contentType !== "string" ||
    !IMAGE_TYPES.has(contentType)
  ) {
    return json(
      { error: "Choose an image under 10 MB in JPEG, PNG, WebP, or AVIF format" },
      400,
    );
  }

  const key = `uploads/${crypto.randomUUID()}`;
  const storeSlug =
    request.headers.get("x-store-slug") ?? env.DEFAULT_STORE_SLUG ?? "gadget-store";
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(storeSlug)) {
    return json({ error: "Invalid store identifier" }, 400);
  }
  return json({
    uploadURL: `/api/storage/objects/${key}?storeSlug=${encodeURIComponent(storeSlug)}`,
    objectPath: `/objects/${key}`,
  });
}

async function uploadImage(request: Request, env: Env, key: string): Promise<Response> {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const url = new URL(request.url);
  const storeSlug =
    request.headers.get("x-store-slug") ??
    url.searchParams.get("storeSlug") ??
    env.DEFAULT_STORE_SLUG ??
    "gadget-store";
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(storeSlug)) {
    return json({ error: "Invalid store identifier" }, 400);
  }
  const contentType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const contentLength = request.headers.get("content-length");
  if (
    !contentType ||
    !IMAGE_TYPES.has(contentType) ||
    (contentLength !== null && Number(contentLength) > MAX_IMAGE_BYTES)
  ) {
    return json({ error: "The uploaded file is not a supported image under 10 MB" }, 400);
  }

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!validImage(bytes, contentType)) {
    return json({ error: "The uploaded file is not a valid image under 10 MB" }, 400);
  }

  await env.PRODUCT_IMAGES.put(key, bytes.buffer, {
    httpMetadata: {
      contentType,
      cacheControl: "public, max-age=86400",
    },
    customMetadata: { published: "false", storeSlug },
  });
  return new Response(null, { status: 204 });
}

async function publishImage(request: Request, env: Env): Promise<Response> {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  const objectPath = body?.objectPath;
  if (typeof objectPath !== "string") {
    return json({ error: "Invalid uploaded image path" }, 400);
  }
  const match = OBJECT_PATH_PATTERN.exec(objectPath);
  if (!match) return json({ error: "Invalid uploaded image path" }, 400);

  const key = match[1];
  const object = await env.PRODUCT_IMAGES.get(key);
  const contentType = object?.httpMetadata?.contentType ?? "";
  if (!object || !IMAGE_TYPES.has(contentType) || object.size > MAX_IMAGE_BYTES) {
    return json({ error: "The uploaded image could not be verified" }, 400);
  }

  const bytes = new Uint8Array(await object.arrayBuffer());
  if (!validImage(bytes, contentType)) {
    return json({ error: "The uploaded image could not be verified" }, 400);
  }
  await env.PRODUCT_IMAGES.put(key, bytes.buffer, {
    httpMetadata: {
      contentType,
      cacheControl: "public, max-age=86400",
    },
    customMetadata: { ...object.customMetadata, published: "true" },
  });

  return json({ imageUrl: `/api/storage/objects/${key}` });
}

async function getImage(
  request: Request,
  env: Env,
  key: string,
): Promise<Response> {
  const object = await env.PRODUCT_IMAGES.get(key);
  if (!object) return forwardApi(request, env);

  if (object.customMetadata?.published !== "true") {
    const denied = await requireAdmin(request, env);
    if (denied) return new Response(null, { status: 404 });
  }
  if (!object.body) return json({ error: "Image content is unavailable" }, 500);

  const headers = new Headers({
    "Cache-Control": object.httpMetadata?.cacheControl ?? "public, max-age=86400",
    "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  });
  if (object.etag) headers.set("ETag", `"${object.etag}"`);
  return new Response(object.body, { headers });
}

async function listImages(request: Request, env: Env): Promise<Response> {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const images: Array<{ imageUrl: string; published: boolean; size: number }> = [];
  let cursor: string | undefined;
  do {
    const page = await env.PRODUCT_IMAGES.list({
      prefix: "uploads/",
      cursor,
      limit: 1000,
    });
    for (const object of page.objects) {
      if (!IMAGE_KEY_PATTERN.test(object.key)) continue;
      const published = object.customMetadata?.published === "true";
      const storeSlug = object.customMetadata?.storeSlug ?? env.DEFAULT_STORE_SLUG ?? "gadget-store";
      images.push({
        imageUrl: `/api/storage/objects/${object.key}${published ? "" : `?storeSlug=${encodeURIComponent(storeSlug)}`}`,
        published,
        size: object.size,
      });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  return json({ images });
}

async function deleteImage(request: Request, env: Env): Promise<Response> {
  const denied = await requireAdmin(request, env);
  if (denied) return denied;

  const body = await readJson(request);
  if (typeof body?.imageUrl !== "string") {
    return json({ error: "Choose a product image to remove" }, 400);
  }
  const imageUrl = new URL(body.imageUrl, request.url);
  if (imageUrl.origin !== new URL(request.url).origin) {
    return json({ error: "Invalid product image URL" }, 400);
  }
  const match = /^\/api\/storage\/objects\/(uploads\/[0-9a-f-]{36})$/i.exec(
    imageUrl.pathname,
  );
  if (!match) return json({ error: "Invalid product image URL" }, 400);

  await env.PRODUCT_IMAGES.delete(match[1]);
  return new Response(null, { status: 204 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (
      request.method === "POST" &&
      url.pathname === "/api/admin/uploads/request-url"
    ) {
      return requestUploadUrl(request, env);
    }
    if (
      request.method === "POST" &&
      url.pathname === "/api/admin/uploads/publish"
    ) {
      return publishImage(request, env);
    }
    if (url.pathname === "/api/admin/uploads/images") {
      if (request.method === "GET") return listImages(request, env);
      if (request.method === "DELETE") return deleteImage(request, env);
    }
    if (url.pathname.startsWith("/api/storage/objects/")) {
      const match = /^\/api\/storage\/objects\/(uploads\/[0-9a-f-]{36})$/i.exec(
        url.pathname,
      );
      if (match && request.method === "PUT") {
        return uploadImage(request, env, match[1]);
      }
      if (match && request.method === "GET") {
        return getImage(request, env, match[1]);
      }
    }
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return forwardApi(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
