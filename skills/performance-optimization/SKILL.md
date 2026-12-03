---
name: performance-optimization
description: Make slow software fast with evidence — measure first, find the real bottleneck, fix the algorithm or the IO before micro-tuning. Use when something is slow, a page or query drags, or before any optimisation work.
---

# Performance Optimization

## Rule one: measure first

- No optimisation without a number: current time/memory/throughput, measured the same way before and after. "Feels faster" is not a result.
- Reproduce the slowness in a controlled setup: same data volume, same machine class, warmed and cold runs noted separately. Production-shaped data matters — everything is fast on 10 rows.
- Profile to find where time actually goes (profiler, query EXPLAIN, browser performance tab, timing logs at layer boundaries). Intuition about bottlenecks is wrong often enough that measuring is always cheaper than guessing.

## The usual order of wins

Work down this list; stop when the target is met.

1. **Algorithm/data structure**: an O(n²) loop over a growing list, a linear scan where a map/index belongs. The biggest wins live here and no constant-factor tuning beats them.
2. **IO count**: N+1 queries, one request per item, reading a whole file to use one line. Batch, join, page, or fetch only the fields needed.
3. **IO weight**: payload size (send less), compression, image sizes, indexes that match the actual WHERE/ORDER BY of slow queries.
4. **Caching**: only for data that is read far more than it changes, with a named invalidation rule. A cache without an invalidation story is a stale-data bug scheduled for later.
5. **Concurrency**: parallelise independent IO; add a queue for work that does not need to block the user. Never parallelise shared-state mutation without a correctness argument.
6. **Micro-tuning**: last, smallest, and only where the profiler points. Constant factors rarely justify unreadable code.

## Databases

- Read the query plan (EXPLAIN/EXPLAIN ANALYZE) for any query over a growing table. Sequential scans on big tables, sorts without indexes, and casts that defeat indexes are the classics.
- Index for the real queries (columns in WHERE + ORDER BY together), and remove indexes nothing uses — each one taxes every write.
- Select only needed columns; paginate every list that can grow; never load a whole table into memory "to filter in code".

## Front end

- Measure with real metrics: LCP (hero content), INP (interaction lag), CLS (layout shift), plus total JS shipped.
- Ship less JS: code-split routes, lazy-load below-the-fold and rarely used features, audit dependencies for the one library that doubles the bundle.
- Images are usually the heaviest asset: right-size them, use modern formats, set dimensions/`aspect-ratio` to kill layout shift, lazy-load below the fold.
- Rendering: find re-render storms with the profiler before reaching for memoisation; stable keys and not recreating objects inline in hot lists are the common fixes.

## Back end / services

- Time the layers separately (handler, service, DB, external calls) so the slow layer identifies itself.
- External calls get timeouts and are the first suspects: a 2s third-party call inside a request is the request's floor.
- Connection pools sized deliberately; unbounded concurrency against a database makes everything slower, not faster.

## Prove it and keep it

- Record before/after numbers with the method used, in the commit or PR. An optimisation without numbers is a rumour.
- Watch for the regression you introduced: the fix for speed must re-run the correctness tests, and hot paths deserve a performance smoke test or a budget (bundle size, query count) in CI where the project supports it.
- If the optimisation made the code notably uglier, the number must justify it — say by how much, or revert.

## Anti-patterns

- Optimising a path that runs once at startup while the per-request path drags.
- Adding a cache to hide a query that should simply be indexed.
- Load-testing against an empty database and declaring victory.
- "Optimised" code with no before/after measurement anywhere in the change.

## Checklist

- [ ] Baseline measured with a stated method and data shape.
- [ ] Profiler/query-plan evidence identified the bottleneck before the fix.
- [ ] Fix chosen from the highest applicable level of the wins list.
- [ ] After-numbers recorded; correctness suite re-run green.
