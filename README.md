# `kit` — Portable Layer 2 App Kit for Tess

First-party portable Layer 2 workspace package built on Tess Core (`tess/std`).
Designed for native desktop (`x86_64` / `aarch64`) and browser (`wasm32`) hosts alike.

## Documentation

- **[Architecture & Developer Guide](https://tess-lang.dev/docs/kit/)** ([source](https://github.com/tess-lang/docs/blob/main/kit/guide.md)) — Full walkthrough of Layer 2 design, Multi-World ECS, `AssetServer`, two-tier `ModOrchestrator`, `App` schedules & `KitTime`, unified hot reload + `/refl` migration, `/kit/gfx`, vendored GLFW 3.4 `/kit/window`, and opt-in `/kit/host`.
- **[Kit Quick Reference](https://tess-lang.dev/docs/kit/reference/)** ([source](https://github.com/tess-lang/docs/blob/main/kit/reference.md)) — Concise overview of all 8 `/kit/*` modules, boundary effects (`"kit.ecs"`, `"kit.ecs.slab"`, `"kit.events"`, `"kit.time"`, `"kit.mod"`, `"kit.gfx"`, `"kit.window"`, `"kit.input"`), and `kit/build.tess` steps.
- **[Kit API Reference](https://tess-lang.dev/docs/kit/api/)** ([source](https://github.com/tess-lang/docs/blob/main/kit/api/index.md)) — Generated item-by-item API documentation for all 8 `/kit/*` modules (`tess doc`).
- **[WebGPU Host Demo](examples/web-host/README.md)** — Running `demo_mod.tess` natively and in a WebGPU browser via `tess-runtime.mjs` + `naga.wasm`.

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

| Module | Role |
| --- | --- |
| `/kit/ecs` | Multi-World archetypal SoA ECS (`World RM RSlab`), shared `SlabAllocator`, comptime `/refl` `TypeSchema`/`FieldSchema`, `Resource` singletons, entity/subtree transfer, self-describing world snapshots, Host `MetaWorld`, and dual-target `effect [/attr/abi "kit.ecs"]` / `"kit.ecs.slab"` / `"kit.events"` SDKs. |
| `/kit/asset` | Layer 2 `AssetServer RM` resource mounting `.tesspack` bundles & embedded blobs, resolving `res://` handles with priority shadowing, and atomic hot-reload invalidation. |
| `/kit/mod` | Pure-Tess `ModManifest` (`mod.data.tess` / `tess.mod`), SemVer constraints, two-tier `ModOrchestrator` (Tier-1 DAG + cross-mod ABI wiring, Tier-2 `declare` → `wire` → `ready`), and relational `OwnedBy`/`DependsOn` unload. |
| `/kit/app` | Concrete realtime `App RM RSlab` with six Hook Chain schedules (`startup`, `fixed_update`, `frame_update`, `render`, `reload`, `shutdown`), `FrameTime` / `"kit.time"`, and unified `addNativeExtension` / `addWasmMod`. |
| `/kit/reload` | `/refl` `FieldSchema` migration (add/remove/reorder/lossless widening across archetypes, resources, and snapshots), `GuestReloader` (`libtess`/CLI + `MemoryFs`/`StepClock` + inline shader `HotPipeline` swap + `DualModeExtension`), `AssetReloader` for live `.tesspack` hot reload, and versioned `--emit=sharedlib` `NativeReloader` (`/host/dlOpen`/`dlSym`/`dlClose`) with `PersistentShell`. |
| `/kit/gfx` | Portable `effect [/attr/abi "kit.gfx"]` inline-shader and GPU resource/pass contract across Vulkan and WebGPU, freestanding `GfxRecorder` + `ShaderPipelineSwapper` bridge, and dual native/`wasm32` `TrustedPluginCallbacks` facade. |
| `/kit/window` | Zero-external-dep vendored GLFW 3.4 (`kit/deps/glfw/`, runtime `dlopen` loaders for X11/Wayland/Win32/Cocoa/Vulkan) with `/thread/Affinity 'Main`, `effect [/attr/abi "kit.window"]` / `"kit.input"`, and browser `<canvas>`/`DOM` backend helpers. |
| `/kit/host` | Opt-in native Wasmtime + `/tess/embed` host adapter (`WasmHost`, `NativeHostRunner`, `EmbedCompiler`, `configureKitEnv`, `ExtraEnvConfigFn`) excluded from freestanding `/kit` so `wasm32` mods and browser hosts stay zero-dependency. |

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
