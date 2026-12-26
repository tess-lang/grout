// Node.js end-to-end smoke suite for `grout/examples/web-host/`:
// - Embedded `tess.abi` Schema v2 validation (`grout.ecs`, `grout.gfx`, `grout.window`, `grout.input`, `tess.hook`)
// - Embedded `tess.shaders` (`TSSH` v1) extraction and real `naga.wasm` SPIR-V 1.6 -> WGSL translation
//   (both vertex+fragment graphics shader and inline compute shader)
// - `EnvBuilder` capability policies (`allow`, `deny`, `mock`, `attenuate`)
// - `HookRegistry` `before` -> re-entrant Wasm `around` (`tess.hook/next`) -> base -> `after`
// - Full `TessWebHost` execution of `demo_mod.wasm` matching trusted native plugin behavior

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  TessWebHost,
  NagaBridge,
  EnvBuilder,
  HookRegistry,
  HookPhase,
  CapPolicy,
  readAbiManifest,
  readShadersSection,
} from "../../tess-out/web-host/web_host.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const groutDir = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(groutDir, "..");
const stdDir = path.join(repoRoot, "base");
const webOutDir = path.join(groutDir, "tess-out/web-host");
const demoWasmPath = path.join(webOutDir, "demo_mod.wasm");
const uiDemoWasmPath = path.join(webOutDir, "ui_demo_mod.wasm");
const audioMixerWasmPath = path.join(webOutDir, "grout_audio_mixer.wasm");
const audioDemoWasmPath = path.join(webOutDir, "audio_demo_mod.wasm");
const nagaWasmPath = path.join(webOutDir, "naga.wasm");

function resolveTessBin() {
  if (process.env.TESS_BIN) return process.env.TESS_BIN;
  const prod = path.join(repoRoot, "tess/tess-out/bin/tess");
  if (fs.existsSync(prod)) return prod;
  const min = path.join(repoRoot, "tess/tess-out/bin/tess-min");
  if (fs.existsSync(min)) return min;
  throw new Error("Cannot locate tess binary");
}

