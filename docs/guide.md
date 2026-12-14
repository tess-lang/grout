# Tess Kit Architecture & Developer Guide

**`kit`** is Tess's first-party **Layer 2** portable application kit. Built strictly on top of Tess Core and the freestanding standard library (`tess/std`), it provides the reusable building blocks for extensible realtime applications and moddable games across **native desktops** (`x86_64` / `aarch64`) and **web browsers** (`wasm32` + WebGPU)—without tying Tess Core to any single graphics engine.

---

## 1. Architecture & Layering

In Tess's three-layer ecosystem, `kit` sits between the language/compiler (Layer 1) and opinionated engines or applications (Layer 3, such as Mosaic):

```text
Layer 3: Applications & Engines (e.g. Mosaic Vulkan 1.3 bindless renderer, games, tools)
──────────────────────────────────────────────────────────────────────────────────────────
Layer 2: `kit` (Portable Native + Web App Kit)
  /kit/ecs     Multi-World SoA ECS, shared SlabAllocator, MetaWorld, `"kit.ecs"` SDK
  /kit/asset   AssetServer resource, .tesspack mounting, res:// handles, hot invalidation
  /kit/mod     ModManifest (tess.mod), SemVer solver, Tier-1 DAG + Tier-2 declare/wire/ready
  /kit/app     Realtime App schedules (startup, fixed_update, frame_update, render, reload, shutdown)
  /kit/reload  /refl FieldSchema migration, GuestReloader (libtess/Wasm), NativeReloader (.so/.dll)
  /kit/gfx     Portable `"kit.gfx"` inline-shader/resource contract + TrustedPluginCallbacks
  /kit/window  Vendored GLFW 3.4 (/thread/Affinity 'Main) + browser <canvas>/DOM helpers
──────────────────────────────────────────────────────────────────────────────────────────
Layer 1: Tess Core (`tess` + freestanding `tess/std`)
  effect [/attr/abi], tess.abi/tess.shaders/tess.mod, /ext EnvBuilder & Hook Chains,
  inline `shader [attrs].`, pure-Tess `*.asset.tess` / `/asset` / `.tesspack`, `/host/dl*`
```

### Core Design Principles

1. **Dual-Target Extension Parity:** Every Layer 2 capability (`KitEcs`, `KitMod`, `KitGfx`, `KitWindow`, `KitInput`) is defined as a compiler-lowered boundary effect (`effect [/attr/abi "kit.*"].`). The exact same extension source compiles to:
   - **Trusted native code**, discharged at zero overhead by local `where` handlers (`runWithWorld`, `runWithGfxRecorder`, `runWithWindowState`, `runPluginHost`).
   - **Sandboxed Wasm32 modules**, lowered automatically to typed Wasm imports with an embedded Schema v2 `tess.abi` capability manifest, runnable on both native Wasmtime and browsers (`tess-runtime.mjs`).
2. **Multi-World Separation ("Extensions as Entities"):**
   - The **Host/App Meta-World** (`MetaWorld RM`, canonical host alias `HostMetaWorld = MetaWorld 'C`) represents the running application itself: loaded extensions, simulation worlds, OS windows, registered hooks, and mounted `.tesspack` bundles are ECS entities connected by `DependsOn`, `OwnedBy`, `OverridesHook`, and `ProvidesCap` relations.
   - **Simulation Worlds** (`World RM RSlab`) hold pure gameplay/document data with zero live OS or Wasm handles—multiple concurrent worlds share a single offset-addressed `SlabAllocator RM RSlab` (such as a host-managed `'Ecs` Wasm linear memory), transfer entities and subtrees between worlds, and serialize cleanly to self-describing binary snapshots.
3. **Deterministic Effect-Driven Testing:** Filesystem watching, clocking, compilation, dynamic loading, and GPU command recording are all abstracted behind algebraic effects (`/fs/FsRead`, `/time/Clock`, `GuestCompiler`, `DynLibLoader`, `KitGfx`). Almost the entire `kit` suite runs deterministically on both `native` and `wasm32` using `/fs/MemoryFs`, `/time/StepClock`, and `GfxRecorder`.

---

## 2. Getting Started

