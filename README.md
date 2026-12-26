# `grout` — Portable Layer 2 App Kit for Tess

First-party portable Layer 2 workspace package built on Tess Core (`base`).
Designed for native desktop (`x86_64` / `aarch64`) and browser (`wasm32`) hosts alike.

## Documentation

- **[Architecture & Developer Guide](https://tess-lang.dev/docs/grout/)** ([source](https://github.com/tess-lang/docs/blob/main/grout/guide.md)): Full walkthrough of Layer 2 design, Multi-World ECS, `AssetServer`, two-tier `ModOrchestrator`, `App` schedules & `GroutTime`, unified hot reload + `/refl` migration, `/grout/gfx`, `/grout/ui`, vendored GLFW 3.4 `/grout/window`, and opt-in `/grout/host`.
- **[Grout Quick Reference](https://tess-lang.dev/docs/grout/reference/)** ([source](https://github.com/tess-lang/docs/blob/main/grout/reference.md)): Concise overview of all 12 `/grout/*` modules, boundary effects (`"grout.ecs"`, `"grout.ecs.slab"`, `"grout.events"`, `"grout.time"`, `"grout.mod"`, `"grout.gfx"`, `"grout.window"`, `"grout.input"`, `"grout.audio"`, `"grout.image"`, `"grout.gltf"`), and `grout/build.tess` steps.
- **[Grout API Reference](https://tess-lang.dev/docs/grout/api/)** ([source](https://github.com/tess-lang/docs/blob/main/grout/api/index.md)): Generated item-by-item API documentation for all 12 `/grout/*` modules (`tess doc`).
- **[WebGPU Host Demo](examples/web-host/README.md)**: Running `demo_mod.tess` natively and in a WebGPU browser via `tess-runtime.mjs` + `naga.wasm`.

## Module Map

Import `grout` from another package via `package.tess`:

```tess
{
    .name = "my_app"
    .src = "src"
    .entry = "src/main.tess"
    .deps = {
        .grout = "../grout"
    }
}
```

| Module | Role |
| --- | --- |
| `/grout/ecs` | Multi-World archetypal SoA ECS (`World RM RSlab`), shared `SlabAllocator`, comptime `/refl` `TypeSchema`/`FieldSchema`, `Resource` singletons, entity/subtree transfer, self-describing world snapshots, Host `MetaWorld`, and dual-target `effect [/attr/abi "grout.ecs"]` / `"grout.ecs.slab"` / `"grout.events"` SDKs. |
| `/grout/asset` | Layer 2 `AssetServer RM` resource mounting `.tesspack` bundles & embedded blobs, resolving `res://` handles with priority shadowing, and atomic hot-reload invalidation. |
| `/grout/mod` | Pure-Tess `ModManifest` (`mod.data.tess` / `tess.mod`), SemVer constraints, two-tier `ModOrchestrator` (Tier-1 DAG + cross-mod ABI wiring, Tier-2 `declare` → `wire` → `ready`), and relational `OwnedBy`/`DependsOn` unload. |
| `/grout/app` | Concrete realtime `App RM RSlab` with six Hook Chain schedules (`startup`, `fixed_update`, `frame_update`, `render`, `reload`, `shutdown`), `FrameTime` / `"grout.time"`, and unified `addNativeExtension` / `addWasmMod`. |
| `/grout/reload` | `/refl` `FieldSchema` migration (add/remove/reorder/lossless widening across archetypes, resources, and snapshots), `GuestReloader` (`libtess`/CLI + `MemoryFs`/`StepClock` + inline shader `HotPipeline` swap + `DualModeExtension`), `AssetReloader` for live `.tesspack` hot reload, and versioned `--emit=sharedlib` `NativeReloader` (`/host/dlOpen`/`dlSym`/`dlClose`) with `PersistentShell`. |
| `/grout/gfx` | Portable `effect [/attr/abi "grout.gfx"]` inline-shader and GPU resource/pass contract across Vulkan and WebGPU, freestanding `GfxRecorder` + `ShaderPipelineSwapper` bridge, and dual native/`wasm32` `TrustedPluginCallbacks` facade. |
| `/grout/ui` | Portable inline `.spirv32` SDF UI renderer over `/grout/gfx` (WebGPU + WebGL2 + Vulkan) driving `/slate/*` immediate-mode UIs. |
| `/grout/window` | Zero-external-dep vendored GLFW 3.4 (`grout/deps/glfw/`, runtime `dlopen` loaders for X11/Wayland/Win32/Cocoa/Vulkan) with `/thread/Affinity 'Main`, `effect [/attr/abi "grout.window"]` / `"grout.input"`, and browser `<canvas>`/`DOM` backend helpers. |
| `/grout/audio` | Freestanding pure-Tess deterministic 64-voice / 16-bus stereo `F32` mixer (`AudioMixer`, `AudioEngine R`) with 3D spatialization, bus low-pass filters, soft Master limiter, pure-Tess WAV/QOA/Ogg Vorbis I codecs, lock-free SPSC `AudioCmdRing` + epoch clip retirement, `effect [/attr/abi "grout.audio"]`, vendored device-only `miniaudio` (`grout/deps/miniaudio/`), and browser `AudioWorklet` (`grout_audio_mixer.wasm`). |
| `/grout/image` | Freestanding pure-Tess image read/write, mipmap, and pluggable codec subsystem (`Image R`, `CodecRegistry R`, `ImageStore R`) with built-in BMP, PNG (incl. Adam7 + 16-bit via `/compress`), JPEG (baseline + progressive), and KTX2 (multi-mip, cubemaps, arrays, BCn/ETC2/ASTC passthrough, Zlib supercompression), sRGB/alpha-aware CPU mipmap generation, `/grout/gfx` `writeTextureMip` upload helpers, `effect [/attr/abi "grout.image"]`, and browser/Node `grout_image_host.wasm`. |
| `/grout/gltf` | Freestanding pure-Tess glTF 2.0 & GLB v2 reader, validator, accessor decoder (interleaved, normalized, sparse), geometry processor (triangulation, normal/tangent synthesis, morph targets, CPU skinning), scene/camera/skin/keyframe animation evaluator (`STEP`/`LINEAR`/`CUBICSPLINE`), `.glb`/`.gltf` writer (`GltfBuilder R`), `/grout/image` & `/grout/ecs` bridges, generational `GltfStore R`, portable `.spirv32` PBR `gltf_pbr_shader`, `effect [/attr/abi "grout.gltf"]`, and browser/Node `grout_gltf_host.wasm`. |
| `/grout/host` | Opt-in native Wasmtime + `/tess/embed` host adapter (`WasmHost`, `NativeHostRunner`, `EmbedCompiler`, `configureGroutEnv`, `ExtraEnvConfigFn`) excluded from freestanding `/grout` so `wasm32` mods and browser hosts stay zero-dependency. |

## WebGPU & WebGL2 Host Demos (`examples/web-host/`)

Run the exact same shared mods (`demo_mod.tess`, `ui_demo_mod.tess`, `image_demo_mod.tess`, and 3D PBR/skinned `gltf_demo_mod.tess`) natively as trusted plugins and in-browser on WebGPU or WebGL2 via `tess-runtime.mjs` + `naga.wasm`:

```sh
# Build demo_mod.wasm and stage WebGPU host assets into grout/tess-out/web-host/
(cd grout && ../tess/tess-out/bin/tess build web-host --stdlib-root ../base)

# Run native parity test + Node.js Web host smoke suite
(cd grout && ../tess/tess-out/bin/tess build test-web-host --stdlib-root ../base)

# Serve locally and open http://127.0.0.1:8080/ in a WebGPU browser
node grout/examples/web-host/serve.mjs
```

## Verification Commands

```sh
# Run full default build script (native, wasm32, .so reload, vendored GLFW 3.4, and WebGPU host smoke)
(cd grout && ../tess/tess-out/bin/tess build --stdlib-root ../base)

# Run freestanding unit tests directly on native and wasm32
(cd grout && ../tess/tess-out/bin/tess test --target=native --stdlib-root ../base)
(cd grout && ../tess/tess-out/bin/tess test --target=wasm32 --stdlib-root ../base)

# Build vendored GLFW 3.4 static library and run native GLFW smoke test
(cd grout && ../tess/tess-out/bin/tess build test-glfw --stdlib-root ../base)

# Build vendored device-only miniaudio static library and run native audio smoke test
(cd grout && ../tess/tess-out/bin/tess build test-audio --stdlib-root ../base)

# Verify typecheck and canonical formatting
(cd grout && ../tess/tess-out/bin/tess build check --stdlib-root ../base)
(cd grout && ../tess/tess-out/bin/tess build fmt-check --stdlib-root ../base)
```