test("demo_mod.wasm embeds Schema v2 tess.abi and tess.shaders translating cleanly to WGSL via naga.wasm", async () => {
  assert.ok(fs.existsSync(demoWasmPath), `Expected ${demoWasmPath} to exist (run tess build web-host first)`);
  assert.ok(fs.existsSync(nagaWasmPath), `Expected ${nagaWasmPath} to exist`);

  const wasmBytes = fs.readFileSync(demoWasmPath);
  const abi = readAbiManifest(wasmBytes);
  assert.equal(abi.schema_version, 2);

  const capNames = new Set((abi.capabilities ?? []).map((c) => c.abi_name));
  for (const required of ["grout.ecs", "grout.gfx", "grout.window", "grout.input", "tess.hook"]) {
    assert.ok(capNames.has(required), `Expected tess.abi to declare capability '${required}'`);
  }

  const shaders = readShadersSection(wasmBytes);
  assert.equal(shaders.length, 1);
  const wave = shaders[0];
  assert.equal(wave.name, "wave_shader");
  assert.equal(wave.target, "spirv32");
  assert.notEqual(wave.spvHash, 0n);
  assert.equal(wave.spirvWords[0], 0x07230203);

  const naga = await NagaBridge.load(fs.readFileSync(nagaWasmPath));
  const res = naga.spvToWgsl(wave.spirvBytes);
  assert.equal(res.ok, true, `naga spvToWgsl failed: ${res.error}`);
  assert.match(res.wgsl, /@vertex/);
  assert.match(res.wgsl, /fn vert\(/);
  assert.match(res.wgsl, /@fragment/);
  assert.match(res.wgsl, /fn frag\(/);
  assert.match(res.wgsl, /@group\(0\)\s*@binding\(0\)/);
  assert.match(res.wgsl, /var<uniform>/);
});

test("TessWebHost runs demo_mod.wasm end-to-end with EnvBuilder, Hook Chains, ECS, .asset.tess, and GroutGfx parity", async () => {
  const wasmBytes = fs.readFileSync(demoWasmPath);
  const nagaBytes = fs.readFileSync(nagaWasmPath);

  const host = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    width: 960,
    height: 540,
  });

  await host.loadMod(wasmBytes, { ownerId: 101, depRank: 0 });

  // Embedded `.asset.tess` parity with native test (`palette.asset.tess`).
  assert.equal(host.guest.exports.asset_title_len() >>> 0, 26);
  assert.equal(host.guest.exports.asset_initial_entities() >>> 0, 12);
  assert.equal(host.window.title, "Tess Grout WebGPU Wave Mod");
  assert.equal(host.ecs.entityCount(), 12);

  // GPU resource creation from `on_load` (inline shader translated to WGSL, 64B uniform buffer, bind group, pipeline).
  assert.equal(host.gfx.shaders.size, 1);
  const regShader = host.gfx.shaders.get(1);
  assert.equal(regShader.name, "wave_shader");
  assert.equal(regShader.target, "spirv32");
  assert.match(regShader.wgsl, /@fragment/);
  assert.equal(host.gfx.buffers.size, 1);
  assert.equal(host.gfx.buffers.get(1).sizeBytes, 64);
  assert.equal(host.gfx.bindGroups.size, 1);
  assert.deepEqual(host.gfx.bindGroups.get(1).entries, [
    { binding: 0, kind: 0, resourceId: 1, offset: 0, size: 64 },
  ]);
  assert.equal(host.gfx.pipelines.size, 1);

  // Step frame 1 with pointer at (240, 135) -> normalized (0.25, 0.25).
  host.window.setMousePos(240, 135);
  const count1 = host.stepFrame(0.016, 0.016);
  assert.equal(count1, 12);
  assert.equal(host.gfx.lastBufferWrite.byteLength, 64);
  assert.equal(host.gfx.drawCount, 1);

  // Verify `FrameUniforms` uploaded to GPU buffer matches expected std140 layout.
  const udv = new DataView(host.gfx.lastBufferWrite.buffer, host.gfx.lastBufferWrite.byteOffset, 64);
  assert.ok(Math.abs(udv.getFloat32(8, true) - 0.25) < 1e-4, "mouse_x uniform mismatch");
  assert.ok(Math.abs(udv.getFloat32(12, true) - 0.25) < 1e-4, "mouse_y uniform mismatch");
  assert.equal(udv.getFloat32(52, true), 12.0, "entity_count uniform mismatch");

  // Verify fullscreen triangle draw and `.asset.tess` clear color.
  const drawCmd = host.gfx.recordedCommands.find((c) => c.kind === "draw");
  assert.deepEqual(drawCmd, {
    kind: "draw",
    vertexCount: 3,
    instanceCount: 1,
    firstVertex: 0,
    firstInstance: 0,
  });
  assert.ok(host.gfx.lastClearColor[2] > 0.09 && host.gfx.lastClearColor[2] < 0.11);

  // Pause via Space (32), then reset via R (82) matching native test assertions.
  host.window.setKey(32, true);
  host.stepFrame(0.016, 0.032);
  host.window.setKey(82, true);
  host.stepFrame(0.016, 0.048);

  const metrics = host.readDemoMetrics();
  assert.ok(metrics !== null);
  assert.equal(metrics.tickCount, 1);
  assert.equal(metrics.entityCount, 12);

  // Exercise HookRegistry: JS `before` -> Wasm `around` (`hook_energy_around` calling `tess.hook/next`) -> JS base -> JS `after`.
  // Trace: input 10 -> before (+1 => 11) -> around passes (11 + 5 = 16) to next -> base (*2 => 32) -> around (*2 => 64) -> after (+3 => 67).
  host.hooks.register("demo.energy", {
    ownerId: 1,
    phase: HookPhase.BEFORE,
    depRank: -1,
    fn: (x) => x + 1,
  });
  host.hooks.register("demo.energy", {
    ownerId: 1,
    phase: HookPhase.AFTER,
    depRank: 1,
    fn: (_inp, out) => out + 3,
  });
  const hooked = host.hooks.invoke("demo.energy", (x) => x * 2, 10);
  assert.equal(hooked, 67);

  // Unload destroys and evicts all GPU resources from tracking maps (zero map leaks across reloads).
  host.unload();
  assert.equal(host.gfx.shaders.size, 0);
  assert.equal(host.gfx.buffers.size, 0);
  assert.equal(host.gfx.bindGroups.size, 0);
  assert.equal(host.gfx.pipelines.size, 0);
});

test("EnvBuilder enforces deny and mock capability policies on demo_mod.wasm", async () => {
  const wasmBytes = fs.readFileSync(demoWasmPath);
  const nagaBytes = fs.readFileSync(nagaWasmPath);

  // Deny `grout.gfx` -> instantiation must reject with `denied_capability`.
  const denyHost = await TessWebHost.create({ nagaUrlOrBytes: nagaBytes });
  await assert.rejects(
    () => denyHost.loadMod(wasmBytes, { envOptions: { denyCaps: ["grout.gfx"] } }),
    /denied_capability/,
  );

  // Mock `grout.gfx` -> instantiation succeeds and `on_load` runs with zero-returning GPU stubs.
  const mockHost = await TessWebHost.create({ nagaUrlOrBytes: nagaBytes });
  await mockHost.loadMod(wasmBytes, { envOptions: { mockCaps: ["grout.gfx"] } });
  assert.equal(mockHost.ecs.entityCount(), 12);
  assert.equal(mockHost.gfx.shaders.size, 0);
  assert.equal(CapPolicy.MOCK, "mock");
});