Add `kit` as a dependency in your project's `package.tess`:

```tess noplay
{
    .name = "my_app"
    .version = "0.1.0"
    .src = "src"
    .entry = "src/main.tess"
    .deps = {
        .kit = "../kit"
    }
}
```

Then import any Layer 2 subsystem through `/kit/...`:

```tess noplay
ecs = /kit/ecs
asset = /kit/asset
mod = /kit/mod
app = /kit/app
reload = /kit/reload
gfx = /kit/gfx
win = /kit/window
```

Run `kit`'s verification suite from the `kit/` directory:

```sh
# Full verification (native tests, wasm32 tests, .so reload, vendored GLFW 3.4, WebGPU host smoke)
tess build --stdlib-root ../tess/std

# List all available build.tess steps
tess build --list-steps --stdlib-root ../tess/std
```

---

## 3. Multi-World ECS (`/kit/ecs`)

`/kit/ecs` implements an archetypal Structure-of-Arrays (SoA) ECS parameterized over two independent regions:

- **`RM` (Metadata Region):** Host-side registries, archetype tables, relation indices, command queues, and event buses (typically `'C` on native hosts).
- **`RSlab` (Data Slab Region):** Dense component columns and portable singleton resources addressed by 32-bit offsets inside a `SlabAllocator RM RSlab`. For standalone native worlds, `RSlab` may equal `RM` (`World 'C 'C`); for Wasm-shared simulation worlds, `RSlab` is a shared host-managed linear memory region (`'Ecs`) so both native host systems and sandboxed Wasm guests can read dense component arrays without serialization copies.

### Core Workflow

```tess noplay
ecs = /kit/ecs

Position = struct { .x: F32 = 0.0, .y: F32 = 0.0 }
Velocity = struct { .dx: F32 = 0.0, .dy: F32 = 0.0 }
SimConfig = struct { .gravity: F32 = -9.8 }

stepSimulation = fun () -> () with [/mem/ReadWrite 'C, /mem/Alloc 'C, /ctrl/Err].
    world = local (ecs/World 'C 'C).init ()
    defer (world.deinit () catch ())

    c_pos = world.registerComponent Position "game.Position"
    c_vel = world.registerComponent Velocity "game.Velocity"
    r_cfg = world.registerResource SimConfig "game.SimConfig"
    world.insertResource r_cfg SimConfig{ .gravity = -9.8 }

    ;; Structural mutations are staged in a FIFO CommandQueue and applied atomically on flush()
    e = world.spawn ()
    world.add e c_pos Position{ .x = 1.0, .y = 10.0 }
    world.add e c_vel Velocity{ .dx = 0.5, .dy = 0.0 }
    world.flush ()

    ;; Zero-copy batch iteration over dense RSlab SoA columns
    world.query2 c_pos c_vel. fun ents, positions, velocities.
        i = local USize 0
        while i < ents.len.
            positions[i].x <- positions[i].x + velocities[i].dx
            positions[i].y <- positions[i].y + velocities[i].dy
            i <- i + 1
```

### Key Capabilities

