# Tess Grout WebGPU Host Demo

Demonstrates portable Layer 2 Tess mods—[demo_mod.tess](demo_mod.tess) (ECS wave simulation + inline `.spirv32` shader + embedded `.asset.tess` palette) and [ui_demo_mod.tess](ui_demo_mod.tess) (Slate SDF UI over `/grout/ui` + `/grout/window` + `/grout/gfx`)—running both:

1. **In-browser on WebGPU** as standalone compiled `.wasm` modules loaded via `tess-runtime.mjs` (`EnvBuilder` + `HookRegistry`) and `naga.wasm` (SPIR-V 1.6 → WGSL).
2. **Natively as trusted plugins** via zero-overhead `where` handlers (`grout/src/gfx/trusted_plugin.tess`).

## Build & Run

```sh
# From repository root: compile demo_mod.wasm + ui_demo_mod.wasm and stage assets into grout/tess-out/web-host/
(cd grout && tess build web-host)

# Run headless Node.js smoke tests (native parity + tess.abi + tess.shaders -> naga-wasm WGSL)
(cd grout && tess build test-web-host)

# Serve locally with pure-Tess HTTP/1.1 + WebSocket server and open in a WebGPU browser
(cd grout && ./tess-out/bin/grout-web-serve --port 8080)
# Or run directly: (cd grout && tess run examples/web-host/serve.tess)
```

Endpoints exposed by [serve.tess](serve.tess):
- `GET /` — Wave, Slate UI, Audio, Image, glTF, and Networking (`"grout.net"`) demos
- `GET /api/ping` — JSON health check (`{"ok":true,"server":"tess-http"}`)
- `WS /ws/echo` — RFC 6455 WebSocket text/binary echo endpoint

Then open `http://127.0.0.1:8080/` (Wave demo) or `http://127.0.0.1:8080/?mode=ui` (Slate SDF UI demo) in a WebGPU-capable browser.

## Linux Chrome Hardware WebGPU Flags

On Linux (especially X11), Chrome may fall back to software WebGPU (SwiftShader) unless hardware Vulkan WebGPU is explicitly enabled:

```sh
google-chrome --enable-unsafe-webgpu --enable-features=Vulkan,VulkanFromANGLE --use-angle=vulkan --ignore-gpu-blocklist --ozone-platform=x11
```
