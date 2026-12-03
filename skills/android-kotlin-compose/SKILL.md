---
name: android-kotlin-compose
description: Build Android apps with Kotlin and Jetpack Compose — screen structure, state hoisting, ViewModels, navigation, data layers, and the Android lifecycle traps that crash real apps. Use when writing or reviewing Android/Kotlin/Compose code.
---

# Android Kotlin + Jetpack Compose

## Project shape

- One app module until there is a proven reason to split; packages by feature (`feature/home`, `feature/settings`) with `data/`, `ui/` inside each when a feature grows.
- Gradle version catalog (`libs.versions.toml`) holds every dependency version — no versions scattered across build files.
- `minSdk` is a product decision with a number attached (device coverage), not a default you forgot to change.

## Compose fundamentals

- Composables are functions of state: same input → same UI. No side effects in composition (no network, no file IO, no mutating shared state) — effects live in `LaunchedEffect`, event handlers, or the ViewModel.
- **State hoisting**: screens receive state down and events up (`value`, `onValueChange`). A composable that reads a global singleton directly is untestable and un-previewable.
- Split into: route/screen composable (wires the ViewModel), content composable (pure UI from a state object), and small leaf composables. The content composable must work in `@Preview` with fake data.
- Remember vs survive: `remember` for ephemeral UI state, `rememberSaveable` for what must survive process death (form input, scroll position), ViewModel state for everything the business cares about.

## ViewModels and state

- One ViewModel per screen (or feature flow). It exposes ONE immutable UI-state object as `StateFlow` — not a pile of separate LiveData/Flow fields the UI must combine.
- Model the screen's states explicitly: `Loading`, `Content(data)`, `Error(message, retryable)` — sealed interface or a state data class with nullable fields used consistently, never three booleans that can contradict each other.
- Collect flows in the UI with `collectAsStateWithLifecycle()` so work stops when the screen is not visible.
- ViewModels never hold a `Context` (except `AndroidViewModel` for application context), never hold view references, and never navigate directly — they emit state/events; the UI navigates.

## Data layer

- Repository per data source area; the UI and ViewModels never see Retrofit/Room types directly — map to domain models at the repository edge.
- Room for structured local data, DataStore for preferences/key-values (never SharedPreferences in new code), files only for blobs.
- Every network call has: timeouts, an error mapping to the app's error type, and cancellation that follows the caller's scope. No `GlobalScope`, ever.
- Offline behaviour is a decision, not an accident: state whether the screen shows cached data, an error, or a queue — and implement exactly that.

## Navigation and lifecycle traps

- One navigation graph per app (Navigation Compose or the framework in use); destinations take ids, not whole objects — reload the entity from the repository.
- Process death is normal: the app must restore sensibly after being killed in the background. Anything only kept in a static field or a plain `remember` is gone — design for it.
- Configuration changes (rotation, dark mode toggle) recreate the Activity: nothing precious may live only in the Activity or in composition without saveable state.
- Permissions: request at the moment of use, explain why in UI first, and handle permanent denial with a path to Settings. Never request on first frame "just in case".

## Performance and quality basics

- Lists use `LazyColumn`/`LazyRow` with stable `key`s; never a `Column` with a loop for unbounded data.
- Images load through an image library (Coil) with explicit sizes — no raw bitmap decoding on the main thread.
- WorkManager for deferrable background work (sync, uploads); coroutines in the right dispatcher (`IO` for disk/network, `Default` for CPU).
- Keep the release build honest: test the minified/R8 build before shipping; most "works in debug" crashes are mapping/keep-rule issues.

## Checklist

- [ ] Every screen renders Loading / Content / Error explicitly.
- [ ] Content composables preview with fake data, no ViewModel needed.
- [ ] UI state is one immutable object per screen, collected with lifecycle awareness.
- [ ] No `GlobalScope`, no Context in ViewModels, no objects passed as nav args.
- [ ] The app survives process death and rotation on every form screen.
