# Tess Kit API Reference

Concise module-by-module API reference for **`kit`** (`v0.1.0`), imported via `/kit/*` when `kit` is declared in `package.tess`.

---

## Boundary Effects Summary

Every cross-boundary Layer 2 capability is declared as an `effect [/attr/abi "..."]` so guest `.wasm` modules emit typed imports + Schema v2 `tess.abi` capability requirements while native hosts discharge them via zero-cost `where` handlers.

| Effect | ABI Namespace | Module | Native Handler |
|---|---|---|---|
| `KitEcs` | `"kit.ecs"` | `/kit/ecs` | `runWithWorld` |
| `KitMod` | `"kit.mod"` | `/kit/mod` | `ModOrchestrator` phase runner |
| `KitGfx` | `"kit.gfx"` | `/kit/gfx` | `runWithGfxRecorder` / engine Vulkan or WebGPU backend |
| `KitWindow` | `"kit.window"` | `/kit/window` | `runWithWindowState`, `runWindowOnMainThread`, `runGlfwWindow` |
| `KitInput` | `"kit.input"` | `/kit/window` | `runWithWindowState`, `runWindowOnMainThread`, `runGlfwWindow` |

*(Layer 1's re-entrant `HookNext` uses `"tess.hook"` from `/ext`.)*

---

## `/kit/ecs` — Multi-World Archetypal SoA ECS

Root facade: [`src/ecs.tess`](../src/ecs.tess).

### Core Identity & Descriptor Types

| Type | Description |
|---|---|
| `EntityId` | Generation-checked 64-bit entity handle (`index` + `generation`, `0` = invalid) |
| `WorldId` | 32-bit simulation world identifier (`0` reserved, `1` = Meta-World, `>= 2` = Simulation Worlds) |
| `ComponentId`, `ResourceId`, `EventId`, `RelationId`, `ArchetypeId` | Typed 32-bit registry handles |
| `Component T`, `Resource T`, `Event E` | Phantom-typed handles carrying compile-time payload type `T` / `E` |
| `Relation`, `RelationKind` | Named entity-to-entity relation handle (`.exclusive` or `.many`) |
| `Priority` | Handler ordering (`priority_first`, `priority_early`, `priority_normal`, `priority_late`, `priority_last`) |
| `Propagation`, `PropagationKind` | Hierarchical event routing (`.direct`, `.bubble rel`, `.capture rel`) |
| `EventResult` | Handler return value (`.continue`, `.stop`, `.consume`) |
| `TypeSchema RM`, `FieldSchema`, `ScalarKind` | Comptime `/refl`-derived runtime layout & default-bytes metadata |
| `SlabAllocator RM RSlab` | Offset-addressed linear slab allocator (64-byte `guard_prefix_bytes`, shared across multiple concurrent worlds) |

### `World RM RSlab`

| Group | Key Methods / Functions |
|---|---|
| **Lifecycle** | `init`, `initWithId`, `initWithCapacity`, `initWithBuffer`, `initWithSharedSlab`, `deinit`, `worldId`, `slabPtr`, `slabBase`, `syncExternalBuffer` |
| **Registration** | `registerComponent`, `registerComponentWithDefault`, `registerHostComponent`, `registerComponentRaw`, `registerResource`, `registerResourceWithDefault`, `registerHostResource`, `registerResourceRaw`, `registerEvent`, `registerHostEvent`, `registerEventRaw`, `registerRelation`, `componentSchema`, `resourceSchema` |
| **Entities & Commands** | `spawn`, `despawn`, `add`, `addTag`, `remove`, `addRaw`, `removeRaw`, `link`, `unlink`, `unlinkAll`, `flush`, `isAlive`, `entityCount` |
| **Direct Access** | `get`, `has`, `getCompOffset`, `hasCompId`, `readCompRaw`, `writeCompRaw` |
| **Resources** | `insertResource`, `insertResourceRaw`, `insertHostResource`, `getResource`, `getHostResource`, `readResourceRaw`, `getResourceOffset`, `hasResource`, `hasResourceId`, `removeResource`, `removeResourceId`, `resourceCount` |
| **Relations** | `targetsOf`, `targetOf`, `sourcesOf`, `hasEdge` |
| **Events** | `onEvent`, `onTagEvent`, `onEventRaw`, `onEventRawOwned`, `removeHandlersByOwner`, `fire`, `fireRaw` |
| **Queries** | `QueryFilter` (`.none`, `.with`, `.without`), `queryFiltered`, `query1`..`query4`, `query1Filtered`..`query4Filtered` |
| **Transfer & Snapshots** | `transferEntity`, `transferSubtree`, `transferSubtreeWithMap`, `serializeWorld`, `deserializeWorld`, `inspectSnapshotHeader` |

### Host Meta-World (`MetaWorld RM` / `HostMetaWorld`)

- **Components:** `ExtensionMeta` (`ExtensionKind`, `ExtensionState`), `WindowHandle`, `SimWorldHandle`, `PermissionPolicy`, `RegisteredHook`, `LoadedPack`, `AssetRegistry`.
- **Relations:** `DependsOn`, `OwnedBy`, `OverridesHook`, `ProvidesCap` (accessible via `MetaHandles`).
- **Methods:** `init`, `deinit`, `worldPtr`, `flush`, `spawnExtension`, `spawnSimWorld`, `spawnWindow`, `spawnHook`, `spawnLoadedPack`, `addDependency`, `addHookOverride`, `addCapabilityProvider`, `ownedBy`, `dependentsOf`, `dependenciesOf`, `hookOverridesOf`, `capabilitiesProvidedBy`.

### `KitEcs` (`effect [/attr/abi "kit.ecs"]`)

Operations: `activeWorld`, `registerComponent`, `registerResource`, `registerEvent`, `registerRelation`, `spawn`, `despawn`, `addRaw`, `removeRaw`, `readRaw`, `writeRaw`, `hasComp`, `getCompOffset`, `insertResourceRaw`, `readResourceRaw`, `removeResourceRaw`, `hasResource`, `getResourceOffset`, `link`, `unlink`, `unlinkAll`, `targetOf`, `hasEdge`, `flush`, `isAlive`, `entityCount`, `queryBegin` (`QuerySpec`), `queryNext` (`ChunkDesc`). Discharged natively by `runWithWorld`.

---

## `/kit/asset` — Declarative Asset Server

Root facade: [`src/asset.tess`](../src/asset.tess).

| Type | Description |
|---|---|
| `AssetServer RM` | Singleton host resource managing prioritized `.tesspack` and raw/typed mounts (`DefaultAssetServer = AssetServer 'C`) |
| `MountId`, `MountKind`, `MountInfo` | Handle and metadata for mounted packs and single-asset overrides |
| `AssetRef RM T` | Zero-copy typed lookup handle (`.read ()`, `.isEmbedded ()`, `.asEmbedded ()`, `.asOwned ()`) |
| `AssetBytes RM` | Zero-copy raw byte lookup handle (`.len ()`, `.isEmpty ()`, `.eql`, `.contains`, `.copyTo`) |
| `AssetEvent`, `AssetEventKind` | Change log records (`.mounted`, `.unmounted`, `.reloaded`, `.invalidated`) |

### `AssetServer RM` Methods

- **Lifecycle:** `init`, `deinit`, `activeMountCount`, `totalEntryCount`, `mountInfo`
- **Mounting:** `mountEmbeddedPack`, `mountEmbeddedPackBytes`, `mountPackBytes`, `mountEmbeddedTyped`, `mountEmbeddedRaw`, `mountOwnedRaw`, `unmount`
- **Lookups:** `contains`, `containsId`, `getBytes`, `getBytesById`, `getTyped`, `getTypedById`, `getTypedByHandle`
- **Hot Reload & Events:** `reloadPackBytes`, `reloadOwnedRaw`, `invalidateId`, `invalidatePath`, `invalidateMount`, `assetGeneration`, `pathGeneration`, `reloadEpoch`, `eventsSlice`, `clearEvents`

---

## `/kit/mod` — Two-Tier Mod Orchestrator

Root facade: [`src/mod.tess`](../src/mod.tess).

### Manifest & SemVer Types

| Type / Function | Description |
|---|---|
| `ModManifestData`, `ModDepData` | Pure-Tess declarative schema for `mod.data.tess` / `package.tess` `.mod` |
| `ModManifest RM`, `ModDep RM` | Parsed runtime manifest (`parseJson`, `parseFromWasm`, `toJson`) |
| `readModSection` | Extracts raw `tess.mod` JSON custom section from `.wasm` bytes |
| `SemVer` | Semantic version (`major`, `minor`, `patch`; `parse`, `cmp`, `eql`) |
| `VersionReq`, `VersionClause`, `VersionReqOp` | SemVer requirement parser & matcher (`=`, `>`, `>=`, `<`, `<=`, `^`, `~`, comma-separated clauses) |

### `ModOrchestrator RM` & `KitMod`

| Type / Effect | Description |
|---|---|
| `ModHandle`, `ModPhase` | Loaded mod handle and lifecycle phase (`.declared`, `.wired`, `.ready`, `.running`) |
| `NativeExtensionDesc RM`, `WasmModDesc RM` | Registration descriptors (`manifest`, phase callbacks / `.wasm` bytes, capability `PolicySpec`) |
| `OrchestratorReport RM`, `ModDiag`, `ModDiagKind` | Structured Tier-1/Tier-2 startup diagnostics (missing dep, version mismatch, cycle, duplicate provider, capability denied) |
| `AbiWirePlan RM`, `CrossGuestRoute RM` | Resolved Tier-1 cross-guest `effect [/attr/abi]` import-to-export routing plan |
| `ModWasmBackend` | Host effect bridging Wasmtime or browser instantiation (`runNativeOnly` for native-only hosts) |
| `KitMod` (`effect [/attr/abi "kit.mod"]`) | `currentPhase`, `isModLoaded`, `defineHookPoint`, `attachHook`, `publishService`, `hasService`, `callServiceI32` |
| `ModOrchestrator RM` | `init`, `deinit`, `registerNative`, `registerWasm`, `startAll`, `unloadMod`, `summary`, `wirePlan`, `hostRefs` |

---

## `/kit/app` — Realtime Application Lifecycle

Root facade: [`src/app.tess`](../src/app.tess).

| Type / Constant | Description |
|---|---|
| `App RM RSlab` / `HostApp` | Unified host container owning `MetaWorld`, `HookRegistry`, `AssetServer`, `ModOrchestrator`, and managed `SimWorld`s (`HostApp = App 'C 'C`) |
| `ScheduleKind`, `AppSchedules` | Typed handles to the 6 standard schedules (`schedule_startup`, `schedule_fixed_update`, `schedule_frame_update`, `schedule_render`, `schedule_reload`, `schedule_shutdown`) |
| `StartupCtx`, `FixedStepCtx`, `FrameCtx`, `RenderCtx`, `ReloadCtx`, `ShutdownCtx` | Schedule hook payloads |

### `App RM RSlab` Methods

- **Setup:** `init fixed_hz`, `deinit`, `setViewport`, `setMaxFixedSteps`, `createSimWorld`, `simWorldPtr`
- **Subsystem Access:** `hostRefs`, `metaPtr`, `hooksPtr`, `assetsPtr`, `orchestratorPtr`, `schedules`, `tickCount`, `frameCount`
- **Extensions:** `addNativeExtension`, `addWasmMod`, `addScheduleGuest`, `unloadMod` / `unloadModWithBackend`
- **Execution:** `startup` / `startupWithBackend`, `stepFrame` / `stepFrameWithDispatch`, `runFixedUpdateWithDispatch`, `runFrameUpdateWithDispatch`, `runRenderWithDispatch`, `triggerReload` / `triggerReloadWithDispatch`, `shutdown` / `shutdownWithBackend`

---

## `/kit/reload` — Unified Hot Reload & `/refl` Migration

Root facade: [`src/reload.tess`](../src/reload.tess).

### `/refl` Schema Migration

| Type / Function | Description |
|---|---|
| `MigrationPolicy` | Controls lossless widening, strictness, and unknown-field handling |
| `FieldMigrationPlan RM`, `FieldMigrationStep`, `FieldMigrationOp` | Compiled per-field copy/widen/default plan between two `TypeSchema`s |
| `MigrationReport RM`, `MigrationStatus` | Summary of migrated entities, added/removed/reordered/widened fields |
| `migrateComponent` / `migrateComponentSchema` | Migrates all live archetype columns for a component in place |
| `migrateResource` / `migrateResourceSchema` | Migrates a live singleton resource in place |
| `deserializeWorldMigrating` | Deserializes a snapshot while automatically migrating changed component and resource schemas |

### Guest Hot Reload (`GuestReloader RM`)

- **Effects & Backends:** `GuestCompiler` (`LibTessCCompiler`, `CliGuestCompiler`), `GuestSwapBackend`, `ReloadMigrationHook` (`runNoopMigrationHook`), `ShaderPipelineSwapper` (`runNoopShaderSwapper`).
- **Types:** `CompiledWasm RM`, `GuestReloaderConfig`, `GuestReloadOutcome`, `GuestReloadEvent RM`, `GuestWatchStats`, `DualModeExtension RM`.
- **Functions & Methods:** `validateCandidatePolicy`, `GuestReloader.init`, `deinit`, `watchMod`, `seedShadersFromWasm`, `unwatchMod`, `registerDualMode`, `reloadModNow`, `poll`, `watchStats`, `lastError`.

### Native Shared-Library Hot Reload (`NativeReloader RM`)

- **Persistent Shell:** `PersistentShell RM` (`init`, `deinit`, `callbackShellPtr`) holding long-lived OS/GPU/ECS state across reloads.
- **Effects & Backends:** `DynLibLoader` (`runHostDynLibLoader` via `/host/dlOpen` / `dlSym` / `dlClose` / `dlError`), `SharedLibCompiler` (`CliSharedLibCompiler` invoking `tess build --emit=sharedlib`).
- **Helpers & Types:** `native_module_abi_version`, `sharedLibExtension`, `buildVersionedLibPath`, `NativeSymbolNames`, `NativeReloaderConfig`, `NativeModuleDesc RM`, `NativeReloadOutcome`, `NativeReloadEvent RM`, `NativeModuleStats`, `NativeReloader RM`.

---

## `/kit/gfx` — Portable Graphics Contract & Trusted Plugins

Root facade: [`src/gfx.tess`](../src/gfx.tess).

| Category | Exports |
|---|---|
| **Handles** | `ShaderHandle`, `BufferHandle`, `TextureHandle`, `SamplerHandle`, `PipelineHandle`, `BindGroupHandle` |
| **Descriptors & Enums** | `TextureFormat`, `buf_usage_*`, `tex_usage_*`, `FilterMode`, `AddressMode`, `PrimitiveTopology`, `BlendMode`, `CullMode`, `LoadOp`, `StoreOp`, `BindResourceKind`, `BufferDesc`, `TextureDesc`, `SamplerDesc`, `RenderPipelineDesc`, `ComputePipelineDesc`, `BindEntry`, `RenderPassDesc` |
| **Boundary Effect** | `KitGfx` (`effect [/attr/abi "kit.gfx"]`): `registerShader`, `replaceShader`, `destroyShader`, `createBuffer`, `writeBuffer`, `destroyBuffer`, `createTexture`, `writeTexture`, `destroyTexture`, `createSampler`, `destroySampler`, `createRenderPipeline`, `createComputePipeline`, `destroyPipeline`, `createBindGroup`, `destroyBindGroup`, `beginRenderPass`, `endRenderPass`, `beginComputePass`, `endComputePass`, `setPipeline`, `setBindGroup`, `setVertexBuffer`, `setIndexBuffer`, `setPushConstants`, `draw`, `drawIndexed`, `dispatch` |
| **Helpers** | `registerShaderBlob`, `registerEmbeddedShader`, `writeUniform`, `pushConstants`, `withRenderPass`, `withComputePass` |
| **Recorder & Hot-Swap** | `GfxRecorder RM`, `RecordedShader`, `RecordedBuffer`, `RecordedPipeline`, `RecordedCommand`, `RecordedCommandKind`, `runWithGfxRecorder`, `runRecorderShaderSwapper` |
| **Trusted Plugins** | `PluginEffects`, `PluginRuntimeMode`, `PluginLifecycleFn`, `PluginFrameFn`, `PluginRenderFn`, `TrustedPluginCallbacks`, `TrustedHostContext RM RSlab`, `makeHostContext`, `runPluginHost`, `invokeTrustedLoad`, `invokeTrustedFrame`, `invokeTrustedRender`, `invokeTrustedUnload`, `makeDualModeExtension` |

---

## `/kit/window` — Vendored GLFW 3.4 & Browser Canvas Windowing

Root facade: [`src/window.tess`](../src/window.tess).

| Category | Exports |
|---|---|
| **Types & Constants** | `WindowId`, `KeyCode` (`key_a`..`key_z`, `key_0`..`key_9`, `key_space`, `key_escape`, `key_enter`, `key_tab`, `key_up`/`down`/`left`/`right`, `key_shift`/`ctrl`/`alt`), `MouseButton` (`mouse_left`/`right`/`middle`), `WindowPlatform`, `WindowFlags`, `WindowStrings`, `WindowConfig`, `InputState`, `WindowState` |
| **Boundary Effects** | `KitWindow` (`"kit.window"`: `width`, `height`, `framebufferWidth`, `framebufferHeight`, `contentScale`, `shouldClose`, `requestClose`, `setTitle`, `pollEvents`), `KitInput` (`"kit.input"`: `isKeyDown`, `isKeyPressed`, `mouseX`, `mouseY`, `isMouseDown`, `scrollY`) |
| **Helpers & Handlers** | `windowSize`, `framebufferSize`, `mousePos`, `isKeyDown`, `isKeyPressed`, `isMouseDown`, `scrollY`, `runWithWindowState`, `runWindowOnMainThread` (`with [/thread/Affinity 'Main]`) |
| **Native GLFW 3.4 Backend** | `GlfwVersion`, `GlfwRuntime`, `GlfwWindow`, `runGlfwWindow` (all `with [/thread/Affinity 'Main]`, backed by vendored `kit/deps/glfw/`) |
| **Browser Backend Helpers** | `WebCanvasConfig`, `BrowserSurfaceInfo`, `computeCanvasSurface`, `applyBrowserResize`, `domCodeToKeyCode`, `domButtonToMouseButton` |

---

## `kit/build.tess` CLI Steps

Run from `kit/` via `tess build <step> --stdlib-root ../tess/std`:

| Step | Purpose |
|---|---|
| `default` / `test` | Run the complete `kit` verification suite (native, wasm32, `.so` reload, GLFW 3.4, and WebGPU host smoke) |
| `test-native` | Run freestanding `kit/test/*_test.tess` suite on native target |
| `test-wasm` | Run freestanding `kit/test/*_test.tess` suite on `wasm32` target (Wasmtime) |
| `test-native-so` | Run native `--emit=sharedlib` `.so` hot-reload integration test |
| `glfw` | Build vendored GLFW 3.4 static library (`kit/tess-out/lib/libglfw.a`) |
| `test-glfw` | Compile and run native vendored GLFW 3.4 smoke test |
| `web-host` | Compile `examples/web-host/demo_mod.tess` to `.wasm` and stage WebGPU host assets |
| `test-web-host` | Run WebGPU host smoke suite (`tess.abi`, `tess.shaders` → `naga.wasm` WGSL, `EnvBuilder`, Hook Chains) |
| `check` | Typecheck and lower `kit/src/lib.tess` for both `native` and `wasm32` |
| `fmt-check` | Verify canonical Tess formatting across `kit/src`, `kit/test`, `kit/examples`, `build.tess`, and `package.tess` |