test("Inline compute shader compiled to wasm32 translates via tess.shaders -> naga.wasm WGSL", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "grout-web-comp-"));
  try {
    const srcPath = path.join(tmpDir, "comp_mod.tess");
    const outWasm = path.join(tmpDir, "comp_mod.wasm");
    fs.writeFileSync(
      srcPath,
      `
Params = struct [/attr/std140] {
    .gain: F32 = 1.0
    .len: U32 = 16
    .pad0: U32 = 0
    .pad1: U32 = 0
}

public gain_compute = shader.
    params = shared 'Uniform [/attr/binding 0 0] Params
    data = shared 'Storage [/attr/binding 0 1] (buffer (vec 4 F32))
    gid = shared 'Input [/attr/builtin .globalInvocationId] (vec 3 U32)

    public compMain = fun () -> () with [
        /attr/stage .compute
        /attr/workgroupSize 8 1 1
        /mem/Read 'Uniform
        /mem/Read 'Input
        /mem/ReadWrite 'Storage
    ].
        p: Params = params
        i = gid[0]
        when i < p.len.
            data[i] <- /math/vec4 p.gain 1.0 0.5 1.0

public shader_words = fun () -> U32.
    b: /gpu/ShaderBlob = gain_compute
    /instr/castWrap U32 b.spirv.len
`,
      "utf8",
    );

    const resolvedStdDir = process.env.TESS_STDLIB_ROOT || (fs.existsSync(stdDir) ? stdDir : null);
    const buildArgs = ["build", "--no-build-script", "--target=wasm32"];
    if (resolvedStdDir) buildArgs.push("--stdlib-root", resolvedStdDir);
    buildArgs.push("-o", outWasm, srcPath);
    execFileSync(resolveTessBin(), buildArgs, { cwd: groutDir, stdio: "pipe" });

    const compBytes = fs.readFileSync(outWasm);
    const shaders = readShadersSection(compBytes);
    assert.equal(shaders.length, 1);
    assert.equal(shaders[0].name, "gain_compute");

    const naga = await NagaBridge.load(fs.readFileSync(nagaWasmPath));
    const wgslRes = naga.spvToWgsl(shaders[0].spirvBytes);
    assert.equal(wgslRes.ok, true, `naga compute spvToWgsl failed: ${wgslRes.error}`);
    assert.match(wgslRes.wgsl, /@compute/);
    assert.match(wgslRes.wgsl, /@workgroup_size\(8,\s*1,\s*1\)/);
    assert.match(wgslRes.wgsl, /fn compMain\(/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ui_demo_mod.wasm translates portable .spirv32 SDF UI shader to WGSL and runs interactively on TessWebHost", async () => {
  assert.ok(fs.existsSync(uiDemoWasmPath), `Expected ${uiDemoWasmPath} to exist (run tess build web-host first)`);
  const wasmBytes = fs.readFileSync(uiDemoWasmPath);
  const nagaBytes = fs.readFileSync(nagaWasmPath);

  const shaders = readShadersSection(wasmBytes);
  assert.ok(shaders.length >= 1, "Expected ui_demo_mod.wasm to embed ui_shader");
  const uiShader = shaders.find((s) => s.name === "ui_shader");
  assert.ok(uiShader, "Expected embedded shader named 'ui_shader'");
  assert.equal(uiShader.target, "spirv32");

  const naga = await NagaBridge.load(nagaBytes);
  const wgslRes = naga.spvToWgsl(uiShader.spirvBytes);
  assert.equal(wgslRes.ok, true, `naga spvToWgsl failed for ui_shader: ${wgslRes.error}`);
  assert.match(wgslRes.wgsl, /@vertex/);
  assert.match(wgslRes.wgsl, /@fragment/);
  assert.match(wgslRes.wgsl, /var<uniform>/);
  assert.match(wgslRes.wgsl, /texture_2d<f32>/);
  assert.match(wgslRes.wgsl, /sampler/);
  assert.match(wgslRes.wgsl, /textureSample/);

  // Verify the exact same `.spirv32` shader also translates cleanly to WebGL2 GLSL ES 300.
  const glslV = naga.spvToGlsl(uiShader.spirvBytes, "vertex", "vert");
  const glslF = naga.spvToGlsl(uiShader.spirvBytes, "fragment", "frag");
  assert.equal(glslV.ok, true, `naga spvToGlsl vertex failed for ui_shader: ${glslV.error}`);
  assert.equal(glslF.ok, true, `naga spvToGlsl fragment failed for ui_shader: ${glslF.error}`);
  assert.match(glslV.glsl, /#version 300 es/);
  assert.match(glslF.glsl, /#version 300 es/);
  assert.match(glslF.glsl, /sampler2D/);

  const host = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    width: 960,
    height: 540,
  });
  await host.loadMod(wasmBytes, { ownerId: 202, depRank: 0 });
  assert.equal(host.window.title, "Tess Slate — WebGPU SDF UI Demo");

  // Frame 1: warmup rasterizes glyphs, uploads dirty R8 region once (plus 1x1 white_tex on load), emits >= 2 scissor batches.
  const q1 = host.stepFrame(0.016, 0.016);
  assert.ok(q1 > 10, `Expected >10 UI quads, got ${q1}`);
  assert.equal(host.guest.exports.ui_atlas_uploads() >>> 0, 1);
  assert.ok((host.guest.exports.ui_batch_count() >>> 0) >= 2, "Expected >=2 scissor batches from scrollView");
  assert.ok(host.gfx.scissorCount >= 2, "Expected >=2 WebGPU setScissorRect calls");
  assert.equal(host.gfx.textureRegionWrites, 2);

  // Frame 2: stabilizes scrollView scrollbar (at most 1 subpixel glyph bin upload for proportional TTF).
  host.gfx.clearRecordedCommands();
  const q2 = host.stepFrame(0.016, 0.032);
  assert.ok(q2 >= q1, `Expected frame 2 quads (${q2}) >= frame 1 (${q1})`);
  assert.ok((host.guest.exports.ui_atlas_uploads() >>> 0) <= 1);

  // Frame 3: exact steady-state quad count and zero GPU texture uploads.
  host.gfx.clearRecordedCommands();
  const q3 = host.stepFrame(0.016, 0.048);
  assert.equal(q3, q2);
  assert.equal(host.guest.exports.ui_atlas_uploads() >>> 0, 0);
  assert.equal(host.gfx.textureRegionWrites, 0);

  // Verify Tab cycling emits a visible focus ring on every focusable widget (including checkbox).
  // `lastBufferWrite` holds 256-byte-strided `UiQuadBatchUniform` chunks (`16`-byte header + `<=128` quads).
  const countFocusRings = () => {
    const buf = host.gfx.lastBufferWrite;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const STRIDE = 12544;
    let rings = 0;
    for (let base = 0; base < buf.byteLength; base += STRIDE) {
      const end = Math.min(buf.byteLength, base + 12304);
      for (let o = base + 16; o + 96 <= end; o += 96) {
        const bw = dv.getFloat32(o + 80, true);
        const kind = dv.getFloat32(o + 92, true);
        const fillA = dv.getFloat32(o + 44, true);
        const w = dv.getFloat32(o + 8, true);
        if (w > 0 && kind === 0 && bw >= 1.9 && fillA < 0.01) rings += 1;
      }
    }
    return rings;
  };
  for (let step = 0; step < 7; step += 1) {
    host.window.setKey(9, true);
    host.stepFrame(0.016, 0.064 + step * 0.016);
    host.window.setKey(9, false);
    assert.ok(countFocusRings() >= 1, `Expected visible focus ring after Tab #${step + 1}`);
  }

  // Verify optional runtime TTF upload via `ui_alloc_font_buf` + `ui_load_ttf_font` using `exports.memory`.
  const stagedFontPath = path.join(webOutDir, "ui-font.ttf");
  if (fs.existsSync(stagedFontPath)) {
    const ttfBytes = fs.readFileSync(stagedFontPath);
    const ptr = host.guest.exports.ui_alloc_font_buf(ttfBytes.byteLength) >>> 0;
    assert.ok(ptr > 0, "Expected non-zero guest staging pointer for TTF font");
    const mem = host.guest.defaultMemory || host.guest.exports.memory;
    assert.ok(mem, "Expected accessible guest WebAssembly.Memory");
    new Uint8Array(mem.buffer, ptr, ttfBytes.byteLength).set(ttfBytes);
    const fid = host.guest.exports.ui_load_ttf_font(ttfBytes.byteLength) >>> 0;
    assert.ok(fid > 0, `Expected registered TTF FontId > 0, got ${fid}`);
    const qTtf = host.stepFrame(0.016, 0.25);
    assert.ok(qTtf > 10);
    assert.equal(host.guest.exports.ui_atlas_uploads() >>> 0, 1);
  }

  host.unload();
});

test("WebGl2GfxHost fallback runs both demo_mod.wasm and ui_demo_mod.wasm end-to-end with GLSL ES 300", async () => {
  const nagaBytes = fs.readFileSync(nagaWasmPath);

  // Wave mod on WebGL2 fallback.
  const waveHost = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    backend: "webgl2",
    width: 960,
    height: 540,
  });
  await waveHost.loadMod(fs.readFileSync(demoWasmPath), { ownerId: 301, depRank: 0 });
  assert.equal(waveHost.backend, "webgl2");
  assert.ok(waveHost.glslByShader.get("wave_shader")?.includes("#version 300 es"));
  const entities = waveHost.stepFrame(0.016, 0.016);
  assert.equal(entities, 12);
  assert.equal(waveHost.gfx.drawCount, 1);
  waveHost.unload();

  // Slate UI mod on WebGL2 fallback (with bundled Noto Sans font + hardware scissor batches).
  const uiHost = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    backend: "webgl2",
    width: 960,
    height: 540,
  });
  await uiHost.loadMod(fs.readFileSync(uiDemoWasmPath), { ownerId: 302, depRank: 0 });
  assert.equal(uiHost.backend, "webgl2");
  assert.ok(uiHost.glslByShader.get("ui_shader")?.includes("#version 300 es"));
  const q1 = uiHost.stepFrame(0.016, 0.016);
  assert.ok(q1 > 10, `Expected >10 UI quads on WebGL2 fallback, got ${q1}`);
  assert.equal(uiHost.guest.exports.ui_atlas_uploads() >>> 0, 1);
  assert.ok(uiHost.gfx.scissorCount >= 2);
  assert.ok(uiHost.gfx.drawCount >= 2);
  // Zero-instance draw and zero-area scissor must not throw or submit empty WebGL2 draws.
  const glHandlers = uiHost.gfx.capabilityHandlers(() => new ArrayBuffer(0), () => {});
  glHandlers.setScissorRect(0, 0, 0, 0);
  glHandlers.draw(6, 0, 0, 0);
  uiHost.unload();
});

