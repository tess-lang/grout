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
const modeAudioBtn = document.getElementById("mode-audio");
const modeImageBtn = document.getElementById("mode-image");
const modeGltfBtn = document.getElementById("mode-gltf");
const hintText = document.getElementById("hint-text");
const audioStage = document.getElementById("audio-stage");
const audioRadar = document.getElementById("audio-radar");
const audChimeL = document.getElementById("aud-chime-l");
const audChimeC = document.getElementById("aud-chime-c");
const audChimeR = document.getElementById("aud-chime-r");
const audOggBtn = document.getElementById("aud-ogg");
const audOrbitBtn = document.getElementById("aud-orbit");
const audStopBtn = document.getElementById("aud-stop");
const audGainSlider = document.getElementById("aud-gain");
const audGainVal = document.getElementById("aud-gain-val");
const audLpSlider = document.getElementById("aud-lp");
const audLpVal = document.getElementById("aud-lp-val");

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
    antialias: true,
    depth: true,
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
    const modeParam = params.get("mode");
    let activeMode =
      modeParam === "ui"
        ? "ui"
        : modeParam === "audio"
          ? "audio"
          : modeParam === "image"
            ? "image"
            : modeParam === "gltf"
              ? "gltf"
              : "wave";
    let host = null;
    let rafId = 0;
    let orbitActive = false;
    let orbitAngle = 0;
    let orbitPos = { x: 3.5, z: -2.0 };
    let draggingRadar = false;

    function unlockAudio() {
      if (host?.audio?.audioCtx && host.audio.audioCtx.state === "suspended") {
        host.audio.audioCtx.resume().catch(() => {});
      }
    }

    function drawAudioRadar() {
      if (!audioRadar) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = audioRadar.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width * dpr));
      const h = Math.max(1, Math.round(rect.height * dpr));
      if (audioRadar.width !== w || audioRadar.height !== h) {
        audioRadar.width = w;
        audioRadar.height = h;
      }
      const ctx = audioRadar.getContext("2d");
      if (!ctx) return;
      ctx.save();
      ctx.scale(dpr, dpr);
      const cw = rect.width;
      const ch = rect.height;
      const cx = cw * 0.5;
      const cy = ch * 0.5;
      const scale = Math.min(cw, ch) * 0.055;

      ctx.fillStyle = "#040811";
      ctx.fillRect(0, 0, cw, ch);

      // Distance rings & axes.
      ctx.strokeStyle = "#162542";
      ctx.lineWidth = 1;
      for (const r of [2, 4, 6, 8]) {
        ctx.beginPath();
        ctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.moveTo(cx, 12);
      ctx.lineTo(cx, ch - 12);
      ctx.moveTo(12, cy);
      ctx.lineTo(cw - 12, cy);
      ctx.stroke();

      ctx.fillStyle = "#64748b";
      ctx.font = "11px ui-monospace, monospace";
      ctx.fillText("L (-X)", 14, cy - 6);
      ctx.fillText("R (+X)", cw - 56, cy - 6);
      ctx.fillText("Front (-Z)", cx + 6, 20);

      // Listener triangle at origin facing -Z (up).
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.moveTo(cx, cy - 11);
      ctx.lineTo(cx - 8, cy + 8);
      ctx.lineTo(cx + 8, cy + 8);
      ctx.closePath();
      ctx.fill();

      // 3D QOA emitter dot.
      const ex = cx + orbitPos.x * scale;
      const ey = cy + orbitPos.z * scale;
      ctx.strokeStyle = orbitActive ? "rgba(52, 211, 153, 0.4)" : "rgba(148, 163, 184, 0.25)";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      ctx.fillStyle = orbitActive ? "#34d399" : "#94a3b8";
      ctx.beginPath();
      ctx.arc(ex, ey, orbitActive ? 9 : 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e2e8f0";
      ctx.fillText(`QOA (${orbitPos.x.toFixed(1)}, ${orbitPos.z.toFixed(1)})`, ex + 12, ey + 4);
      ctx.restore();
    }

    function updateRadarFromEvent(ev) {
      if (!audioRadar) return;
      const rect = audioRadar.getBoundingClientRect();
      const cx = rect.width * 0.5;
      const cy = rect.height * 0.5;
      const scale = Math.max(1, Math.min(rect.width, rect.height) * 0.055);
      orbitPos.x = Math.max(-8, Math.min(8, (ev.clientX - rect.left - cx) / scale));
      orbitPos.z = Math.max(-8, Math.min(8, (ev.clientY - rect.top - cy) / scale));
      if (orbitActive && typeof host?.guest?.exports?.set_orbit_pos === "function") {
        host.guest.exports.set_orbit_pos(orbitPos.x, orbitPos.z);
      }
      drawAudioRadar();
    }

    audioRadar?.addEventListener("pointerdown", (ev) => {
      draggingRadar = true;
      audioRadar.setPointerCapture?.(ev.pointerId);
      unlockAudio();
      updateRadarFromEvent(ev);
    });
    audioRadar?.addEventListener("pointermove", (ev) => {
      if (draggingRadar) updateRadarFromEvent(ev);
    });
    audioRadar?.addEventListener("pointerup", () => {
      draggingRadar = false;
    });

    audChimeL?.addEventListener("click", () => {
      unlockAudio();
      host?.guest?.exports?.trigger_chime?.(-1.0);
    });
    audChimeC?.addEventListener("click", () => {
      unlockAudio();
      host?.guest?.exports?.trigger_chime?.(0.0);
    });
    audChimeR?.addEventListener("click", () => {
      unlockAudio();
      host?.guest?.exports?.trigger_chime?.(1.0);
    });
    audOggBtn?.addEventListener("click", () => {
      unlockAudio();
      host?.guest?.exports?.trigger_ogg?.(1.0);
    });
    audOrbitBtn?.addEventListener("click", () => {
      unlockAudio();
      const on = (host?.guest?.exports?.toggle_orbit_qoa?.(orbitPos.x, orbitPos.z) >>> 0) === 1;
      orbitActive = on;
      if (audOrbitBtn) {
        audOrbitBtn.textContent = on ? "Stop 3D Orbiting QOA" : "Start 3D Orbiting QOA";
        audOrbitBtn.className = on ? "audio-btn active" : "audio-btn";
      }
      drawAudioRadar();
    });
    audStopBtn?.addEventListener("click", () => {
      unlockAudio();
      host?.guest?.exports?.stop_all_audio?.();
      orbitActive = false;
      if (audOrbitBtn) {
        audOrbitBtn.textContent = "Start 3D Orbiting QOA";
        audOrbitBtn.className = "audio-btn";
      }
      drawAudioRadar();
    });
    audGainSlider?.addEventListener("input", () => {
      const pct = Number(audGainSlider.value);
      if (audGainVal) audGainVal.textContent = `${pct}%`;
      host?.guest?.exports?.set_master_gain?.(pct / 100);
    });
    audLpSlider?.addEventListener("input", () => {
      const hz = Number(audLpSlider.value);
      if (audLpVal) audLpVal.textContent = hz >= 19500 ? "Off" : `${hz} Hz`;
      host?.guest?.exports?.set_sfx_lowpass?.(hz >= 19500 ? 0.0 : hz);
    });

    async function loadMode(mode) {
      if (rafId) cancelAnimationFrame(rafId);
      if (host) {
        host.unload();
        host = null;
      }
      activeMode = mode;
      orbitActive = false;
      if (audOrbitBtn) {
        audOrbitBtn.textContent = "Start 3D Orbiting QOA";
        audOrbitBtn.className = "audio-btn";
      }
      if (audioStage) {
        audioStage.classList.toggle("visible", mode === "audio");
      }
      canvas.style.cursor = mode === "ui" ? "default" : "crosshair";
      if (labelEntities) {
        labelEntities.textContent =
          mode === "audio"
            ? "Audio Sample Rate"
            : mode === "ui"
              ? "UI Quads"
              : mode === "image"
                ? "Active Texture"
                : mode === "gltf"
                  ? "Active glTF Model"
                  : "ECS Entities";
      }
      if (labelEnergy) {
        labelEnergy.textContent =
          mode === "audio"
            ? "Clips / Triggers"
            : mode === "ui"
              ? "Batches / Clicks"
              : mode === "image"
                ? "Mip Levels Uploaded"
                : mode === "gltf"
                  ? "Triangles / Rigs"
                  : "Ticks / Energy";
      }
      if (labelShader) {
        labelShader.innerHTML =
          mode === "audio"
            ? "Audio Engine (<code>grout_audio_mixer.wasm</code> in <code>AudioWorklet</code>)"
            : gfx.backend === "webgl2"
              ? "Translated GLSL ES 300 (<code>tess.shaders</code> → <code>naga.wasm</code>)"
              : "Translated WGSL (<code>tess.shaders</code> → <code>naga.wasm</code>)";
      }
      if (modeWaveBtn && modeUiBtn && modeAudioBtn && modeImageBtn && modeGltfBtn) {
        modeWaveBtn.className = mode === "wave" ? "badge ok" : "badge";
        modeUiBtn.className = mode === "ui" ? "badge ok" : "badge";
        modeAudioBtn.className = mode === "audio" ? "badge ok" : "badge";
        modeImageBtn.className = mode === "image" ? "badge ok" : "badge";
        modeGltfBtn.className = mode === "gltf" ? "badge ok" : "badge";
      }
      if (hintText) {
        hintText.innerHTML =
          mode === "audio"
            ? "Pure-Tess WAV, streaming QOA &amp; Ogg Vorbis in <code>AudioWorklet</code> · Drag radar to move 3D emitter"
            : mode === "ui"
              ? "Interactive Slate SDF UI · Click buttons, drag slider, scroll list, type into text input"
              : mode === "image"
                ? "Khronos KTX2 (7 rainbow mips) · PNG · Progressive JPEG · BMP via <code>grout_image_host.wasm</code> · <kbd>1</kbd>–<kbd>4</kbd> Format · <kbd>Space</kbd> Pause mip sweep"
                : mode === "gltf"
                  ? "Khronos glTF 2.0 (BoxTextured · BoxAnimated · RiggedSimple) via <code>grout_gltf_host.wasm</code> · Drag orbit · Scroll zoom · <kbd>1</kbd>–<kbd>3</kbd> Model · <kbd>Space</kbd> Pause · <kbd>R</kbd> Reset"
                  : "Move pointer to warp ripples · <kbd>Space</kbd> Pause / Resume · <kbd>R</kbd> Reset clock";
      }

      host = await TessWebHost.create({
        nagaUrlOrBytes: "./naga.wasm",
        audioMixerUrlOrBytes: "./grout_audio_mixer.wasm",
        audioWorkletUrl: "./audio_worklet.mjs",
        imageHostUrlOrBytes: "./grout_image_host.wasm",
        gltfHostUrlOrBytes: "./grout_gltf_host.wasm",
        backend: gfx.backend,
        device: gfx.device,
        context: gfx.context,
        gl: gfx.gl,
        surfaceFormat: gfx.surfaceFormat,
        canvas,
      });

      const wasmUrl =
        mode === "audio"
          ? "./audio_demo_mod.wasm"
          : mode === "ui"
            ? "./ui_demo_mod.wasm"
            : mode === "image"
              ? "./image_demo_mod.wasm"
              : mode === "gltf"
                ? "./gltf_demo_mod.wasm"
                : "./demo_mod.wasm";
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
      } else if (mode === "audio") {
        statHook.textContent = "AudioWorklet";
        statHash.textContent = "WAV · QOA · OGG";
        wgslCode.textContent = [
          "// Pure-Tess deterministic mixer running inside AudioWorklet",
          "Backend: Web Audio API AudioWorkletProcessor (no SharedArrayBuffer)",
          `Sample Rate: ${host.audio.sampleRate} Hz`,
          "Codecs: WAV (PCM16) + QOA (streaming 3D) + Ogg Vorbis I (embedded)",
          "Buses: Master (0) <- SFX (1, low-pass), Music (2), UI (3)",
          "Safety: 5ms click-free gain ramps + soft-knee Master limiter",
        ].join("\n");
        drawAudioRadar();
      } else if (mode === "image") {
        statHook.textContent = "KTX2 · PNG · JPG · BMP";
      } else if (mode === "gltf") {
        statHook.textContent = "GLB · PBR · Skinning";
      } else {
        statHook.textContent = "Slate SDF";
      }

      modTitle.textContent =
        mode === "audio" ? "Tess Grout — Pure-Tess Web Audio Demo" : host.window.title || "Tess Grout WebGPU Host";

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

        if (activeMode === "audio") {
          if (orbitActive && !draggingRadar) {
            orbitAngle += dt * 1.1;
            orbitPos.x = Math.cos(orbitAngle) * 4.0;
            orbitPos.z = Math.sin(orbitAngle) * 4.0;
            host.guest?.exports?.set_orbit_pos?.(orbitPos.x, orbitPos.z);
          }
          drawAudioRadar();
          const trigs = host.guest?.exports?.audio_trigger_count ? host.guest.exports.audio_trigger_count() >>> 0 : 0;
          statEntities.textContent = `${host.audio.sampleRate} Hz`;
          statEnergy.textContent = `3 clips · ${trigs} plays`;
        } else if (activeMode === "ui") {
          const batches = typeof host.guest?.exports?.ui_batch_count === "function" ? host.guest.exports.ui_batch_count() >>> 0 : 0;
          const clicks = typeof host.guest?.exports?.ui_click_count === "function" ? host.guest.exports.ui_click_count() >>> 0 : 0;
          statEntities.textContent = `${frameRes} quads`;
          statEnergy.textContent = `${batches} batches · ${clicks} clicks`;
        } else if (activeMode === "image") {
          const names = ["KTX2", "PNG", "JPEG", "BMP"];
          const slot = host.guest?.exports?.active_image_slot ? host.guest.exports.active_image_slot() >>> 0 : 0;
          const iw = host.guest?.exports?.active_image_width ? host.guest.exports.active_image_width() >>> 0 : 0;
          const ih = host.guest?.exports?.active_image_height ? host.guest.exports.active_image_height() >>> 0 : 0;
          const tot = host.guest?.exports?.total_mips_uploaded ? host.guest.exports.total_mips_uploaded() >>> 0 : 0;
          statEntities.textContent = `${names[slot] ?? "IMG"} ${iw}×${ih}`;
          statEnergy.textContent = `${frameRes} mips (${tot} total)`;
        } else if (activeMode === "gltf") {
          const names = ["BoxTextured", "BoxAnimated", "RiggedSimple"];
          const slot = host.guest?.exports?.active_gltf_slot ? host.guest.exports.active_gltf_slot() >>> 0 : 0;
          const anims = host.guest?.exports?.active_gltf_animations ? host.guest.exports.active_gltf_animations() >>> 0 : 0;
          const skins = host.guest?.exports?.active_gltf_skins ? host.guest.exports.active_gltf_skins() >>> 0 : 0;
          statEntities.textContent = names[slot] ?? "glTF";
          statEnergy.textContent = `${frameRes} tris · ${anims} anim · ${skins} skin`;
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
    modeAudioBtn?.addEventListener("click", (e) => {
      e.currentTarget?.blur?.();
      loadMode("audio");
    });
    modeImageBtn?.addEventListener("click", (e) => {
      e.currentTarget?.blur?.();
      loadMode("image");
    });
    modeGltfBtn?.addEventListener("click", (e) => {
      e.currentTarget?.blur?.();
      loadMode("gltf");
    });
    await loadMode(activeMode);
  } catch (err) {
    showError(err?.stack || err?.message || String(err));
  }
}

main();
