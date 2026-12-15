export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** A route handler as Next.js calls it: (request, { params }). */
export type RouteHandler = (request: never, context: { params: Promise<Record<string, string | string[]>> }) => Promise<Response> | Response

export interface ApiRouteEntry {
  /** Next.js path pattern, e.g. `/api/notes/[id]`. */
  path: string
  methods: string[]
  /** One-line summaries from the comment above each handler, when present. */
  summaries: Partial<Record<string, string>>
  /** Request schemas the route imports from `@/lib/validations`. */
  schemas: string[]
  load: () => Promise<unknown>
}