test("audio_demo_mod.wasm drives grout_audio_mixer.wasm via grout.audio with WAV, streaming QOA, 3D panning, and policy denial", async () => {
  const nagaBytes = fs.readFileSync(nagaWasmPath);
  const mixerBytes = fs.readFileSync(audioMixerWasmPath);
  const demoBytes = fs.readFileSync(audioDemoWasmPath);

  const abi = readAbiManifest(demoBytes);
  assert.ok(abi, "Expected embedded tess.abi manifest on audio_demo_mod.wasm");
  assert.ok(
    (abi.capabilities ?? []).some((c) => c.abi_name === "grout.audio"),
    "Expected audio_demo_mod.wasm to declare grout.audio capability",
  );

  // Policy denial: denying grout.audio must reject instantiation.
  const deniedHost = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    audioMixerUrlOrBytes: mixerBytes,
    headlessAudio: true,
  });
  await assert.rejects(
    () => deniedHost.loadMod(demoBytes, { ownerId: 401, envOptions: { denyCaps: ["grout.audio"] } }),
    /grout\.audio|denied/i,
  );

  // Full host: load synthesized WAV + QOA clips, trigger hard-right 3D QOA and hard-left WAV chime.
  const host = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    audioMixerUrlOrBytes: mixerBytes,
    headlessAudio: true,
  });
  await host.loadMod(demoBytes, { ownerId: 402 });

  const chimeClip = host.guest.exports.audio_chime_clip() >>> 0;
  const qoaClip = host.guest.exports.audio_qoa_clip() >>> 0;
  const oggClip = host.guest.exports.audio_ogg_clip() >>> 0;
  assert.ok(chimeClip > 0, `Expected valid WAV ClipId > 0, got ${chimeClip}`);
  assert.ok(qoaClip > 0, `Expected valid QOA ClipId > 0, got ${qoaClip}`);
  assert.ok(oggClip > 0, `Expected valid Ogg Vorbis ClipId > 0, got ${oggClip}`);

  // Play 3D streaming QOA to the hard right (+X).
  const v3d = host.guest.exports.trigger_spatial_qoa(5.0, 0.0, 0.0) >>> 0;
  assert.ok(v3d > 0, `Expected valid 3D VoiceId > 0, got ${v3d}`);
  const pcmRight = host.audio.renderFrames(512);
  let rmsL = 0;
  let rmsR = 0;
  for (let i = 0; i < 512; i++) {
    rmsL += pcmRight[i * 2] * pcmRight[i * 2];
    rmsR += pcmRight[i * 2 + 1] * pcmRight[i * 2 + 1];
  }
  rmsL = Math.sqrt(rmsL / 512);
  rmsR = Math.sqrt(rmsR / 512);
  assert.ok(rmsR > 0.02, `Expected audible right channel from 3D QOA voice, got ${rmsR}`);
  assert.ok(rmsR > rmsL * 10, `Expected right channel >> left channel (${rmsR} vs ${rmsL})`);

  // Play hard-left 2D WAV chime and verify left channel activates cleanly.
  const vChime = host.guest.exports.trigger_chime(-1.0) >>> 0;
  assert.ok(vChime > 0, `Expected valid 2D chime VoiceId > 0, got ${vChime}`);
  const pcmLeft = host.audio.renderFrames(512);
  let chimeL = 0;
  for (let i = 0; i < 512; i++) {
    chimeL += pcmLeft[i * 2] * pcmLeft[i * 2];
  }
  chimeL = Math.sqrt(chimeL / 512);
  assert.ok(chimeL > 0.05, `Expected audible left channel from WAV chime, got ${chimeL}`);
  assert.equal(host.guest.exports.audio_trigger_count() >>> 0, 2);

  host.unload();
});

