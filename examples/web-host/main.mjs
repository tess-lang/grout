// Browser entry point mounting `demo_mod.wasm` on a live WebGPU `<canvas>`.

import { TessWebHost, HookPhase } from "./web_host.mjs";

const canvas = document.getElementById("tess-canvas");
const statusBadge = document.getElementById("status-badge");
const errorBanner = document.getElementById("error-banner");
const modTitle = document.getElementById("mod-title");
const statEntities = document.getElementById("stat-entities");
const statEnergy = document.getElementById("stat-energy");
const labelEntities = document.getElementById("label-entities");
const labelEnergy = document.getElementById("label-energy");
const labelShader = document.getElementById("label-shader");
const statHash = document.getElementById("stat-hash");
const statHook = document.getElementById("stat-hook");
const capList = document.getElementById("cap-list");
const wgslCode = document.getElementById("wgsl-code");
const fpsReadout = document.getElementById("fps-readout");
const modeWaveBtn = document.getElementById("mode-wave");
const modeUiBtn = document.getElementById("mode-ui");
const hintText = document.getElementById("hint-text");

function showError(msg) {
  statusBadge.textContent = "Error";
  statusBadge.className = "badge err";
  errorBanner.textContent = msg;
  errorBanner.classList.add("visible");
}

async function initGraphics(targetCanvas, preferWebGl2) {
  if (!preferWebGl2 && navigator.gpu) {
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) {
        const device = await adapter.requestDevice();
        device.addEventListener("uncapturederror", (e) => {
          showError(`WebGPU uncaptured error: ${e?.error?.message ?? String(e?.error)}`);
        });
        const context = targetCanvas.getContext("webgpu");
        if (context) {
          const surfaceFormat = navigator.gpu.getPreferredCanvasFormat();
          context.configure({ device, format: surfaceFormat, alphaMode: "premultiplied" });
          return { backend: "webgpu", device, context, gl: null, surfaceFormat };
        }
      }
    } catch (_) {
      // Fall through cleanly to WebGL2 fallback.
    }
  }
  const gl = targetCanvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) {
    throw new Error(
      "Neither WebGPU (`navigator.gpu`) nor WebGL2 (`webgl2` context) is available in this browser.",
    );
  }
  return { backend: "webgl2", device: null, context: null, gl, surfaceFormat: "rgba8unorm" };
}