- **Shared Multi-World Slab (`SlabAllocator RM RSlab`):** Create multiple concurrent simulation worlds sharing one allocator via `World.initWithSharedSlab world_id slab_ptr` (or attach an external host buffer via `World.initWithBuffer` + `syncExternalBuffer`). A 64-byte guard prefix reserves offset `0` as the null/invalid sentinel.
- **Bevy-Style Singleton Resources:** `registerResource` / `insertResource` / `getResource` store portable resources in `RSlab` (accessible to Wasm guests and included in snapshots). Host-only singletons containing live pointers or allocators (such as `AssetServer RM`) use `registerHostResource` / `insertHostResource` / `getHostResource` in `RM` and are automatically excluded from portable snapshots.
- **Bidirectional Non-Fragmenting Relations (`RelationStore`):** Register `.exclusive` (e.g., `Parent`, `OwnedBy`) or `.many` (e.g., `DependsOn`) relations with `registerRelation`. Relations never split archetypes and support O(1) outgoing (`targetsOf` / `targetOf`) and incoming (`sourcesOf`) queries.
- **Archetype-Cached Hierarchical Events (`EventBus`):** `onEvent` / `onTagEvent` register prioritized handlers (`priority_first` .. `priority_last`) owned by an `owner_id` (making mod unload a single `removeHandlersByOwner` call). `fire` caches dispatch plans per archetype and supports `.direct`, `.bubble`, and `.capture` propagation along any relation.
- **Entity & Subtree Transfer:** `transferEntity` and `transferSubtree` / `transferSubtreeWithMap` move entities and entire parent-child hierarchies cleanly between concurrent `World`s, remapping internal relation edges and matching component schemas by name.
- **Self-Describing Snapshots:** `serializeWorld` writes a binary snapshot embedding every portable component and resource's comptime `/refl`-derived `TypeSchema` (`FieldSchema` names, offsets, sizes, scalar kinds, default bytes, and `layout_hash`). `deserializeWorld` validates and restores exact matches, while `/kit/reload/deserializeWorldMigrating` migrates snapshots across struct layout changes.
- **Host Meta-World (`MetaWorld RM`):** Wraps `World RM RM` with pre-registered meta components (`ExtensionMeta`, `WindowHandle`, `SimWorldHandle`, `PermissionPolicy`, `RegisteredHook`, `LoadedPack`, `AssetRegistry`) and relations (`DependsOn`, `OwnedBy`, `OverridesHook`, `ProvidesCap`), turning extension inspection and cascading unload into standard ECS queries.
- **Boundary SDK (`KitEcs`):** `effect [/attr/abi "kit.ecs"]` exposes portable entity, component, resource, relation, and chunked query operations (`queryBegin` / `queryNext` → `ChunkDesc`). On native hosts, `runWithWorld` discharges `KitEcs` directly against a `World`; on Wasm guests, the compiler lowers `KitEcs` calls to `"kit.ecs"` Wasm imports.

---

## 4. Declarative Asset Server (`/kit/asset`)

`/kit/asset` layers a runtime `AssetServer RM` resource over Layer 1's freestanding `/asset` zero-copy `.tesspack` format:

- **Priority Shadowing Mounts:** Mount multiple sources with integer priorities (higher priority overrides lower priority, enabling base game packs + mod overrides + live dev hot-reload overrides):
  - `mountEmbeddedPack` / `mountEmbeddedPackBytes` — zero-copy `'Constant` `.tesspack` bundles (e.g. from `/comptime/embedAsset`).
  - `mountPackBytes` — owned `RM`-allocated `.tesspack` buffers read from disk or network.
  - `mountEmbeddedTyped` / `mountEmbeddedRaw` / `mountOwnedRaw` — single embedded or owned assets bound to a virtual path (`"res://..."`).
- **Typed Zero-Copy Lookups:** `getTyped T path`, `getTypedById T id`, and `getTypedByHandle T h` verify `/refl/layoutHash T` and alignment before returning an `AssetRef RM T` (`.read ()`, `.asEmbedded ()`, `.asOwned ()`), while `getBytes` / `getBytesById` return `AssetBytes RM`.
- **Atomic Hot-Reload Invalidation:** `reloadPackBytes` and `reloadOwnedRaw` swap payloads in place, bump affected per-asset `assetGeneration` counters and the global `reloadEpoch`, and emit `AssetEvent` records (`.mounted`, `.unmounted`, `.reloaded`, `.invalidated`) so renderers and gameplay systems refresh derived GPU resources cleanly.

---

## 5. Two-Tier Mod Orchestration (`/kit/mod`)

`/kit/mod` coordinates native extensions and sandboxed Wasm mods deterministically on top of Layer 1 `EnvBuilder`, Hook Chains, and `MetaWorld`.

### Pure-Tess Mod Manifests (`mod.data.tess` / `tess.mod`)

Each mod declares its metadata as a pure-Tess declarative data file (`ModManifestData`) or inline `package.tess` `.mod` table, compiled into the `.wasm` binary's `tess.mod` custom section:

```tess noplay
m = /kit/mod

m/ModManifestData{
    .id = "demo.combat"
    .version = "1.2.3"
    .entry = "src/combat.tess"
    .deps = [
        m/ModDepData{ .id = "demo.core", .version_req = "^1.0.0", .optional = false }
        m/ModDepData{ .id = "demo.audio", .version_req = ">=0.4.0, <1.0.0", .optional = true }
    ]
    .provides = ["demo.combat.api"]
    .requested_caps = ["kit.ecs", "kit.mod", "app.log"]
    .assets = ["assets/combat.tesspack"]
}
```

`SemVer` and `VersionReq` support standard comparison operators (`=`, `>`, `>=`, `<`, `<=`, `^`, `~`) and comma-separated conjunctions.

### Two-Tier Coordination (`ModOrchestrator RM`)

Every registered native extension (`registerNative`) or Wasm mod (`registerWasm`) becomes an `ExtensionMeta` entity in the Host Meta-World. Calling `startAll` executes two clean tiers:

1. **Tier 1 — Direct Typed DAG Resolution & Cross-Guest Wiring:**
   - Validates missing required dependencies, SemVer incompatibilities, duplicate providers, and dependency cycles (producing structured `OrchestratorReport` / `ModDiag` diagnostics).
   - Computes a deterministic topological load order (`dep_rank`, used directly as the primary tie-breaker in Layer 1 `HookOrder`).
   - Builds an `AbiWirePlan` routing Mod B's `effect [/attr/abi "mod_a.api"]` imports directly to Mod A's exports via `EnvBuilder` cross-guest trampolines (`ModWasmBackend` on Wasm) or direct `where` handlers (native).
2. **Tier 2 — Staged Registration for Mutual Dependencies (`declare` → `wire` → `ready`):**
   - **`.declare`:** Mods register exported components, events, asset schemas, Hook Chain points (`KitMod.defineHookPoint`), and late-bound Tier-2 services (`KitMod.publishService`).
   - **`.wire`:** Mods query optional peer mods (`KitMod.isModLoaded`, `KitMod.hasService`), attach `before`/`around`/`after` Hook Chain interceptors (`KitMod.attachHook`), and wire mutual recipes/interactions without cyclic linking.
   - **`.ready`:** Registries seal and mods finalize startup invariants before entering `.running`.
3. **Relational Unload (`unloadMod`):** Queries the Meta-World's `DependsOn` and `OwnedBy` relations to reject (or cascade-unload) dependent mods, detach every registered hook (`HookRegistry.removeOwner`), unmount owned `.tesspack` packs, drop Wasm instances, and despawn owned Meta-World entities atomically.

---

## 6. Application Lifecycle & Schedules (`/kit/app`)

`/kit/app` combines `MetaWorld RM`, `/ext/HookRegistry RM`, `AssetServer RM`, `ModOrchestrator RM`, and managed simulation worlds into a concrete realtime `App RM RSlab` (host alias `HostApp = App 'C 'C`):

| Schedule Constant | Context Type | Role |
|---|---|---|
| `schedule_startup` (`"kit.app.startup"`) | `StartupCtx` | Runs once after `ModOrchestrator.startAll` reaches `.ready` |
| `schedule_fixed_update` (`"kit.app.fixed_update"`) | `FixedStepCtx` | Fixed-timestep simulation ticks (`fixed_hz`, clamped by `max_fixed_steps` to prevent spiral-of-death) |
| `schedule_frame_update` (`"kit.app.frame_update"`) | `FrameCtx` | Per-frame variable-dt input, camera, and UI update with interpolation `alpha` |
| `schedule_render` (`"kit.app.render"`) | `RenderCtx` | Frame rendering pass with viewport dimensions and interpolation `alpha` |
| `schedule_reload` (`"kit.app.reload"`) | `ReloadCtx` | Broadcast whenever an extension or asset pack reloads (`owner_id`, `generation`) |
| `schedule_shutdown` (`"kit.app.shutdown"`) | `ShutdownCtx` | Clean teardown before unloading all mods in reverse topological order |

All six schedules are standard Layer 1 `HookPoint`s, so native systems (`addNativeExtension`) and Wasm mods (`addWasmMod` / `addScheduleGuest`) attach ordered `before`, `around`, and `after` interceptors onto any schedule seamlessly.

