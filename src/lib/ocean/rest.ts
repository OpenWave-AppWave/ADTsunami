import { z } from "zod";
import { hasScope, isKeyFor } from "./api-key";
import { errorBody } from "./contract";
import { readBody } from "./signature";

// The REST API of an app: one handler for `/api/v1/*`, so keys, limits, errors and the OpenAPI document are the same everywhere.

/** Who calls: an API key, never the member who made it. */
export type Principal = { id: string; name: string; scopes: readonly string[] };
export type Limit = { ok: true } | { ok: false; retryAfterS: number };
type Failure = { ok: false; status: 400 | 404 | 409 | 422; code: string; message: string };

export type RouteInput<P, Q, B, R> = {
  method: "GET" | "POST" | "PATCH";
  /** Under the base path, with parameters in braces: `/leads/{id}`. */
  path: string;
  scope: string;
  summary: string;
  params?: z.ZodType<P>;
  /** Values arrive as strings. Parameters the schema does not name are refused. */
  query?: z.ZodObject & z.ZodType<Q>;
  body?: z.ZodType<B>;
  /** Only what it declares is sent; personal fields are marked with `piiField`. Objects, arrays, nullable and optional only. */
  response: z.ZodType<R>;
  /** `idempotencyKey` is set for every POST (the header is required there). */
  run: (context: { principal: Principal; params: P; query: Q; body: B; idempotencyKey: string | null }) => Promise<{ ok: true; value: R; status?: 200 | 201 } | Failure>;
};
type AnyRoute = RouteInput<unknown, unknown, unknown, unknown>;
export type Route = AnyRoute & { pattern: RegExp; names: string[]; withoutPii: z.ZodType };

const PII = "x-ocean-scope";
/** A field with personal data: left out of the answer unless the key has `pii:read`. */
export const piiField = <T extends z.ZodType>(schema: T) => schema.meta({ [PII]: "pii:read" }) as T;
/** Also when wrapped after marking: `piiField(x).nullable()`, a list of marked values. */
function isPii(schema: z.core.$ZodType): boolean {
  if (z.globalRegistry.get(schema)?.[PII] !== undefined) return true;
  if (schema instanceof z.ZodNullable || schema instanceof z.ZodOptional) return isPii(schema.unwrap());
  return schema instanceof z.ZodArray && isPii(schema.element);
}
const LEAVES = ["string", "number", "int", "boolean", "null", "enum", "literal"];

/** The response schema without its personal fields. Shapes it cannot look into are refused when the route is defined. */
function withoutPii(schema: z.core.$ZodType): z.ZodType {
  if (schema instanceof z.ZodObject) {
    const shape = Object.entries(schema.shape as Record<string, z.core.$ZodType>).filter(([, field]) => !isPii(field));
    return z.object(Object.fromEntries(shape.map(([key, field]) => [key, withoutPii(field)])));
  }
  if (schema instanceof z.ZodArray) return z.array(withoutPii(schema.element));
  if (schema instanceof z.ZodNullable) return withoutPii(schema.unwrap()).nullable();
  if (schema instanceof z.ZodOptional) return withoutPii(schema.unwrap()).optional();
  if (!LEAVES.includes(schema._zod.def.type)) throw new Error(`a response cannot use ${schema._zod.def.type}: personal fields inside would go unnoticed`);
  return schema as z.ZodType;
}

export function defineRoute<P = undefined, Q = undefined, B = undefined, R = unknown>(route: RouteInput<P, Q, B, R>): Route {
  const names: string[] = [];
  const source = route.path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\w+)\}/g, (_, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  return { ...(route as unknown as AnyRoute), pattern: new RegExp(`^${source}$`), names, withoutPii: withoutPii(route.response) };
}

export type ApiOptions = {
  title: string;
  version: string;
  /** The app's public address, for the OpenAPI document. */
  baseUrl: string;
  routes: Route[];
  authenticate: (request: Request) => Promise<Principal | null>;
  limit: (principal: Principal) => Limit;
  /** Told about failures by name only; never pass on the error's message (it may carry data). */
  onError?: (route: string, error: unknown) => void;
};

const BASE = "/api/v1";
const MAX_BODY = 64 * 1024;
const KEY = /^[\x21-\x7e]{1,100}$/;

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}
const refuse = (status: number, code: string, message: string, headers?: Record<string, string>) => answer(status, errorBody(code, message), headers);

/** The names of fields that did not pass, never their values. */
const fieldsOf = (error: z.core.$ZodError) => [...new Set(error.issues.map((issue) => (issue.code === "unrecognized_keys" ? issue.keys.join(", ") : issue.path.join(".")) || "value"))].slice(0, 10).join(", ").slice(0, 300);

