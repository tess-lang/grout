# Tess Kit Documentation

Official documentation for **`kit`**, the first-party portable Layer 2 App Kit for the Tess programming language (`https://github.com/tess-lang/kit`).

## Documents

- **[Architecture & Developer Guide](guide.md)** — End-to-end walkthrough of Layer 2's architecture across native desktops and browsers (`wasm32` + WebGPU): Multi-World ECS, `AssetServer`, two-tier `ModOrchestrator`, `App` schedules, unified hot reload with `/refl` schema migration, portable `/kit/gfx`, zero-dep vendored GLFW 3.4 `/kit/window`, and dual-target extension authoring.
- **[Module & API Reference](reference.md)** — Concise reference covering every public module (`/kit/ecs`, `/kit/asset`, `/kit/mod`, `/kit/app`, `/kit/reload`, `/kit/gfx`, `/kit/window`), compiler-lowered boundary effects (`"kit.ecs"`, `"kit.mod"`, `"kit.gfx"`, `"kit.window"`, `"kit.input"`), core types and methods, and `kit/build.tess` steps.
- **[WebGPU Host Demo](../examples/web-host/README.md)** — Building, testing, and serving `examples/web-host/` to run the same `demo_mod.tess` natively and in a WebGPU browser via `tess-runtime.mjs` + `naga.wasm`.

## License

Licensed under the **zlib License** — see [LICENSE](../LICENSE).
