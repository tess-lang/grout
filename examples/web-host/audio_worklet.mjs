// Web Audio AudioWorkletProcessor running the exact same freestanding pure-Tess
// `grout_audio_mixer.wasm` used on desktop hosts, with zero SharedArrayBuffer requirement.

class GroutAudioWorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.exports = null;
    this.memory = null;
    this.renderPtr = 0;
    this.pending = [];
    this.ready = false;

    const wasmBytes = options?.processorOptions?.wasmBytes ?? null;
    if (wasmBytes) {
      this._initWasm(wasmBytes);
    }

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "initWasm" && msg.wasmBytes) {
        this._initWasm(msg.wasmBytes);
        return;
      }
      if (!this.ready) {
        this.pending.push(msg);
        return;
      }
      this._handleMessage(msg);
    };
  }

  _initWasm(wasmBytes) {
    try {
      const mod = new WebAssembly.Module(wasmBytes);
      const inst = new WebAssembly.Instance(mod, {});
      this.exports = inst.exports;
      this.memory = inst.exports.memory;
      this.exports.grout_audio_init(sampleRate >>> 0);
      this.renderPtr = this.exports.grout_audio_render_buf_ptr() >>> 0;
      this.ready = true;
      for (const m of this.pending) {
        this._handleMessage(m);
      }
      this.pending.length = 0;
      this.port.postMessage({ type: "ready", sampleRate });
    } catch (err) {
      this.port.postMessage({ type: "error", message: String(err) });
    }
  }

  _stageBytes(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const ptr = this.exports.grout_audio_alloc(u8.byteLength >>> 0) >>> 0;
    if (ptr === 0) return 0;
    new Uint8Array(this.memory.buffer, ptr, u8.byteLength).set(u8);
    return u8.byteLength >>> 0;
  }

  _handleMessage(msg) {
    const ex = this.exports;
    if (!ex) return;
    switch (msg.type) {
      case "loadWav": {
        const len = this._stageBytes(msg.bytes);
        if (len > 0) ex.grout_audio_load_wav(len);
        break;
      }
      case "loadQoa": {
        const len = this._stageBytes(msg.bytes);
        if (len > 0) ex.grout_audio_load_qoa(len);
        break;
      }
      case "loadOgg": {
        const len = this._stageBytes(msg.bytes);
        if (len > 0) ex.grout_audio_load_ogg(len);
        break;
      }
      case "loadPcmF32": {
        const len = this._stageBytes(msg.bytes);
        if (len > 0) ex.grout_audio_load_pcm_f32(msg.sampleCount >>> 0, msg.sampleRate >>> 0, msg.channels >>> 0);
        break;
      }
      case "unloadClip":
        ex.grout_audio_unload_clip(msg.clipId >>> 0);
        break;
      case "play":
        ex.grout_audio_play(
          msg.clipId >>> 0,
          msg.bus >>> 0,
          msg.gain,
          msg.pitch,
          msg.pan,
          msg.looping ? 1 : 0,
        );
        break;
      case "play3D":
        ex.grout_audio_play_3d(
          msg.clipId >>> 0,
          msg.bus >>> 0,
          msg.gain,
          msg.pitch,
          msg.looping ? 1 : 0,
          msg.x,
          msg.y,
          msg.z,
          msg.refDist,
          msg.maxDist,
        );
        break;
      case "stop":
        ex.grout_audio_stop(msg.voiceId >>> 0, msg.fadeOutSec);
        break;
      case "setVoicePaused":
        ex.grout_audio_set_voice_paused(msg.voiceId >>> 0, msg.paused ? 1 : 0);
        break;
      case "setVoiceGain":
        ex.grout_audio_set_voice_gain(msg.voiceId >>> 0, msg.gain, msg.rampSec);
        break;
      case "setVoicePitch":
        ex.grout_audio_set_voice_pitch(msg.voiceId >>> 0, msg.pitch);
        break;
      case "setVoicePan":
        ex.grout_audio_set_voice_pan(msg.voiceId >>> 0, msg.pan);
        break;
      case "setVoicePos":
        ex.grout_audio_set_voice_pos(msg.voiceId >>> 0, msg.x, msg.y, msg.z);
        break;
      case "setBusGain":
        ex.grout_audio_set_bus_gain(msg.bus >>> 0, msg.gain, msg.rampSec);
        break;
      case "setBusMuted":
        ex.grout_audio_set_bus_muted(msg.bus >>> 0, msg.muted ? 1 : 0);
        break;
      case "setBusLowpass":
        ex.grout_audio_set_bus_lowpass(msg.bus >>> 0, msg.cutoffHz);
        break;
      case "setListener3D":
        ex.grout_audio_set_listener(
          msg.px, msg.py, msg.pz,
          msg.fx, msg.fy, msg.fz,
          msg.ux, msg.uy, msg.uz,
        );
        break;
      case "stopAll":
        ex.grout_audio_stop_all(msg.fadeOutSec);
        break;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const frames = out[0].length;
    if (!this.ready || !this.exports) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      return true;
    }

    const rendered = this.exports.grout_audio_render(frames >>> 0) >>> 0;
    const pcm = new Float32Array(this.memory.buffer, this.renderPtr, rendered * 2);
    const chL = out[0];
    const chR = out.length > 1 ? out[1] : null;
    for (let i = 0; i < rendered; i++) {
      chL[i] = pcm[i * 2];
      if (chR) chR[i] = pcm[i * 2 + 1];
    }
    return true;
  }
}

registerProcessor("grout-audio-worklet", GroutAudioWorkletProcessor);
