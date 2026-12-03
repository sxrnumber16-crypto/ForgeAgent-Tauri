---
name: web-app-architecture
description: Structure a web application — layering, module boundaries, data flow, and where state, validation, and side effects belong. Use when starting a new web app, adding a major feature area, or untangling a codebase where everything touches everything.
---

# Web App Architecture

## Start from the shape of the problem

1. Name the actors (browser user, API client, background job, webhook sender) and the top 3–5 use cases in one sentence each before writing code.
2. Decide the deployment shape first: static site, server-rendered app, SPA + API, or monolith with server pages. Let that decision drive everything else; do not mix shapes accidentally.
3. Write the folder layout down in the README or an ADR before the code drifts into it.

## Layering that survives growth

- **Transport layer** (routes/controllers): parse and validate input, call one service function, shape the response. No business rules, no direct database access.
- **Service/domain layer**: business rules in plain functions or classes that take plain data and return plain data. This layer must be testable without HTTP or a database.
- **Data layer** (repositories/queries): the only place that knows table names, query syntax, or ORM details. Services call repositories by intent (`findUserByEmail`), never by query fragment.
- **UI layer**: components render state and emit events; they never build URLs, format money, or decide permissions — pass those in as props/values computed above.

Dependency rule: outer layers may import inner layers, never the reverse. If a service needs the current time, a random id, or the mail sender, pass it in (dependency injection) instead of importing a global.

## Boundaries and modules

- Group by feature (`users/`, `billing/`, `orders/`) rather than by technical kind (`controllers/`, `models/`) once the app passes ~10 routes.
- A module exposes a small public surface (an index/barrel or a service object). Other modules import only that surface.
- Shared code earns its place only after the second real use. Premature `utils/` folders become dumping grounds; keep helpers next to their only caller until then.

## State and data flow

- Server state (fetched data) and UI state (open dialogs, form drafts) are different things — never store fetched entities in global UI state stores.
- One direction of flow: request → validate → service → repository → response. If data flows "sideways" between routes, extract a service.
- Cache deliberately: name what is cached, where, and what invalidates it. "We'll add caching later" is a valid decision; accidental caching is a bug source.

## Configuration and secrets

- All configuration comes from the environment, read once at startup, validated, and passed down. No `process.env` reads scattered in handlers.
- Secrets never enter the repo, the client bundle, or log lines. Fail fast at boot when a required variable is missing.

## Cross-cutting concerns, once each

- Auth: one middleware/guard decides identity; handlers ask "may this actor do this?" via a single policy function per resource.
- Errors: one error type for domain failures with a machine code; one mapper turns it into an HTTP status + body. Never leak stack traces or SQL to clients.
- Logging: structured, at layer boundaries (request in/out, service decisions), never inside loops or with payloads containing secrets.

## Checklist before calling it done

- [ ] A new feature can be added by touching one feature folder plus routes.
- [ ] The domain layer's tests run with no server and no database.
- [ ] No component or handler builds raw SQL or raw URLs to its own API.
- [ ] Config is validated at startup; the app refuses to boot misconfigured.
- [ ] The README states the shape, the layers, and how to run it.