test("grout.image freestanding WebImageHost (grout_image_host.wasm) and GroutGfx writeTextureMip", async () => {
  const imageWasmPath = path.join(webOutDir, "grout_image_host.wasm");
  assert.ok(fs.existsSync(imageWasmPath), `Expected grout_image_host.wasm at ${imageWasmPath}`);
  const imageWasmBytes = new Uint8Array(fs.readFileSync(imageWasmPath));
  const nagaBytes = new Uint8Array(fs.readFileSync(nagaWasmPath));

  const host = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    imageHostUrlOrBytes: imageWasmBytes,
    headlessAudio: true,
  });

  const imgCaps = host.image.capabilityHandlers();
  const refPng = new Uint8Array(fs.readFileSync(path.join(groutDir, "test/fixtures/ref_adam7.png")));
  const refJpg = new Uint8Array(fs.readFileSync(path.join(groutDir, "test/fixtures/ref_progressive.jpg")));
  const refBmp = new Uint8Array(fs.readFileSync(path.join(groutDir, "test/fixtures/ref_rle8.bmp")));

  // Decode Adam7 PNG via pure-Tess Wasm image host, generate 5 mip levels, encode KTX2, and re-decode.
  const idPng = imgCaps.decodeAuto(refPng);
  assert.ok(idPng > 0, `Expected valid ImageId for Adam7 PNG, got ${idPng}`);
  assert.equal(imgCaps.width(idPng), 17);
  assert.equal(imgCaps.height(idPng), 13);
  assert.equal(imgCaps.mipLevels(idPng), 1);

  assert.equal(imgCaps.generateMipmaps(idPng, 2), 1);
  assert.equal(imgCaps.mipLevels(idPng), 5);
  assert.equal(imgCaps.mipWidth(idPng, 1), 8);
  assert.equal(imgCaps.mipHeight(idPng, 1), 6);

  const ktxLen = imgCaps.encodeAs(idPng, "ktx2", 85);
  assert.ok(ktxLen > 80, `Expected KTX2 byte length > 80, got ${ktxLen}`);
  const ktxBytes = new Uint8Array(ktxLen);
  assert.equal(imgCaps.readEncodedBytes(ktxBytes), ktxLen);

  const idKtx = imgCaps.decodeAuto(ktxBytes);
  assert.ok(idKtx > 0, "Expected valid ImageId re-decoding KTX2");
  assert.equal(imgCaps.mipLevels(idKtx), 5);

  // Verify progressive JPEG and RLE8 BMP decoding via WebImageHost.
  const idJpg = imgCaps.decodeAuto(refJpg);
  assert.ok(idJpg > 0, "Expected valid ImageId for progressive JPEG");
  assert.equal(imgCaps.width(idJpg), 24);
  assert.equal(imgCaps.height(idJpg), 24);

  const idBmp = imgCaps.decodeAuto(refBmp);
  assert.ok(idBmp > 0, "Expected valid ImageId for RLE8 BMP");
  assert.equal(imgCaps.width(idBmp), 16);
  assert.equal(imgCaps.height(idBmp), 16);

  // Exercise writeTextureMip on headless WebGpuGfxHost and WebGl2GfxHost.
  const descBuf = new ArrayBuffer(20);
  const dv = new DataView(descBuf);
  dv.setUint32(0, 17, true);
  dv.setUint32(4, 13, true);
  dv.setUint8(8, 1); // rgba8_srgb
  dv.setUint32(12, 17, true); // sampled | copy_dst
  dv.setUint32(16, 5, true); // 5 mip levels

  const gfxCaps = host.gfx.capabilityHandlers(() => descBuf, () => {});
  const texH = gfxCaps.createTexture(0);
  for (let lvl = 0; lvl < 5; lvl++) {
    const blen = imgCaps.mipByteLen(idKtx, lvl);
    const mw = imgCaps.mipWidth(idKtx, lvl);
    const mh = imgCaps.mipHeight(idKtx, lvl);
    const bpr = imgCaps.mipRowStride(idKtx, lvl);
    const mipPixels = new Uint8Array(blen);
    assert.equal(imgCaps.readMipBytes(idKtx, lvl, mipPixels), blen);
    gfxCaps.writeTextureMip(texH, lvl, mw, mh, bpr, mipPixels);
  }
  assert.equal(host.gfx.textureMipWrites, 5);

  imgCaps.unload(idPng);
  imgCaps.unload(idKtx);
  imgCaps.unload(idJpg);
  imgCaps.unload(idBmp);
});

