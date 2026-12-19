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
    const host = await TessWebHost.create({
      nagaUrlOrBytes: "./naga.wasm",
      device,
      context,
      surfaceFormat,
      canvas,
    });

    await host.loadMod("./demo_mod.wasm", { ownerId: 101, depRank: 0 });

    // Attach host-side `before` and `after` interceptors alongside the Wasm `around` hook.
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
    const hookVal = host.hooks.invoke("demo.energy", (x) => x * 2, 10);

    modTitle.textContent = host.window.title || "Tess Grout WebGPU Host";
    statHook.textContent = String(hookVal);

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

      host.stepFrame(dt, elapsed);

      const m = host.readDemoMetrics();
      if (m) {
        statEntities.textContent = String(m.entityCount);
        statEnergy.textContent = `${m.tickCount} / ${m.energy.toFixed(2)}`;
      }

      fpsFrames += 1;
      if (ts - fpsStart >= 500) {
        const fps = Math.round((fpsFrames * 1000) / (ts - fpsStart));
        fpsReadout.textContent = `${fps} fps · ${host.window.fbWidth}×${host.window.fbHeight}`;
        fpsFrames = 0;
        fpsStart = ts;
      }

      if (!host.window.shouldClose) {
        requestAnimationFrame(frame);
      }
    }

    requestAnimationFrame(frame);
  } catch (err) {
    showError(err?.stack || err?.message || String(err));
  }
}

main();
