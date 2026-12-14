# `kit` — Portable Layer 2 App Kit for Tess

First-party portable Layer 2 workspace package built on Tess Core (`tess/std`).
Designed for native desktop (`x86_64` / `aarch64`) and browser (`wasm32`) hosts alike.

## Module Map

Import `kit` from another package via `package.tess`:

```tess
{
    .name = "my_app"
    .src = "src"
    .entry = "src/main.tess"
    .deps = {
        .kit = "../kit"
    }
}
```

| Module | Status | Role |
| --- | --- | --- |
| `/kit/ecs` | Implemented (M5) | Multi-World archetypal SoA ECS (`World RM RSlab`), shared `SlabAllocator`, comptime `/refl` `TypeSchema`/`FieldSchema`, `Resource` singletons, entity/subtree transfer, self-describing world snapshots, Host `MetaWorld`, and `effect [/attr/abi "kit.ecs"]`. |
| `/kit/asset` | Implemented (M5) | Layer 2 `AssetServer RM` resource mounting `.tesspack` bundles & embedded blobs, resolving `res://` handles with priority shadowing, and atomic hot-reload invalidation. |
| `/kit/mod` | Implemented (M6) | Pure-Tess `ModManifest` (`mod.data.tess` / `tess.mod`), SemVer constraints, two-tier `ModOrchestrator` (Tier-1 DAG + cross-mod ABI wiring, Tier-2 `declare` -> `wire` -> `ready`), and relational `OwnedBy`/`DependsOn` unload. |
| `/kit/app` | Implemented (M6) | Concrete realtime `App RM RSlab` with six Hook Chain schedules (`startup`, `fixed_update`, `frame_update`, `render`, `reload`, `shutdown`) and unified `addNativeExtension` / `addWasmMod`. |
| `/kit/reload` | Implemented (M7) | `/refl` `FieldSchema` migration (add/remove/reorder/lossless widening across archetypes, resources, and snapshots), `GuestReloader` (`libtess`/CLI + `MemoryFs`/`StepClock` + inline shader `HotPipeline` swap + `DualModeExtension`), and versioned `--emit=sharedlib` `NativeReloader` (`dlopen`/`LoadLibraryA`) with `PersistentShell`. |
| `/kit/gfx` | Implemented (M8) | Portable `effect [/attr/abi "kit.gfx"]` inline-shader and GPU resource/pass contract across Vulkan and WebGPU, freestanding `GfxRecorder` + `ShaderPipelineSwapper` bridge, and dual native/`wasm32` `TrustedPluginCallbacks` facade. |
| `/kit/window` | Implemented (M8) | Zero-external-dep vendored GLFW 3.4 (`kit/deps/glfw/`, runtime `dlopen` loaders for X11/Wayland/Win32/Cocoa/Vulkan) with `/thread/Affinity 'Main`, `effect [/attr/abi "kit.window"]` / `"kit.input"`, and browser `<canvas>`/`DOM` backend helpers. |

## WebGPU Host Demo (`examples/web-host/`)

Run the exact same shared mod (`examples/web-host/demo_mod.tess` — ECS + inline `.spirv32` `shader.` + embedded `.asset.tess`) natively as a trusted plugin and in-browser on WebGPU via `tess-runtime.mjs` + `naga.wasm`:

```sh
# Build demo_mod.wasm and stage WebGPU host assets into kit/tess-out/web-host/
(cd kit && ../tess/tess-out/bin/tess build web-host --stdlib-root ../tess/std)

# Run native parity test + Node.js Web host smoke suite
(cd kit && ../tess/tess-out/bin/tess build test-web-host --stdlib-root ../tess/std)

# Serve locally and open http://127.0.0.1:8080/ in a WebGPU browser
node kit/examples/web-host/serve.mjs
```

## Verification Commands

```sh
# Run full default build script (native, wasm32, .so reload, vendored GLFW 3.4, and WebGPU host smoke)
(cd kit && ../tess/tess-out/bin/tess build --stdlib-root ../tess/std)

# Run freestanding unit tests directly on native and wasm32
(cd kit && ../tess/tess-out/bin/tess test --target=native --stdlib-root ../tess/std)
(cd kit && ../tess/tess-out/bin/tess test --target=wasm32 --stdlib-root ../tess/std)

# Build vendored GLFW 3.4 static library and run native GLFW smoke test
(cd kit && ../tess/tess-out/bin/tess build test-glfw --stdlib-root ../tess/std)

# Verify typecheck and canonical formatting
(cd kit && ../tess/tess-out/bin/tess build check --stdlib-root ../tess/std)
(cd kit && ../tess/tess-out/bin/tess build fmt-check --stdlib-root ../tess/std)
```