async function main() {
  try {
    const params = new URLSearchParams(location.search);
    const preferWebGl2 = params.get("backend") === "webgl2";
    const gfx = await initGraphics(canvas, preferWebGl2);
    let activeMode = params.get("mode") === "ui" ? "ui" : "wave";
    let host = null;
    let rafId = 0;

    async function loadMode(mode) {
      if (rafId) cancelAnimationFrame(rafId);
      if (host) {
        host.unload();
        host = null;
      }
      activeMode = mode;
      canvas.style.cursor = mode === "ui" ? "default" : "crosshair";
      if (labelEntities) labelEntities.textContent = mode === "ui" ? "UI Quads" : "ECS Entities";
      if (labelEnergy) labelEnergy.textContent = mode === "ui" ? "Batches / Clicks" : "Ticks / Energy";
      if (labelShader) {
        labelShader.innerHTML =
          gfx.backend === "webgl2"
            ? "Translated GLSL ES 300 (<code>tess.shaders</code> → <code>naga.wasm</code>)"
            : "Translated WGSL (<code>tess.shaders</code> → <code>naga.wasm</code>)";
      }
      if (modeWaveBtn && modeUiBtn) {
        modeWaveBtn.className = mode === "wave" ? "badge ok" : "badge";
        modeUiBtn.className = mode === "ui" ? "badge ok" : "badge";
      }
      if (hintText) {
        hintText.innerHTML =
          mode === "ui"
            ? "Interactive Slate SDF UI · Click buttons, drag slider, scroll list, type into text input"
            : "Move pointer to warp ripples · <kbd>Space</kbd> Pause / Resume · <kbd>R</kbd> Reset clock";
      }

      host = await TessWebHost.create({
        nagaUrlOrBytes: "./naga.wasm",
        backend: gfx.backend,
        device: gfx.device,
        context: gfx.context,
        gl: gfx.gl,
        surfaceFormat: gfx.surfaceFormat,
        canvas,
      });

      const wasmUrl = mode === "ui" ? "./ui_demo_mod.wasm" : "./demo_mod.wasm";
      await host.loadMod(wasmUrl, { ownerId: 101, depRank: 0 });

      if (mode === "wave") {
        host.hooks.register("demo.energy", {
          ownerId: 0,
          phase: HookPhase.BEFORE,
          depRank: -1,
          fn: (x) => x + 1,
        });
        host.hooks.register("demo.energy", {
          ownerId: 0,
          phase: HookPhase.AFTER,
          depRank: 1,
          fn: (_inp, out) => out + 3,
        });
        statHook.textContent = String(host.hooks.invoke("demo.energy", (x) => x * 2, 10));
      } else {
        statHook.textContent = "Slate SDF";
      }

      modTitle.textContent = host.window.title || "Tess Grout WebGPU Host";

      capList.innerHTML = "";
      for (const cap of host.abi?.capabilities ?? []) {
        const chip = document.createElement("span");
        chip.className = "cap-chip";
        chip.textContent = `${cap.abi_name} (${(cap.ops ?? []).length} ops)`;
        capList.appendChild(chip);
      }

      const firstShader = host.embeddedShaders[0];
      if (firstShader) {
        statHash.textContent = `0x${firstShader.spvHash.toString(16)}`;
        wgslCode.textContent =
          gfx.backend === "webgl2"
            ? (host.glslByShader.get(firstShader.name) ?? "")
            : (host.wgslByShader.get(firstShader.name) ?? "");
      }

      statusBadge.textContent =
        gfx.backend === "webgl2" ? "WebGL2 Fallback" : `WebGPU Live (${gfx.surfaceFormat})`;
      statusBadge.className = "badge ok";

      let lastTs = performance.now();
      let elapsed = 0;
      let fpsFrames = 0;
      let fpsStart = lastTs;

      function frame(ts) {
        const dt = Math.min(0.1, Math.max(0.0001, (ts - lastTs) / 1000));
        lastTs = ts;
        elapsed += dt;

        const frameRes = host.stepFrame(dt, elapsed);

        if (activeMode === "ui") {
          const batches = typeof host.guest?.exports?.ui_batch_count === "function" ? host.guest.exports.ui_batch_count() >>> 0 : 0;
          const clicks = typeof host.guest?.exports?.ui_click_count === "function" ? host.guest.exports.ui_click_count() >>> 0 : 0;
          statEntities.textContent = `${frameRes} quads`;
          statEnergy.textContent = `${batches} batches · ${clicks} clicks`;
        } else {
          const m = host.readDemoMetrics();
          if (m) {
            statEntities.textContent = String(m.entityCount);
            statEnergy.textContent = `${m.tickCount} / ${m.energy.toFixed(2)}`;
          }
        }

        fpsFrames += 1;
        if (ts - fpsStart >= 500) {
          const fps = Math.round((fpsFrames * 1000) / (ts - fpsStart));
          fpsReadout.textContent = `${fps} fps · ${host.window.fbWidth}×${host.window.fbHeight}`;
          fpsFrames = 0;
          fpsStart = ts;
        }

        if (!host.window.shouldClose) {
          rafId = requestAnimationFrame(frame);
        }
      }

      rafId = requestAnimationFrame(frame);
    }

    modeWaveBtn?.addEventListener("click", (e) => {
      e.currentTarget?.blur?.();
      loadMode("wave");
    });
    modeUiBtn?.addEventListener("click", (e) => {
      e.currentTarget?.blur?.();
      loadMode("ui");
    });
    await loadMode(activeMode);
  } catch (err) {
    showError(err?.stack || err?.message || String(err));
  }
}

main();