test("image_demo_mod.wasm drives grout_image_host.wasm + GroutGfx.writeTextureMip across KTX2, PNG, JPEG, BMP", async () => {
  const imageWasmPath = path.join(webOutDir, "grout_image_host.wasm");
  const modPath = path.join(webOutDir, "image_demo_mod.wasm");
  assert.ok(fs.existsSync(modPath), `Expected image_demo_mod.wasm at ${modPath}`);

  const imageWasmBytes = new Uint8Array(fs.readFileSync(imageWasmPath));
  const modBytes = new Uint8Array(fs.readFileSync(modPath));
  const nagaBytes = new Uint8Array(fs.readFileSync(nagaWasmPath));

  const abi = readAbiManifest(modBytes);
  assert.ok(abi, "Expected embedded tess.abi manifest on image_demo_mod.wasm");
  assert.ok(
    (abi.capabilities ?? []).some((c) => c.abi_name === "grout.image"),
    "Expected image_demo_mod.wasm to declare grout.image capability",
  );

  // Policy denial: denying grout.image must reject instantiation.
  const deniedHost = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    imageHostUrlOrBytes: imageWasmBytes,
    headlessAudio: true,
  });
  await assert.rejects(
    () => deniedHost.loadMod(modBytes, { ownerId: 501, envOptions: { denyCaps: ["grout.image"] } }),
    /grout\.image|denied/i,
  );

  // Full WebGPU + WebGL2 host parity: decode all 4 Khronos images, upload 30 mip levels, and draw frames.
  for (const backend of ["webgpu", "webgl2"]) {
    const host = await TessWebHost.create({
      nagaUrlOrBytes: nagaBytes,
      imageHostUrlOrBytes: imageWasmBytes,
      backend,
      headlessAudio: true,
    });
    await host.loadMod(modBytes, { ownerId: backend === "webgpu" ? 502 : 503 });

    assert.equal(host.guest.exports.total_mips_uploaded() >>> 0, 30);
    assert.equal(host.gfx.textureMipWrites, 30);
    assert.equal(host.guest.exports.active_image_width() >>> 0, 64);
    assert.equal(host.guest.exports.active_image_mips() >>> 0, 7);

    const mipsRet = host.stepFrame(0.016, 0.016);
    assert.equal(mipsRet, 7);
    host.guest.exports.select_image_slot(1);
    assert.equal(host.guest.exports.active_image_width() >>> 0, 128);
    assert.equal(host.guest.exports.active_image_mips() >>> 0, 8);
    host.unload();
  }
});