---

## 7. Unified Hot Reload & `/refl` Migration (`/kit/reload`)

`/kit/reload` delivers live state-preserving iteration across both sandboxed guest mods and native host libraries.

### `/refl` `FieldSchema` Migration (`migrate.tess`)

When a component or singleton resource struct changes between reloads or saved snapshots, `FieldMigrationPlan.build` compares old and new `/refl`-derived `TypeSchema`s field-by-field and migrates live ECS archetype columns (`migrateComponent` / `migrateComponentSchema`), resources (`migrateResource` / `migrateResourceSchema`), or serialized worlds (`deserializeWorldMigrating`):

- **Identical fields:** Direct byte copy even when fields are **reordered**.
- **Added fields:** Populated automatically from the new type's `/refl/defaults` bytes.
- **Removed fields:** Dropped cleanly without corrupting neighboring columns.
- **Lossless numeric widening (opt-in via `MigrationPolicy`):** Widens matching fields cleanly (e.g., `I16` → `I32`/`I64`, `U8` → `U32`/`U64`, `F32` → `F64`) while rejecting lossy narrowing unless explicitly permitted.

### Guest Hot Reload (`GuestReloader RM`)

Monitors watched source trees via `/fs/FsRead` + `/time/Clock` (with configurable debounce, testable deterministically via `MemoryFs` + `StepClock`):

1. Recompiles changed `.tess` mods via `GuestCompiler` (`LibTessCCompiler` in-process via `libtess` or `CliGuestCompiler` via `tess build`).
2. Validates the candidate `.wasm` binary's `tess.abi` manifest against the mod's `/ext/PolicySpec` (`validateCandidatePolicy`) before touching live state.
3. Calls `export_state` / `on_unload`, runs optional `/refl` schema migration (`ReloadMigrationHook`), swaps the Wasm instance via `GuestSwapBackend`, re-runs `declare` → `wire` → `on_reload` → `import_state`.
4. Extracts embedded inline shaders from the new `.wasm`'s `tess.shaders` (`TSSH` v1) section and compares `spv_hash` values; any changed shader triggers live `ShaderPipelineSwapper` (`HotPipeline`) replacement without recreating unchanged pipelines.
5. `DualModeExtension` lets first-party modules run as hot-reloadable Wasm guests in dev mode and link statically as trusted native extensions in release builds.

### Native Host Hot Reload (`NativeReloader RM` & `PersistentShell RM`)

For native-only host modules (such as custom Vulkan render passes or C FFI adapters):

1. A thin **`PersistentShell RM`** owns long-lived OS/hardware state (window, GPU device, swapchain, ECS storage, Meta-World) across reloads.
2. **`NativeReloader RM`** compiles changed host modules with `--emit=sharedlib` into **versioned** library paths (`buildVersionedLibPath`, avoiding OS `dlopen` path caching and Windows DLL file-locking), loads them via `DynLibLoader` (`runHostDynLibLoader` backed by `/host/dlOpen` / `dlSym` / `dlClose` / `dlError`), runs an explicit state-handoff ABI (`tess_module_export_state` → `tess_module_unload` → `tess_module_load` → `tess_module_import_state`), and unloads the prior generation cleanly.

---

## 8. Portable Graphics Contract & Trusted Plugins (`/kit/gfx`)

`/kit/gfx` defines a minimal portable GPU contract compatible with both desktop Vulkan 1.3 (e.g., Mosaic) and browser WebGPU (`examples/web-host/`):

- **`KitGfx = effect [/attr/abi "kit.gfx"]`:** Covers inline shader registration (`registerShader`, `replaceShader` for `HotPipeline` live reload, `destroyShader`), buffers (`createBuffer`, `writeBuffer`, `destroyBuffer`), 2D textures & samplers, render/compute pipelines, bind groups, render/compute passes (`beginRenderPass`..`endRenderPass`, `setPipeline`, `setBindGroup`, `setVertexBuffer`, `setIndexBuffer`, `setPushConstants`, `draw`, `drawIndexed`, `dispatch`).
- **Ergonomic Helpers:**
  - `registerShaderBlob` registers any `/gpu/ShaderBlob` (or implicitly coerced `/gpu/Shader` from an inline `shader.` block).
  - `registerEmbeddedShader` registers a `ShaderSectionEntry` decoded directly from a `.wasm`'s `tess.shaders` custom section.
  - `writeUniform` / `pushConstants` serialize typed Tess structs directly into GPU buffers or push-constant ranges.
  - `withRenderPass` / `withComputePass` guarantee balanced `endRenderPass` / `endComputePass` calls via `defer`.
