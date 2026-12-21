// Browser entry point mounting `demo_mod.wasm` on a live WebGPU `<canvas>`.

import { TessWebHost, HookPhase } from "./web_host.mjs";

const canvas = document.getElementById("tess-canvas");
const statusBadge = document.getElementById("status-badge");
const errorBanner = document.getElementById("error-banner");
const modTitle = document.getElementById("mod-title");
const statEntities = document.getElementById("stat-entities");
const statEnergy = document.getElementById("stat-energy");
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

async function initWebGpu(targetCanvas) {
  if (!navigator.gpu) {
    throw new Error("WebGPU (`navigator.gpu`) is not available in this browser. Open in Chrome/Edge with WebGPU enabled.");
  }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    throw new Error("No WebGPU GPU adapter found.");
  }
  const device = await adapter.requestDevice();
  device.addEventListener("uncapturederror", (e) => {
    showError(`WebGPU uncaptured error: ${e?.error?.message ?? String(e?.error)}`);
  });
  const context = targetCanvas.getContext("webgpu");
  if (!context) {
    throw new Error("Failed to acquire `webgpu` canvas context.");
  }
  const surfaceFormat = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format: surfaceFormat, alphaMode: "premultiplied" });
  return { device, context, surfaceFormat };
}

async function main() {
  try {
    const { device, context, surfaceFormat } = await initWebGpu(canvas);
    let activeMode = new URLSearchParams(location.search).get("mode") === "ui" ? "ui" : "wave";
    let host = null;
    let rafId = 0;

    async function loadMode(mode) {
      if (rafId) cancelAnimationFrame(rafId);
      if (host) {
        host.unload();
        host = null;
      }
      activeMode = mode;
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
        device,
        context,
        surfaceFormat,
        canvas,
      });

      const wasmUrl = mode === "ui" ? "./ui_demo_mod.wasm" : "./demo_mod.wasm";
      await host.loadMod(wasmUrl, { ownerId: 101, depRank: 0 });

      if (
        mode === "ui" &&
        typeof host.guest?.exports?.ui_alloc_font_buf === "function" &&
        typeof host.guest?.exports?.ui_load_ttf_font === "function"
      ) {
        try {
          const fontResp = await fetch("./ui-font.ttf");
          if (fontResp.ok) {
            const fontBytes = new Uint8Array(await fontResp.arrayBuffer());
            const ptr = host.guest.exports.ui_alloc_font_buf(fontBytes.byteLength) >>> 0;
            const mem = host.guest.defaultMemory || host.guest.exports.memory;
            if (ptr > 0 && mem) {
              new Uint8Array(mem.buffer, ptr, fontBytes.byteLength).set(fontBytes);
              host.guest.exports.ui_load_ttf_font(fontBytes.byteLength);
            }
          }
        } catch (_) {
          // Optional TrueType font unavailable; fall back to Slate's embedded default font.
        }
      }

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
        wgslCode.textContent = host.wgslByShader.get(firstShader.name) ?? "";
      }

      statusBadge.textContent = `WebGPU Live (${surfaceFormat})`;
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