test("gltf_demo_mod.wasm drives grout_gltf_host.wasm + grout_image_host.wasm + depth-tested GroutGfx across WebGPU & WebGL2", async () => {
  const gltfWasmPath = path.join(webOutDir, "grout_gltf_host.wasm");
  const imageWasmPath = path.join(webOutDir, "grout_image_host.wasm");
  const modPath = path.join(webOutDir, "gltf_demo_mod.wasm");
  assert.ok(fs.existsSync(gltfWasmPath), `Expected grout_gltf_host.wasm at ${gltfWasmPath}`);
  assert.ok(fs.existsSync(modPath), `Expected gltf_demo_mod.wasm at ${modPath}`);

  const gltfWasmBytes = new Uint8Array(fs.readFileSync(gltfWasmPath));
  const imageWasmBytes = new Uint8Array(fs.readFileSync(imageWasmPath));
  const modBytes = new Uint8Array(fs.readFileSync(modPath));
  const nagaBytes = new Uint8Array(fs.readFileSync(nagaWasmPath));

  const abi = readAbiManifest(modBytes);
  assert.ok(abi, "Expected embedded tess.abi manifest on gltf_demo_mod.wasm");
  const capNames = new Set((abi.capabilities ?? []).map((c) => c.abi_name));
  for (const req of ["grout.gltf", "grout.image", "grout.gfx", "grout.window", "grout.input"]) {
    assert.ok(capNames.has(req), `Expected gltf_demo_mod.wasm to declare '${req}'`);
  }

  // Verify embedded gltf_pbr_shader translates cleanly to both WGSL and GLSL ES 300.
  const shaders = readShadersSection(modBytes);
  assert.equal(shaders.length, 1);
  const naga = await NagaBridge.load(nagaBytes);
  const wgsl = naga.spvToWgsl(shaders[0].spirvBytes);
  assert.equal(wgsl.ok, true, `gltf_pbr_shader WGSL translation failed: ${wgsl.error}`);
  const vGlsl = naga.spvToGlsl(shaders[0].spirvBytes, "vertex", "vert");
  const fGlsl = naga.spvToGlsl(shaders[0].spirvBytes, "fragment", "frag");
  assert.equal(vGlsl.ok, true, `gltf_pbr_shader GLSL vert failed: ${vGlsl.error}`);
  assert.equal(fGlsl.ok, true, `gltf_pbr_shader GLSL frag failed: ${fGlsl.error}`);

  // Policy denial: denying grout.gltf must reject instantiation.
  const deniedHost = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    imageHostUrlOrBytes: imageWasmBytes,
    gltfHostUrlOrBytes: gltfWasmBytes,
    headlessAudio: true,
  });
  await assert.rejects(
    () => deniedHost.loadMod(modBytes, { ownerId: 601, envOptions: { denyCaps: ["grout.gltf"] } }),
    /grout\.gltf|denied/i,
  );

  // Full WebGPU + WebGL2 host parity across BoxTextured, BoxAnimated, and RiggedSimple.
  for (const backend of ["webgpu", "webgl2"]) {
    const host = await TessWebHost.create({
      nagaUrlOrBytes: nagaBytes,
      imageHostUrlOrBytes: imageWasmBytes,
      gltfHostUrlOrBytes: gltfWasmBytes,
      backend,
      headlessAudio: true,
    });
    await host.loadMod(modBytes, { ownerId: backend === "webgpu" ? 602 : 603 });

    // Depth-enabled pipelines recorded cleanly.
    const pipe1 = host.gfx.pipelines.get(1);
    assert.ok(pipe1 && pipe1.depthTest && pipe1.depthWrite, `Expected depth-tested pipeline on ${backend}`);

    // Slot 0: BoxTextured (12 triangles, embedded PNG texture decoded + mipmapped).
    assert.equal(host.guest.exports.active_gltf_triangles() >>> 0, 12);
    const tris0 = host.stepFrame(0.016, 0.016);
    assert.equal(tris0, 12);
    assert.ok(host.gfx.drawCount >= 1);

    // Slot 1: BoxAnimated (hierarchical animation).
    host.guest.exports.select_gltf_slot(1);
    assert.equal(host.guest.exports.active_gltf_animations() >>> 0, 1);
    const tris1 = host.stepFrame(0.25, 0.266);
    assert.ok(tris1 >= 12);

    // Slot 2: RiggedSimple (2-joint skeletal skinning).
    host.guest.exports.select_gltf_slot(2);
    assert.equal(host.guest.exports.active_gltf_skins() >>> 0, 1);
    assert.equal(host.guest.exports.active_gltf_animations() >>> 0, 1);
    const tris2 = host.stepFrame(0.25, 0.516);
    assert.ok(tris2 > 0);

    host.unload();
  }

  // Verify WebGL2 links multi-stage shared UBO blocks (`*Vertex` + `*Fragment` for `@group(0) @binding(0)`)
  // to the same uniform block binding point and binds every active block before drawing.
  const blockBindings = new Map();
  const boundUboSlots = new Set();
  let mockDraws = 0;
  let activeProgramBlocks = [];
  const mockGl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ACTIVE_UNIFORM_BLOCKS: 0x8a36,
    ACTIVE_UNIFORMS: 0x8b86,
    SAMPLER_2D: 0x8b5e,
    UNIFORM_BUFFER: 0x8a11,
    DYNAMIC_DRAW: 0x88e8,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    R8: 0x8229,
    RGBA8: 0x8058,
    RED: 0x1903,
    RG: 0x8227,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_ROW_LENGTH: 0x0cf2,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    NEAREST_MIPMAP_NEAREST: 0x2700,
    REPEAT: 0x2901,
    MIRRORED_REPEAT: 0x8370,
    CLAMP_TO_EDGE: 0x812f,
    FRAMEBUFFER: 0x8d40,
    SCISSOR_TEST: 0x0c11,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ONE: 1,
    CULL_FACE: 0x0b44,
    FRONT: 0x0404,
    BACK: 0x0405,
    DEPTH_TEST: 0x0b71,
    LESS: 0x0201,
    TRIANGLES: 4,
    TRIANGLE_STRIP: 5,
    LINES: 1,
    POINTS: 0,
    drawingBufferWidth: 960,
    drawingBufferHeight: 540,
    createVertexArray: () => ({ vao: 1 }),
    bindVertexArray: () => {},
    createShader: (stage) => ({ stage, src: "" }),
    shaderSource: (sh, src) => { sh.src = src; },
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({ blocks: [] }),
    attachShader: (prog, sh) => {
      const re = /uniform\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
      let m;
      while ((m = re.exec(sh.src)) !== null) prog.blocks.push(m[1]);
    },
    linkProgram: () => {},
    getProgramParameter: (prog, p) => {
      if (p === mockGl.LINK_STATUS) return true;
      if (p === mockGl.ACTIVE_UNIFORM_BLOCKS) return prog.blocks.length;
      if (p === mockGl.ACTIVE_UNIFORMS) return 0;
      return 0;
    },
    getActiveUniformBlockName: (prog, idx) => prog.blocks[idx],
    uniformBlockBinding: (prog, idx, bindingPoint) => {
      blockBindings.set(prog.blocks[idx], bindingPoint);
    },
    getUniformLocation: () => null,
    useProgram: (prog) => { activeProgramBlocks = prog ? prog.blocks : []; },
    deleteProgram: () => {},
    createBuffer: () => ({ buf: 1 }),
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    deleteBuffer: () => {},
    bindBufferRange: (_target, index) => { boundUboSlots.add(index); },
    createTexture: () => ({ tex: 1 }),
    bindTexture: () => {},
    texStorage2D: () => {},
    pixelStorei: () => {},
    texSubImage2D: () => {},
    deleteTexture: () => {},
    activeTexture: () => {},
    createSampler: () => ({ samp: 1 }),
    samplerParameteri: () => {},
    bindSampler: () => {},
    deleteSampler: () => {},
    bindFramebuffer: () => {},
    viewport: () => {},
    disable: () => {},
    enable: () => {},
    depthMask: () => {},
    depthFunc: () => {},
    cullFace: () => {},
    blendFuncSeparate: () => {},
    blendFunc: () => {},
    clearColor: () => {},
    clearDepth: () => {},
    clear: () => {},
    scissor: () => {},
    drawArraysInstanced: () => {
      mockDraws += 1;
      for (const blk of activeProgramBlocks) {
        const slot = blockBindings.get(blk);
        assert.ok(
          boundUboSlots.has(slot),
          `WebGL2 draw called with unbound uniform block '${blk}' (slot ${slot})`,
        );
      }
    },
  };

  const glHost = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    imageHostUrlOrBytes: imageWasmBytes,
    gltfHostUrlOrBytes: gltfWasmBytes,
    backend: "webgl2",
    gl: mockGl,
    headlessAudio: true,
  });
  await glHost.loadMod(modBytes, { ownerId: 604 });
  assert.equal(blockBindings.size, 2, "Expected both vertex and fragment UBO blocks in gltf_pbr_shader");
  for (const [name, slot] of blockBindings.entries()) {
    assert.equal(slot, 0, `Expected uniform block '${name}' to alias UBO slot 0`);
  }
  glHost.stepFrame(0.016, 0.016);
  assert.ok(mockDraws >= 1, "Expected WebGL2 glDrawArraysInstanced to succeed with all active UBO blocks bound");
  glHost.unload();
});

test("net_demo_mod.wasm declares grout.net capability and enforces host policy in TessWebHost", async () => {
  const netWasmPath = path.join(webOutDir, "net_demo_mod.wasm");
  assert.ok(fs.existsSync(netWasmPath), `Expected ${netWasmPath} to exist`);
  const modBytes = fs.readFileSync(netWasmPath);
  const abi = readAbiManifest(modBytes);
  const capNames = new Set((abi.capabilities ?? []).map((c) => c.abi_name));
  assert.ok(capNames.has("grout.net"), "Expected net_demo_mod.wasm to declare 'grout.net'");

  const nagaBytes = fs.readFileSync(nagaWasmPath);
  const host = await TessWebHost.create({
    nagaUrlOrBytes: nagaBytes,
    headlessAudio: true,
  });
  // Verify policy denial when host denies 'grout.net'.
  await assert.rejects(
    async () => {
      await host.loadMod(modBytes, { ownerId: 701, envOptions: { denyCaps: ["grout.net"] } });
    },
    /denied/i,
  );
  // Verify instantiation succeeds when 'grout.net' is granted.
  await host.loadMod(modBytes, { ownerId: 702 });
  assert.equal(typeof host.guest.exports.net_start_ping, "function");
  host.unload();
});