export function createApi(options: ApiOptions) {
  let document: string | undefined;

  async function handle(request: Request): Promise<Response> {
    try {
      return await respond(request);
    } catch (error) {
      options.onError?.("request", error);
      return refuse(500, "internal", "Something went wrong");
    }
  }

  async function respond(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.startsWith(`${BASE}/`) ? url.pathname.slice(BASE.length) : "";
    if (path === "/openapi.json" && request.method === "GET") {
      document ??= JSON.stringify(openapi());
      return new Response(document, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=300" } });
    }
    const principal = await options.authenticate(request);
    if (!principal || !isKeyFor("api", principal.scopes)) return refuse(401, "unauthorized", "A valid API key is required", { "WWW-Authenticate": "Bearer" });
    const limited = options.limit(principal);
    if (!limited.ok) return refuse(429, "rate_limited", "Too many requests", { "Retry-After": String(limited.retryAfterS) });

    const matching = options.routes.filter((r) => r.pattern.test(path));
    if (!matching.length) return refuse(404, "not_found", "No such resource");
    const route = matching.find((r) => r.method === request.method);
    if (!route) return refuse(405, "method_not_allowed", "Method not allowed", { Allow: matching.map((r) => r.method).join(", ") });
    if (!hasScope(principal.scopes, route.scope)) return refuse(403, "missing_scope", `This needs the scope ${route.scope}`);

    let raw: string[];
    try {
      raw = (route.pattern.exec(path) ?? []).slice(1).map(decodeURIComponent);
    } catch {
      return refuse(404, "not_found", "No such resource");
    }
    const params = route.params?.safeParse(Object.fromEntries(route.names.map((name, i) => [name, raw[i]])));
    if (params && !params.success) return refuse(404, "not_found", "No such resource");

    const names = [...url.searchParams.keys()];
    if (new Set(names).size !== names.length) return refuse(400, "invalid_query", "A query parameter is given twice");
    if (!route.query && names.length) return refuse(400, "invalid_query", "This takes no query parameters");
    const query = route.query?.strict().safeParse(Object.fromEntries(url.searchParams));
    if (query && !query.success) return refuse(400, "invalid_query", `Check: ${fieldsOf(query.error)}`);

    const idempotencyKey = request.headers.get("idempotency-key");
    if (route.method === "POST" && (!idempotencyKey || !KEY.test(idempotencyKey))) return refuse(400, "idempotency_key_required", "Send an Idempotency-Key header (1 to 100 characters)");
    let body: unknown;
    if (route.body) {
      const bytes = await readBody(request, MAX_BODY);
      if (!bytes) return refuse(413, "too_large", "The body is too large");
      // A body can be sent slowly: the key may have been revoked meanwhile.
      if (!(await options.authenticate(request))) return refuse(401, "unauthorized", "A valid API key is required", { "WWW-Authenticate": "Bearer" });
      let given: unknown;
      try {
        given = JSON.parse(Buffer.from(bytes).toString("utf8"));
      } catch {
        return refuse(400, "invalid_body", "The body is not JSON");
      }
      const parsed = route.body.safeParse(given);
      if (!parsed.success) return refuse(400, "invalid_body", `Check: ${fieldsOf(parsed.error)}`);
      body = parsed.data;
    }

    try {
      const result = await route.run({ principal, params: params?.data, query: query?.data, body, idempotencyKey: route.method === "POST" ? idempotencyKey : null });
      if (!result.ok) return refuse(result.status, result.code, result.message);
      return answer(result.status ?? 200, (hasScope(principal.scopes, "pii:read") ? route.response : route.withoutPii).parse(result.value));
    } catch (error) {
      options.onError?.(`${route.method} ${route.path}`, error);
      return refuse(500, "internal", "Something went wrong");
    }
  }

  function openapi(): Record<string, unknown> {
    const schema = (s: z.ZodType, io: "input" | "output") => {
      const json = z.toJSONSchema(s, { io }) as Record<string, unknown>;
      delete json.$schema;
      return json;
    };
    const parameters = (s: z.ZodType | undefined, where: "path" | "query") => {
      const { properties = {}, required = [] } = (s ? schema(s, "input") : {}) as { properties?: Record<string, unknown>; required?: string[] };
      return Object.entries(properties).map(([name, value]) => ({ name, in: where, required: where === "path" || required.includes(name), schema: value }));
    };
    const failure = { description: "Refused", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
    const paths: Record<string, Record<string, unknown>> = {};
    for (const route of options.routes) {
      const idempotency = route.method === "POST" ? [{ name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", maxLength: 100 } }] : [];
      (paths[route.path] ??= {})[route.method.toLowerCase()] = {
        summary: route.summary,
        description: `Scope: ${route.scope}. Fields marked ${PII} need pii:read.`,
        parameters: [...parameters(route.params, "path"), ...parameters(route.query, "query"), ...idempotency],
        ...(route.body && { requestBody: { required: true, content: { "application/json": { schema: schema(route.body, "input") } } } }),
        responses: { [route.method === "POST" ? "201" : "200"]: { description: "OK", content: { "application/json": { schema: schema(route.response, "output") } } }, default: failure },
      };
    }
    return {
      openapi: "3.1.0",
      info: { title: options.title, version: options.version },
      servers: [{ url: `${options.baseUrl}${BASE}` }],
      security: [{ key: [] }],
      paths,
      components: {
        securitySchemes: { key: { type: "http", scheme: "bearer" } },
        schemas: { Error: { type: "object", required: ["error"], properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } } } } },
      },
    };
  }

  return { handle, openapi };
}

/** A position in a list as an opaque text; decode it with the schema of what was put in. */
export const encodeCursor = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
export function decodeCursor<T>(cursor: string, schema: z.ZodType<T>): T | null {
  if (cursor.length > 500) return null;
  try {
    return schema.safeParse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}