- **Freestanding Testing & Hot-Swap Bridge:** `GfxRecorder RM` + `runWithGfxRecorder` records every `KitGfx` call into an inspectable command log on both native and `wasm32`, and `runRecorderShaderSwapper` connects `GuestReloader`'s `ShaderPipelineSwapper` directly to `GfxRecorder` / `KitGfx.replaceShader`.
- **Trusted Native Plugin Facade (`TrustedPluginCallbacks`):** Bundles `PluginEffects = [KitEcs, KitGfx, KitWindow, KitInput, /ctrl/Err]` so the same plugin entrypoints (`on_load`, `on_frame`, `on_render`, `on_unload`) run natively via `runPluginHost` / `makeDualModeExtension` or as a sandboxed `.wasm` guest.

---

## 9. Zero-Dep Windowing & Input (`/kit/window`)

`/kit/window` provides portable windowing and keyboard/pointer input across desktop and browser hosts:

- **Boundary Effects:** `KitWindow` (`effect [/attr/abi "kit.window"]`) and `KitInput` (`effect [/attr/abi "kit.input"]`), dischargeable in tests via freestanding `WindowState` + `runWithWindowState`.
- **Compile-Time Main-Thread Safety:** Native desktop backends (`GlfwRuntime`, `GlfwWindow`, `runGlfwWindow`) require `with [/thread/Affinity 'Main]`, preventing accidental window/event-loop calls from worker threads at compile time.
- **Zero-External-Dep Vendored GLFW 3.4:** GLFW 3.4 C sources are vendored directly in `kit/deps/glfw/` and compiled on demand into a cached static library (`kit/tess-out/lib/libglfw.a`) by `kit/build.tess` (`tess build glfw`). Because GLFW 3.4 loads X11, Wayland, Win32, Cocoa, and Vulkan dynamically at runtime (`dlopen`/`LoadLibrary`), desktop apps require no preinstalled GLFW system packages.
- **Browser `<canvas>` / DOM Helpers (`web_backend`):** `computeCanvasSurface`, `applyBrowserResize`, `domCodeToKeyCode`, and `domButtonToMouseButton` bridge browser DPR scaling and DOM `KeyboardEvent.code` / `MouseEvent.button` values directly into `WindowState` / `KitWindow` / `KitInput`.

---

## 10. Dual-Target Example: `examples/web-host/`

`kit/examples/web-host/` proves end-to-end portability by compiling a single mod (`demo_mod.tess`) containing:
- A pure-Tess `.asset.tess` configuration embedded via `/comptime/embedAsset "palette.asset.tess"`.
- An inline `.spirv32` vertex + fragment `shader.` sharing a `std140` `FrameUniforms` struct across CPU, Wasm32, SPIR-V, and WGSL.
- Portable `KitEcs`, `KitGfx`, `KitWindow`, and `KitInput` gameplay/rendering logic.
- A re-entrant `HookNext` (`"tess.hook"`) `around` hook interceptor.

The exact same source runs:
1. **Natively** as a trusted plugin inside `kit/test/gfx_contract_test.tess` via `runPluginHost`.
2. **In the browser (WebGPU)** as a single `demo_mod.wasm` binary loaded by `tess-runtime.mjs` `EnvBuilder`, extracting `tess.abi` and `tess.shaders`, translating SPIR-V 1.6 → WGSL in-browser via `naga.wasm`, and executing live WebGPU rendering and interactive input.

```sh
(cd kit && ../tess/tess-out/bin/tess build web-host --stdlib-root ../tess/std)
(cd kit && ../tess/tess-out/bin/tess build test-web-host --stdlib-root ../tess/std)
node kit/examples/web-host/serve.mjs
```
