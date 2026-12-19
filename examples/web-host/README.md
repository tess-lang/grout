# Tess Grout WebGPU Host Demo

Demonstrates the exact same Layer 2 Tess mod ([demo_mod.tess](demo_mod.tess))—containing `/grout/ecs` simulation logic, an inline `.spirv32` `shader.`, and an embedded `.asset.tess` palette—running both:

1. **In-browser on WebGPU** as a single compiled `demo_mod.wasm` loaded via `tess-runtime.mjs` (`EnvBuilder` + `HookRegistry`) and `naga.wasm` (SPIR-V 1.6 → WGSL).
2. **Natively as a trusted plugin** via zero-overhead `where` handlers (`grout/src/gfx/trusted_plugin.tess`).

## Build & Run

```sh
# From repository root: compile demo_mod.wasm and stage web-host assets into grout/tess-out/web-host/
(cd grout && ../tess/tess-out/bin/tess build web-host --stdlib-root ../tess/std)

# Run headless Node.js smoke tests (tess.abi + tess.shaders -> naga-wasm WGSL + EnvBuilder + Hook Chains)
(cd grout && ../tess/tess-out/bin/tess build test-web-host --stdlib-root ../tess/std)

# Serve locally and open in a WebGPU browser (Chrome / Edge)
node grout/examples/web-host/serve.mjs
```

Then open `http://127.0.0.1:8080/` in a WebGPU-capable browser.
