---
name: rest-api-design
description: Design and implement REST APIs — resource modelling, status codes, error shapes, pagination, validation, versioning, and auth. Use when adding endpoints, reviewing an API surface, or writing the client contract for a backend.
---

# REST API Design

## Model resources, not actions

- URLs are nouns, plural, nested only when the child cannot exist alone: `/users`, `/users/{id}/orders`. Verbs belong in HTTP methods.
- `GET` reads (never mutates), `POST` creates, `PUT` replaces, `PATCH` partially updates, `DELETE` removes. If an operation truly has no resource (login, export), a single action endpoint is acceptable — name it honestly (`/sessions`, not `/do-login`).
- IDs in URLs are opaque. Never expose auto-increment integers if enumeration is a concern; never put sensitive data in a URL (it lands in logs).

## Requests

- Validate everything at the boundary: types, ranges, lengths, unknown fields. Reject unknown fields on writes — silent acceptance hides client bugs.
- Bodies are JSON with a consistent case convention (pick `camelCase` or `snake_case` per API, never both).
- Query parameters for filtering/sorting/search; never encode filters in POST bodies on a read endpoint.

## Responses and status codes

- `200` success with body, `201` created (include the new resource or its URL in `Location`), `204` success with no body, `400` malformed/validation, `401` unauthenticated, `403` authenticated but not allowed, `404` not found, `409` conflict (duplicate, stale version), `422` semantically invalid when your stack distinguishes it, `500` only for genuine server faults.
- A `404` for "exists but not yours" is often the right privacy answer — decide per resource and be consistent.
- Never return `200` with an error object inside. Clients and monitors key off status codes.

## One error shape, everywhere

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "…", "fields": { "email": "invalid format" } } }
```

- `code` is stable and machine-readable; `message` is human and may change; `fields` carries per-field detail for validation errors.
- The same shape comes from every endpoint, including auth failures and 404s. Stack traces, SQL, and internal names never appear.

## Collections: pagination, filtering, sorting

- Always paginate lists. Cursor pagination for large/changing sets; offset is acceptable for small admin-style lists. Response carries the page items plus enough metadata to fetch the next page (`nextCursor` or `total`).
- Default and maximum page sizes are set by the server (e.g. default 25, max 100) — never honour an unbounded `limit`.
- Sorting accepts an allowlist of fields with a documented default; unknown sort fields are a `400`, not silently ignored.

## Writes and safety

- Creation endpoints that may be retried accept an idempotency key or a natural unique constraint that turns a retry into a `409`, not a duplicate.
- Partial updates (`PATCH`) change only the fields present; distinguish "absent" from "explicitly null" where it matters.
- Deletes are soft (a `deletedAt` flag) when the data has audit or recovery value; hard delete only for genuinely disposable rows.

## Auth and versioning

- Auth on every non-public endpoint, checked in middleware, with per-resource ownership checks in the service layer (middleware proves identity, not permission).
- Version in the URL (`/v1/`) when the API has external consumers; additive changes (new optional fields) do not need a new version, removals and renames do.
- Document as you build: an OpenAPI file or a README table of endpoints, kept in the repo and updated in the same change as the code.

## Checklist

- [ ] Every endpoint validates input and rejects unknown write fields.
- [ ] All errors share one shape with a stable `code`.
- [ ] Lists are paginated with a server-side max page size.
- [ ] Ownership is checked per resource, not just login.
- [ ] Status codes match the table above; no `200`-wrapped errors.
