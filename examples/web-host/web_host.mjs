// Portable Browser WebGPU + Headless Node.js host for Layer 2 `grout` Wasm32 mods.
//
// Wires `tess-runtime.mjs` (`EnvBuilder`, `HookRegistry`, `readAbiManifest`, `readShadersSection`)
// and `NagaBridge` (`naga.wasm` SPIR-V 1.6 -> WGSL) to the `"grout.ecs"`, `"grout.gfx"`,
// `"grout.window"`, `"grout.input"`, `"grout.audio"`, `"grout.image"`, `"grout.gltf"`, and `"grout.net"` boundary effects.

import {
  readAbiManifest,
  readShadersSection,
  CapPolicy,
  HookPhase,
  HookRegistry,
  EnvBuilder,
} from "./tess-runtime.mjs";
import { NagaBridge } from "./naga-bridge.mjs";

const TEXT_DECODER = new TextDecoder("utf-8");
const TEXT_ENCODER = new TextEncoder();

const CURSOR_CSS = [
  "default",
  "pointer",
  "text",
  "ew-resize",
  "ns-resize",
  "grab",
  "grabbing",
  "not-allowed",
];

const TEXTURE_FORMATS = [
  "rgba8unorm",
  "rgba8unorm-srgb",
  "bgra8unorm",
  "bgra8unorm-srgb",
  "rgba16float",
  "rgba32float",
  "r8unorm",
  "depth32float",
  "depth24plus-stencil8",
  "surface_preferred",
  "rg8unorm",
  "bc1-rgba-unorm",
  "bc1-rgba-unorm-srgb",
  "bc3-rgba-unorm",
  "bc3-rgba-unorm-srgb",
  "bc4-r-unorm",
  "bc5-rg-unorm",
  "bc7-rgba-unorm",
  "bc7-rgba-unorm-srgb",
];

const TOPOLOGIES = ["triangle-list", "triangle-strip", "line-list", "point-list"];
const CULL_MODES = ["none", "front", "back"];
const FILTER_MODES = ["nearest", "linear"];
const ADDRESS_MODES = ["clamp-to-edge", "repeat", "mirror-repeat"];

const DOM_CODE_MAP = Object.freeze({
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  Space: 32,
  Delete: 127,
  ArrowUp: 128,
  ArrowDown: 129,
  ArrowLeft: 130,
  ArrowRight: 131,
  ShiftLeft: 132,
  ShiftRight: 132,
  ControlLeft: 133,
  ControlRight: 133,
  AltLeft: 134,
  AltRight: 134,
  Home: 135,
  End: 136,
  PageUp: 137,
  PageDown: 138,
  MetaLeft: 139,
  MetaRight: 139,
});

export function domCodeToKeyCode(code) {
  if (code in DOM_CODE_MAP) return DOM_CODE_MAP[code];
  if (typeof code === "string" && code.length === 4 && code.startsWith("Key")) {
    const ch = code.charCodeAt(3);
    if (ch >= 65 && ch <= 90) return ch;
  }
  if (typeof code === "string" && code.length === 6 && code.startsWith("Digit")) {
    const ch = code.charCodeAt(5);
    if (ch >= 48 && ch <= 57) return ch;
  }
  return 0;
}

function decodeUtf8(u8OrStr) {
  if (typeof u8OrStr === "string") return u8OrStr;
  if (!u8OrStr || u8OrStr.byteLength === 0) return "";
  return TEXT_DECODER.decode(u8OrStr);
}

function captureSliceBuffer(u8, onBuffer) {
  if (u8 && u8.buffer instanceof ArrayBuffer && u8.buffer.byteLength > 0 && onBuffer) {
    onBuffer(u8.buffer);
  }
}

/**
 * Lightweight JS implementation of the `"grout.ecs"` boundary capability.
 */
export class JsEcsWorld {
  constructor(worldId = 1) {
    this.worldId = worldId;
    this.nextCompId = 1;
    this.nextResId = 1;
    this.nextEventId = 1;
    this.nextRelId = 1;
    this.nextEntityIdx = 1;

    this.compByName = new Map();
    this.resByName = new Map();
    this.eventByName = new Map();
    this.relByName = new Map();

    this.aliveEntities = new Set();
    this.stagedSpawns = new Set();
    this.stagedDespawns = new Set();
    this.stagedAdds = [];
    this.stagedRemoves = [];

    this.components = new Map();
    this.resources = new Map();
    this.edges = new Map();
  }

  registerComponent(name, layoutHash, size, align) {
    if (this.compByName.has(name)) return this.compByName.get(name).id;
    const id = this.nextCompId++;
    this.compByName.set(name, { id, name, layoutHash, size, align });
    return id;
  }

  registerResource(name, layoutHash, size, align) {
    if (this.resByName.has(name)) return this.resByName.get(name).id;
    const id = this.nextResId++;
    this.resByName.set(name, { id, name, layoutHash, size, align });
    return id;
  }

  spawn() {
    const idx = BigInt(this.nextEntityIdx++);
    const gen = 1n;
    const eid = (gen << 32n) | idx;
    this.stagedSpawns.add(eid);
    return eid;
  }

  despawn(eid) {
    this.stagedDespawns.add(BigInt(eid));
  }

  addRaw(eid, cid, bytes) {
    this.stagedAdds.push({ eid: BigInt(eid), cid: cid >>> 0, bytes: bytes.slice() });
  }

  removeRaw(eid, cid) {
    this.stagedRemoves.push({ eid: BigInt(eid), cid: cid >>> 0 });
  }

  flush() {
    for (const eid of this.stagedSpawns) {
      this.aliveEntities.add(eid);
      if (!this.components.has(eid)) this.components.set(eid, new Map());
    }
    this.stagedSpawns.clear();

    for (const item of this.stagedAdds) {
      if (!this.aliveEntities.has(item.eid)) continue;
      let cmap = this.components.get(item.eid);
      if (!cmap) {
        cmap = new Map();
        this.components.set(item.eid, cmap);
      }
      cmap.set(item.cid, item.bytes);
    }
    this.stagedAdds.length = 0;

    for (const item of this.stagedRemoves) {
      const cmap = this.components.get(item.eid);
      if (cmap) cmap.delete(item.cid);
    }
    this.stagedRemoves.length = 0;

    for (const eid of this.stagedDespawns) {
      this.aliveEntities.delete(eid);
      this.components.delete(eid);
    }
    this.stagedDespawns.clear();
  }

  readRaw(eid, cid) {
    const cmap = this.components.get(BigInt(eid));
    if (!cmap) return null;
    return cmap.get(cid >>> 0) ?? null;
  }

  writeRaw(eid, cid, bytes) {
    const key = BigInt(eid);
    if (!this.aliveEntities.has(key)) return false;
    let cmap = this.components.get(key);
    if (!cmap) {
      cmap = new Map();
      this.components.set(key, cmap);
    }
    cmap.set(cid >>> 0, bytes.slice());
    return true;
  }

  hasComp(eid, cid) {
    const cmap = this.components.get(BigInt(eid));
    return Boolean(cmap && cmap.has(cid >>> 0));
  }

  insertResourceRaw(rid, bytes) {
    this.resources.set(rid >>> 0, bytes.slice());
  }

  readResourceRaw(rid) {
    return this.resources.get(rid >>> 0) ?? null;
  }

  readResourceByName(name) {
    const meta = this.resByName.get(name);
    if (!meta) return null;
    return this.resources.get(meta.id) ?? null;
  }

  entityCount() {
    return this.aliveEntities.size;
  }

  capabilityHandlers(onBuffer) {
    return {
      activeWorld: () => this.worldId,
      registerComponent: (nameU8, lh, sz, al) => {
        captureSliceBuffer(nameU8, onBuffer);
        return this.registerComponent(decodeUtf8(nameU8), lh, sz >>> 0, al >>> 0);
      },
      registerResource: (nameU8, lh, sz, al) => {
        captureSliceBuffer(nameU8, onBuffer);
        return this.registerResource(decodeUtf8(nameU8), lh, sz >>> 0, al >>> 0);
      },
      registerEvent: (nameU8, _lh, _sz, _al) => {
        captureSliceBuffer(nameU8, onBuffer);
        const name = decodeUtf8(nameU8);
        if (this.eventByName.has(name)) return this.eventByName.get(name);
        const id = this.nextEventId++;
        this.eventByName.set(name, id);
        return id;
      },
      registerRelation: (nameU8, _kind) => {
        captureSliceBuffer(nameU8, onBuffer);
        const name = decodeUtf8(nameU8);
        if (this.relByName.has(name)) return this.relByName.get(name);
        const id = this.nextRelId++;
        this.relByName.set(name, id);
        return id;
      },
      spawn: () => this.spawn(),
      despawn: (eid) => this.despawn(eid),
      addRaw: (eid, cid, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        this.addRaw(eid, cid, dataU8);
      },
      removeRaw: (eid, cid) => this.removeRaw(eid, cid),
      readRaw: (eid, cid, outU8) => {
        captureSliceBuffer(outU8, onBuffer);
        const src = this.readRaw(eid, cid);
        if (!src || !outU8) return 0;
        const n = Math.min(outU8.byteLength, src.byteLength);
        outU8.set(src.subarray(0, n));
        return n;
      },
      writeRaw: (eid, cid, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        return this.writeRaw(eid, cid, dataU8) ? 1 : 0;
      },
      hasComp: (eid, cid) => (this.hasComp(eid, cid) ? 1 : 0),
      getCompOffset: () => 0,
      insertResourceRaw: (rid, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        this.insertResourceRaw(rid, dataU8);
      },
      readResourceRaw: (rid, outU8) => {
        captureSliceBuffer(outU8, onBuffer);
        const src = this.readResourceRaw(rid);
        if (!src || !outU8) return 0;
        const n = Math.min(outU8.byteLength, src.byteLength);
        outU8.set(src.subarray(0, n));
        return n;
      },
      removeResourceRaw: (rid) => (this.resources.delete(rid >>> 0) ? 1 : 0),
      hasResource: (rid) => (this.resources.has(rid >>> 0) ? 1 : 0),
      getResourceOffset: () => 0,
      link: (src, rel, dst) => {
        const k = `${src}:${rel}`;
        if (!this.edges.has(k)) this.edges.set(k, new Set());
        this.edges.get(k).add(BigInt(dst));
      },
      unlink: (src, rel, dst) => {
        this.edges.get(`${src}:${rel}`)?.delete(BigInt(dst));
      },
      unlinkAll: (src, rel) => {
        this.edges.delete(`${src}:${rel}`);
      },
      hasEdge: (src, rel, dst) => (this.edges.get(`${src}:${rel}`)?.has(BigInt(dst)) ? 1 : 0),
      flush: () => this.flush(),
      isAlive: (eid) => (this.aliveEntities.has(BigInt(eid)) ? 1 : 0),
      entityCount: () => this.entityCount(),
      queryBegin: () => 0,
      queryEnd: () => undefined,
    };
  }
}

/**
 * Browser `<canvas>` and DOM input host implementing `"grout.window"` and `"grout.input"`.
 */
export class BrowserWindowHost {
  constructor({ width = 960, height = 540, dpr = 1.0, canvas = null } = {}) {
    this.canvas = canvas;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.fbWidth = Math.max(1, Math.round(width * dpr));
    this.fbHeight = Math.max(1, Math.round(height * dpr));
    this.title = "Tess Grout WebGPU Host";
    this.shouldClose = false;
    this.pollCount = 0;

    this.keysDown = new Uint8Array(256);
    this.keysPressed = new Uint8Array(256);
    this.keysRepeated = new Uint8Array(256);
    this.mouseX = width * 0.5;
    this.mouseY = height * 0.5;
    this.mouseButtons = 0;
    this.scrollX = 0;
    this.scrollY = 0;
    this.chars = new Uint32Array(32);
    this.charCount = 0;
    this.cursorShape = 0;
    this.clipboardText = "";

    this._listeners = [];
    if (canvas) {
      this._attachDomEvents(canvas);
    }
  }

  _attachDomEvents(canvas) {
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
      const cw = Math.max(64, Math.floor(rect.width || this.width));
      const ch = Math.max(64, Math.floor(rect.height || this.height));
      this.width = cw;
      this.height = ch;
      this.dpr = dpr;
      this.fbWidth = Math.max(1, Math.floor(cw * dpr));
      this.fbHeight = Math.max(1, Math.floor(ch * dpr));
      if (canvas.width !== this.fbWidth || canvas.height !== this.fbHeight) {
        canvas.width = this.fbWidth;
        canvas.height = this.fbHeight;
      }
    };
    syncSize();

    const mapDomButton = (btn) => (btn === 1 ? 2 : btn === 2 ? 1 : btn);
    const onPointerMove = (e) => {
      const rect = canvas.getBoundingClientRect();
      this.mouseX = e.clientX - rect.left;
      this.mouseY = e.clientY - rect.top;
    };
    const onPointerDown = (e) => {
      onPointerMove(e);
      if (typeof canvas.setPointerCapture === "function") {
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch (_) {}
      }
      const mb = mapDomButton(e.button);
      if (mb >= 0 && mb < 8) {
        this.mouseButtons |= 1 << mb;
      }
    };
    const onPointerUp = (e) => {
      const mb = mapDomButton(e.button);
      if (mb >= 0 && mb < 8) {
        this.mouseButtons &= ~(1 << mb);
      }
    };
    const onWheel = (e) => {
      const mult = e.deltaMode === 1 ? 24.0 : e.deltaMode === 2 ? 320.0 : 1.0;
      this.scrollX += (e.deltaX * mult) / 32.0;
      this.scrollY += (e.deltaY * mult) / 32.0;
      e.preventDefault();
    };
    const onKeyDown = (e) => {
      const kc = domCodeToKeyCode(e.code);
      if (kc > 0 && kc < 256) {
        if (e.repeat) {
          this.keysRepeated[kc] = 1;
        } else if (!this.keysDown[kc]) {
          this.keysPressed[kc] = 1;
        }
        this.keysDown[kc] = 1;
        if (
          e.code === "Space" ||
          e.code === "Tab" ||
          e.code === "Backspace" ||
          e.code === "ArrowUp" ||
          e.code === "ArrowDown" ||
          e.code === "PageUp" ||
          e.code === "PageDown" ||
          e.code === "Home" ||
          e.code === "End"
        ) {
          e.preventDefault();
        }
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey && typeof e.key === "string") {
        const cps = Array.from(e.key);
        if (cps.length === 1) {
          const cp = cps[0].codePointAt(0);
          if (cp >= 0x20 && this.charCount < 32) {
            this.chars[this.charCount++] = cp;
          }
        }
      }
    };
    const onKeyUp = (e) => {
      const kc = domCodeToKeyCode(e.code);
      if (kc > 0 && kc < 256) {
        this.keysDown[kc] = 0;
      }
    };
    const onPaste = (e) => {
      const text = e.clipboardData?.getData("text/plain");
      if (typeof text === "string") {
        this.clipboardText = text;
      }
    };

    const onBlur = () => {
      this.keysDown.fill(0);
      this.mouseButtons = 0;
    };

    const add = (target, ev, fn, opts) => {
      target.addEventListener(ev, fn, opts);
      this._listeners.push(() => target.removeEventListener(ev, fn, opts));
    };
    add(globalThis, "resize", syncSize);
    add(globalThis, "blur", onBlur);
    add(canvas, "pointermove", onPointerMove);
    add(canvas, "pointerdown", onPointerDown);
    add(globalThis, "pointerup", onPointerUp);
    add(canvas, "wheel", onWheel, { passive: false });
    add(globalThis, "keydown", onKeyDown);
    add(globalThis, "keyup", onKeyUp);
    add(globalThis, "paste", onPaste);
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => syncSize());
      ro.observe(canvas);
      this._listeners.push(() => ro.disconnect());
    }
  }

  detach() {
    for (const off of this._listeners) off();
    this._listeners.length = 0;
  }

  setKey(keyCode, down, repeat = false) {
    const idx = keyCode & 0xff;
    if (repeat) {
      this.keysRepeated[idx] = 1;
    } else if (down && !this.keysDown[idx]) {
      this.keysPressed[idx] = 1;
    }
    this.keysDown[idx] = down ? 1 : 0;
  }

  pushChar(cp) {
    if (cp > 0 && this.charCount < 32) {
      this.chars[this.charCount++] = cp >>> 0;
    }
  }

  pushText(str) {
    for (const ch of str) {
      this.pushChar(ch.codePointAt(0));
    }
  }

  setMouseButton(btn, down) {
    if (btn >= 0 && btn < 8) {
      if (down) this.mouseButtons |= 1 << btn;
      else this.mouseButtons &= ~(1 << btn);
    }
  }

  setMousePos(x, y) {
    this.mouseX = x;
    this.mouseY = y;
  }

  endFrameTransitions() {
    this.keysPressed.fill(0);
    this.keysRepeated.fill(0);
    this.scrollX = 0;
    this.scrollY = 0;
    this.charCount = 0;
  }

  windowHandlers(onBuffer) {
    return {
      width: () => this.width >>> 0,
      height: () => this.height >>> 0,
      framebufferWidth: () => this.fbWidth >>> 0,
      framebufferHeight: () => this.fbHeight >>> 0,
      contentScale: () => this.dpr,
      shouldClose: () => (this.shouldClose ? 1 : 0),
      requestClose: () => {
        this.shouldClose = true;
      },
      setTitle: (titleU8) => {
        captureSliceBuffer(titleU8, onBuffer);
        this.title = decodeUtf8(titleU8);
        if (typeof globalThis.document !== "undefined") {
          globalThis.document.title = this.title;
        }
      },
      setCursorShape: (shape) => {
        this.cursorShape = shape >>> 0;
        if (this.canvas) {
          this.canvas.style.cursor = CURSOR_CSS[this.cursorShape] ?? "default";
        }
      },
      setClipboardText: (textU8) => {
        captureSliceBuffer(textU8, onBuffer);
        this.clipboardText = decodeUtf8(textU8);
        if (typeof globalThis.navigator !== "undefined" && globalThis.navigator.clipboard?.writeText) {
          globalThis.navigator.clipboard.writeText(this.clipboardText).catch(() => {});
        }
      },
      clipboardText: (outU8) => {
        captureSliceBuffer(outU8, onBuffer);
        if (!outU8 || outU8.byteLength === 0 || !this.clipboardText) return 0;
        const encoded = TEXT_ENCODER.encode(this.clipboardText);
        const n = Math.min(outU8.byteLength, encoded.byteLength);
        outU8.set(encoded.subarray(0, n));
        return n >>> 0;
      },
      pollEvents: () => {
        this.pollCount += 1;
      },
    };
  }

  inputHandlers() {
    return {
      isKeyDown: (kc) => (kc >= 0 && kc < 256 && this.keysDown[kc] ? 1 : 0),
      isKeyPressed: (kc) => (kc >= 0 && kc < 256 && this.keysPressed[kc] ? 1 : 0),
      isKeyRepeated: (kc) => (kc >= 0 && kc < 256 && this.keysRepeated[kc] ? 1 : 0),
      mouseX: () => this.mouseX,
      mouseY: () => this.mouseY,
      isMouseDown: (btn) => (btn >= 0 && btn < 8 && (this.mouseButtons & (1 << btn)) !== 0 ? 1 : 0),
      scrollX: () => this.scrollX,
      scrollY: () => this.scrollY,
      charCount: () => this.charCount >>> 0,
      charAt: (idx) => (idx >= 0 && idx < this.charCount ? this.chars[idx] >>> 0 : 0),
    };
  }
}

/**
 * WebGPU + Headless implementation of the `"grout.gfx"` boundary capability.
 */
export class WebGpuGfxHost {
  constructor({ naga, device = null, context = null, surfaceFormat = "bgra8unorm", windowHost = null } = {}) {
    this.naga = naga;
    this.device = device;
    this.context = context;
    this.surfaceFormat = surfaceFormat;
    this.windowHost = windowHost;

    this.nextShaderId = 1;
    this.nextBufferId = 1;
    this.nextTextureId = 1;
    this.nextSamplerId = 1;
    this.nextPipelineId = 1;
    this.nextBindGroupId = 1;

    this.shaders = new Map();
    this.buffers = new Map();
    this.textures = new Map();
    this.samplers = new Map();
    this.pipelines = new Map();
    this.bindGroups = new Map();

    this.recordedCommands = [];
    this.drawCount = 0;
    this.dispatchCount = 0;
    this.scissorCount = 0;
    this.textureRegionWrites = 0;
    this.lastClearColor = [0, 0, 0, 1];
    this.lastBufferWrite = new Uint8Array(0);

    this._encoder = null;
    this._renderPass = null;
    this._computePass = null;
    this._activePipelineId = 0;
  }

  _mapBufferUsage(mask) {
    if (typeof GPUBufferUsage === "undefined") return mask;
    let out = 0;
    if (mask & (1 << 0)) out |= GPUBufferUsage.VERTEX;
    if (mask & (1 << 1)) out |= GPUBufferUsage.INDEX;
    if (mask & (1 << 2)) out |= GPUBufferUsage.UNIFORM;
    if (mask & (1 << 3)) out |= GPUBufferUsage.STORAGE;
    if (mask & (1 << 4)) out |= GPUBufferUsage.COPY_SRC;
    if (mask & (1 << 5)) out |= GPUBufferUsage.COPY_DST;
    if (mask & (1 << 6)) out |= GPUBufferUsage.INDIRECT;
    return out || (GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  }

  _mapTextureUsage(mask) {
    if (typeof GPUTextureUsage === "undefined") return mask;
    let out = 0;
    if (mask & (1 << 0)) out |= GPUTextureUsage.TEXTURE_BINDING;
    if (mask & (1 << 1)) out |= GPUTextureUsage.STORAGE_BINDING;
    if (mask & (1 << 2)) out |= GPUTextureUsage.RENDER_ATTACHMENT;
    if (mask & (1 << 3)) out |= GPUTextureUsage.COPY_SRC;
    if (mask & (1 << 4)) out |= GPUTextureUsage.COPY_DST;
    return out || (GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
  }

  _resolveFormat(code) {
    const f = TEXTURE_FORMATS[code] ?? "surface_preferred";
    return f === "surface_preferred" ? this.surfaceFormat : f;
  }

  _blendConfig(blendCode) {
    if (blendCode === 1) {
      return {
        color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      };
    }
    if (blendCode === 2) {
      return {
        color: { srcFactor: "src-alpha", dstFactor: "one", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
      };
    }
    if (blendCode === 3) {
      return {
        color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
      };
    }
    return undefined;
  }

  _compileShader(name, targetCode, spvHash, spvBytes, manifestJson) {
    if (spvBytes.byteLength < 20 || spvBytes.byteLength % 4 !== 0) {
      throw new Error(`Invalid SPIR-V byte length for shader '${name}': ${spvBytes.byteLength}`);
    }
    const dv = new DataView(spvBytes.buffer, spvBytes.byteOffset, spvBytes.byteLength);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x07230203) {
      throw new Error(`Invalid SPIR-V magic for shader '${name}': 0x${magic.toString(16)}`);
    }
    const res = this.naga.spvToWgsl(spvBytes);
    if (!res.ok) {
      throw new Error(`Naga SPIR-V -> WGSL failed for '${name}': ${res.error}`);
    }
    const manifest = manifestJson ? JSON.parse(manifestJson) : {};
    const gpuModule = this.device
      ? this.device.createShaderModule({ label: name, code: res.wgsl })
      : null;

    const stages = manifest.stages ?? manifest.entry_points ?? [];
    const vertEntry = stages.find((s) => s.stage === "vertex")?.name ?? "vert";
    const fragEntry = stages.find((s) => s.stage === "fragment")?.name ?? "frag";
    const compEntry = stages.find((s) => s.stage === "compute")?.name ?? "compMain";

    return {
      name,
      target: targetCode === 1 ? "spirv64" : "spirv32",
      spvHash: BigInt(spvHash),
      spvByteLen: spvBytes.byteLength,
      manifestJson,
      manifest,
      wgsl: res.wgsl,
      gpuModule,
      vertEntry,
      fragEntry,
      compEntry,
      replaceCount: 0,
      alive: true,
    };
  }

  _ensureGpuBindGroup(bgRecord, pipelineRecord) {
    if (!this.device) return null;
    if (bgRecord.gpuBindGroup) return bgRecord.gpuBindGroup;
    if (!pipelineRecord?.gpuPipeline) return null;
    const layout = pipelineRecord.gpuPipeline.getBindGroupLayout(bgRecord.setIndex);
    const entries = bgRecord.entries.map((e) => {
      if (e.kind === 0 || e.kind === 1) {
        const buf = this.buffers.get(e.resourceId);
        if (!buf?.gpuBuffer) throw new Error(`Missing GPU buffer handle ${e.resourceId}`);
        const res = { buffer: buf.gpuBuffer, offset: e.offset };
        if (e.size > 0) res.size = e.size;
        return { binding: e.binding, resource: res };
      }
      if (e.kind === 2) {
        const tex = this.textures.get(e.resourceId);
        if (!tex?.gpuTexture) throw new Error(`Missing GPU texture handle ${e.resourceId}`);
        return { binding: e.binding, resource: tex.gpuTexture.createView() };
      }
      const samp = this.samplers.get(e.resourceId);
      if (!samp?.gpuSampler) throw new Error(`Missing GPU sampler handle ${e.resourceId}`);
      return { binding: e.binding, resource: samp.gpuSampler };
    });
    bgRecord.gpuBindGroup = this.device.createBindGroup({
      label: `grout_bg_${bgRecord.id}`,
      layout,
      entries,
    });
    return bgRecord.gpuBindGroup;
  }

  clearRecordedCommands() {
    this.recordedCommands.length = 0;
    this.drawCount = 0;
    this.dispatchCount = 0;
    this.scissorCount = 0;
    this.textureRegionWrites = 0;
  }

  capabilityHandlers(getBuffer, onBuffer) {
    return {
      registerShader: (nameU8, targetCode, spvHash, spvU8, manifestU8) => {
        captureSliceBuffer(spvU8, onBuffer);
        const name = decodeUtf8(nameU8);
        const spvBytes = spvU8.slice();
        const manifestJson = decodeUtf8(manifestU8);
        const rec = this._compileShader(name, targetCode >>> 0, spvHash, spvBytes, manifestJson);
        const id = this.nextShaderId++;
        rec.id = id;
        this.shaders.set(id, rec);
        return id;
      },

      replaceShader: (handle, spvHash, spvU8, manifestU8) => {
        captureSliceBuffer(spvU8, onBuffer);
        const existing = this.shaders.get(handle >>> 0);
        if (!existing || !existing.alive) return 0;
        const spvBytes = spvU8.slice();
        const manifestJson = decodeUtf8(manifestU8);
        const updated = this._compileShader(
          existing.name,
          existing.target === "spirv64" ? 1 : 0,
          spvHash,
          spvBytes,
          manifestJson,
        );
        updated.id = existing.id;
        updated.replaceCount = existing.replaceCount + 1;
        this.shaders.set(existing.id, updated);
        return 1;
      },

      destroyShader: (handle) => {
        const key = handle >>> 0;
        const s = this.shaders.get(key);
        if (s) {
          s.alive = false;
          this.shaders.delete(key);
        }
      },

      createBuffer: (sizeBytes, usage) => {
        const alignedSize = Math.max(16, Math.ceil((sizeBytes >>> 0) / 16) * 16);
        const id = this.nextBufferId++;
        const gpuBuffer = this.device
          ? this.device.createBuffer({
              label: `grout_buf_${id}`,
              size: alignedSize,
              usage: this._mapBufferUsage(usage >>> 0),
            })
          : null;
        this.buffers.set(id, {
          id,
          sizeBytes: sizeBytes >>> 0,
          alignedSize,
          usage: usage >>> 0,
          gpuBuffer,
          writeCount: 0,
          bytesWritten: 0,
          alive: true,
        });
        return id;
      },

      writeBuffer: (handle, offset, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        const buf = this.buffers.get(handle >>> 0);
        if (!buf || !buf.alive) return;
        const len = dataU8.byteLength;
        buf.writeCount += 1;
        buf.bytesWritten += len;
        if (this.device && buf.gpuBuffer && len > 0) {
          this.device.queue.writeBuffer(buf.gpuBuffer, offset >>> 0, dataU8);
        } else if (!this.device) {
          this.lastBufferWrite = dataU8.slice();
        }
      },

      destroyBuffer: (handle) => {
        const key = handle >>> 0;
        const buf = this.buffers.get(key);
        if (buf) {
          buf.alive = false;
          buf.gpuBuffer?.destroy();
          this.buffers.delete(key);
        }
      },

      createTexture: (descPtr) => {
        const buf = getBuffer();
        const dv = new DataView(buf, descPtr >>> 0, 20);
        const width = dv.getUint32(0, true);
        const height = dv.getUint32(4, true);
        const fmtCode = dv.getUint8(8);
        const usage = dv.getUint32(12, true);
        const mipLevels = Math.max(1, dv.getUint32(16, true));
        const id = this.nextTextureId++;
        const format = this._resolveFormat(fmtCode);
        const gpuTexture = this.device
          ? this.device.createTexture({
              label: `grout_tex_${id}`,
              size: [Math.max(1, width), Math.max(1, height), 1],
              mipLevelCount: mipLevels,
              format,
              usage: this._mapTextureUsage(usage),
            })
          : null;
        this.textures.set(id, { id, width, height, format, usage, mipLevels, gpuTexture, alive: true });
        return id;
      },

      writeTexture: (handle, width, height, pixelsU8) => {
        captureSliceBuffer(pixelsU8, onBuffer);
        const tex = this.textures.get(handle >>> 0);
        if (!tex || !tex.alive) return;
        const bpp = tex.format === "r8unorm" ? 1 : 4;
        if (this.device && tex.gpuTexture && pixelsU8.byteLength > 0) {
          this.device.queue.writeTexture(
            { texture: tex.gpuTexture },
            pixelsU8,
            { bytesPerRow: (width >>> 0) * bpp },
            [width >>> 0, height >>> 0, 1],
          );
        }
      },

      writeTextureRegion: (handle, x, y, width, height, bytesPerRow, pixelsU8) => {
        captureSliceBuffer(pixelsU8, onBuffer);
        const tex = this.textures.get(handle >>> 0);
        if (!tex || !tex.alive) return;
        this.textureRegionWrites += 1;
        if (!this.device) {
          this.recordedCommands.push({
            kind: "write_texture_region",
            handle: handle >>> 0,
            x: x >>> 0,
            y: y >>> 0,
            width: width >>> 0,
            height: height >>> 0,
            bytesPerRow: bytesPerRow >>> 0,
            byteLength: pixelsU8.byteLength,
          });
        }
        if (this.device && tex.gpuTexture && pixelsU8.byteLength > 0 && width > 0 && height > 0) {
          const bpp = tex.format === "r8unorm" ? 1 : tex.format === "rg8unorm" ? 2 : 4;
          const bpr = (bytesPerRow >>> 0) || (width >>> 0) * bpp;
          this.device.queue.writeTexture(
            { texture: tex.gpuTexture, origin: [x >>> 0, y >>> 0, 0] },
            pixelsU8,
            { bytesPerRow: bpr },
            [width >>> 0, height >>> 0, 1],
          );
        }
      },

      writeTextureMip: (handle, mipLevel, width, height, bytesPerRow, pixelsU8) => {
        captureSliceBuffer(pixelsU8, onBuffer);
        const tex = this.textures.get(handle >>> 0);
        if (!tex || !tex.alive) return;
        this.textureMipWrites = (this.textureMipWrites || 0) + 1;
        if (!this.device) {
          this.recordedCommands.push({
            kind: "write_texture_mip",
            handle: handle >>> 0,
            mipLevel: mipLevel >>> 0,
            width: width >>> 0,
            height: height >>> 0,
            bytesPerRow: bytesPerRow >>> 0,
            byteLength: pixelsU8.byteLength,
          });
        }
        if (this.device && tex.gpuTexture && pixelsU8.byteLength > 0 && width > 0 && height > 0) {
          const isBc = tex.format.startsWith("bc");
          const w = width >>> 0;
          const h = height >>> 0;
          const bpp = tex.format === "r8unorm" ? 1 : tex.format === "rg8unorm" ? 2 : tex.format === "rgba16float" ? 8 : tex.format === "rgba32float" ? 16 : 4;
          const bpr = (bytesPerRow >>> 0) || (isBc ? Math.ceil(w / 4) * (tex.format.startsWith("bc1") || tex.format.startsWith("bc4") ? 8 : 16) : w * bpp);
          const copyW = isBc ? Math.max(4, Math.ceil(w / 4) * 4) : w;
          const copyH = isBc ? Math.max(4, Math.ceil(h / 4) * 4) : h;
          this.device.queue.writeTexture(
            { texture: tex.gpuTexture, mipLevel: mipLevel >>> 0 },
            pixelsU8,
            { bytesPerRow: bpr },
            [copyW, copyH, 1],
          );
        }
      },

      destroyTexture: (handle) => {
        const key = handle >>> 0;
        const tex = this.textures.get(key);
        if (tex) {
          tex.alive = false;
          tex.gpuTexture?.destroy();
          this.textures.delete(key);
        }
      },

      createSampler: (packed) => {
        const id = this.nextSamplerId++;
        const minFilter = FILTER_MODES[packed & 0xff] ?? "linear";
        const magFilter = FILTER_MODES[(packed >>> 8) & 0xff] ?? "linear";
        const addressU = ADDRESS_MODES[(packed >>> 16) & 0xff] ?? "clamp-to-edge";
        const addressV = ADDRESS_MODES[(packed >>> 24) & 0xff] ?? "clamp-to-edge";
        const gpuSampler = this.device
          ? this.device.createSampler({
              minFilter,
              magFilter,
              mipmapFilter: minFilter,
              addressModeU: addressU,
              addressModeV: addressV,
            })
          : null;
        this.samplers.set(id, { id, minFilter, magFilter, addressU, addressV, gpuSampler, alive: true });
        return id;
      },

      destroySampler: (handle) => {
        const s = this.samplers.get(handle >>> 0);
        if (s) s.alive = false;
      },

      createRenderPipeline: (descPtr) => {
        const buf = getBuffer();
        const dv = new DataView(buf, descPtr >>> 0, 12);
        const shaderId = dv.getUint32(0, true);
        const formatCode = dv.getUint8(4);
        const topoCode = dv.getUint8(5);
        const blendCode = dv.getUint8(6);
        const cullCode = dv.getUint8(7);
        const depthTest = dv.getUint8(8) !== 0;
        const depthWrite = dv.getUint8(9) !== 0;
        const shader = this.shaders.get(shaderId);
        if (!shader || !shader.alive) {
          throw new Error(`createRenderPipeline: invalid shader handle ${shaderId}`);
        }
        const id = this.nextPipelineId++;
        const format = this._resolveFormat(formatCode);
        const topology = TOPOLOGIES[topoCode] ?? "triangle-list";
        const cullMode = CULL_MODES[cullCode] ?? "none";
        const blend = this._blendConfig(blendCode);
        const useDepth = depthTest || depthWrite;

        const pipeDesc = {
          label: `grout_rpipe_${id}_${shader.name}`,
          layout: "auto",
          vertex: { module: shader.gpuModule, entryPoint: shader.vertEntry },
          fragment: {
            module: shader.gpuModule,
            entryPoint: shader.fragEntry,
            targets: [blend ? { format, blend } : { format }],
          },
          primitive: { topology, cullMode },
        };
        if (useDepth) {
          pipeDesc.depthStencil = {
            format: "depth32float",
            depthWriteEnabled: depthWrite,
            depthCompare: depthTest ? "less" : "always",
          };
        }

        const gpuPipeline = this.device ? this.device.createRenderPipeline(pipeDesc) : null;

        this.pipelines.set(id, {
          id,
          shaderId,
          isCompute: false,
          format,
          topology,
          cullMode,
          depthTest,
          depthWrite,
          useDepth,
          gpuPipeline,
          alive: true,
        });
        return id;
      },

      createComputePipeline: (shaderId) => {
        const shader = this.shaders.get(shaderId >>> 0);
        if (!shader || !shader.alive) {
          throw new Error(`createComputePipeline: invalid shader handle ${shaderId}`);
        }
        const id = this.nextPipelineId++;
        const gpuPipeline = this.device
          ? this.device.createComputePipeline({
              label: `grout_cpipe_${id}_${shader.name}`,
              layout: "auto",
              compute: { module: shader.gpuModule, entryPoint: shader.compEntry },
            })
          : null;
        this.pipelines.set(id, { id, shaderId: shader.id, isCompute: true, gpuPipeline, alive: true });
        return id;
      },

      destroyPipeline: (handle) => {
        const key = handle >>> 0;
        const p = this.pipelines.get(key);
        if (p) {
          p.alive = false;
          this.pipelines.delete(key);
        }
      },

      createBindGroup: (setIndex, entriesPtrOrPair, maybeLen) => {
        const [entriesPtr, entriesLen] = Array.isArray(entriesPtrOrPair)
          ? entriesPtrOrPair
          : [entriesPtrOrPair, maybeLen];
        const buf = getBuffer();
        const count = entriesLen >>> 0;
        const entries = [];
        const base = entriesPtr >>> 0;
        // `BindEntry` is 20 bytes: binding@0(u32), kind@4(u8), resource_id@8(u32), offset@12(u32), size@16(u32).
        for (let i = 0; i < count; i += 1) {
          const dv = new DataView(buf, base + i * 20, 20);
          entries.push({
            binding: dv.getUint32(0, true),
            kind: dv.getUint8(4),
            resourceId: dv.getUint32(8, true),
            offset: dv.getUint32(12, true),
            size: dv.getUint32(16, true),
          });
        }
        const id = this.nextBindGroupId++;
        this.bindGroups.set(id, { id, setIndex: setIndex >>> 0, entries, gpuBindGroup: null, alive: true });
        return id;
      },

      destroyBindGroup: (handle) => {
        const key = handle >>> 0;
        const bg = this.bindGroups.get(key);
        if (bg) {
          bg.alive = false;
          this.bindGroups.delete(key);
        }
      },

      surfaceWidth: () => (this.windowHost ? this.windowHost.fbWidth : 960) >>> 0,
      surfaceHeight: () => (this.windowHost ? this.windowHost.fbHeight : 540) >>> 0,

      beginRenderPass: (descPtr) => {
        const buf = getBuffer();
        const dv = new DataView(buf, descPtr >>> 0, 24);
        const target = dv.getUint32(0, true);
        const loadOp = dv.getUint8(4) === 1 ? "load" : "clear";
        const storeOp = dv.getUint8(5) === 1 ? "discard" : "store";
        const r = dv.getFloat32(8, true);
        const g = dv.getFloat32(12, true);
        const b = dv.getFloat32(16, true);
        const a = dv.getFloat32(20, true);
        this.lastClearColor = [r, g, b, a];
        if (!this.device) {
          this.recordedCommands.push({ kind: "begin_render_pass", target, loadOp, storeOp, clear: [r, g, b, a] });
        }

        if (this.device && this.context) {
          const curTex = target === 0 ? this.context.getCurrentTexture() : this.textures.get(target)?.gpuTexture;
          const view = curTex?.createView();
          if (view) {
            this._scissorEmpty = false;
            this._encoder = this.device.createCommandEncoder();
            const passDesc = {
              colorAttachments: [
                {
                  view,
                  clearValue: { r, g, b, a },
                  loadOp,
                  storeOp,
                },
              ],
            };
            let anyDepth = false;
            for (const p of this.pipelines.values()) {
              if (p.alive && p.useDepth) {
                anyDepth = true;
                break;
              }
            }
            if (anyDepth && target === 0) {
              const dw = Math.max(1, curTex.width || (this.windowHost ? this.windowHost.fbWidth : 960));
              const dh = Math.max(1, curTex.height || (this.windowHost ? this.windowHost.fbHeight : 540));
              if (!this._depthTexture || this._depthW !== dw || this._depthH !== dh) {
                if (this._depthTexture) this._depthTexture.destroy();
                this._depthTexture = this.device.createTexture({
                  label: "grout_canvas_depth32f",
                  size: [dw, dh, 1],
                  format: "depth32float",
                  usage: GPUTextureUsage.RENDER_ATTACHMENT,
                });
                this._depthW = dw;
                this._depthH = dh;
              }
              passDesc.depthStencilAttachment = {
                view: this._depthTexture.createView(),
                depthClearValue: 1.0,
                depthLoadOp: loadOp === "load" ? "load" : "clear",
                depthStoreOp: "store",
              };
            }
            this._renderPass = this._encoder.beginRenderPass(passDesc);
          }
        }
      },

      setPipeline: (pipeId) => {
        this._activePipelineId = pipeId >>> 0;
        if (!this.device) {
          this.recordedCommands.push({ kind: "set_pipeline", pipeId: this._activePipelineId });
        }
        const pipe = this.pipelines.get(this._activePipelineId);
        if (pipe?.gpuPipeline) {
          if (this._renderPass && !pipe.isCompute) this._renderPass.setPipeline(pipe.gpuPipeline);
          if (this._computePass && pipe.isCompute) this._computePass.setPipeline(pipe.gpuPipeline);
        }
      },

      setBindGroup: (setIndex, bgId) => {
        const id = bgId >>> 0;
        if (!this.device) {
          this.recordedCommands.push({ kind: "set_bind_group", setIndex: setIndex >>> 0, bgId: id });
        }
        const bg = this.bindGroups.get(id);
        const pipe = this.pipelines.get(this._activePipelineId);
        if (bg && pipe && this.device) {
          const gbg = this._ensureGpuBindGroup(bg, pipe);
          if (gbg) {
            if (this._renderPass) this._renderPass.setBindGroup(setIndex >>> 0, gbg);
            if (this._computePass) this._computePass.setBindGroup(setIndex >>> 0, gbg);
          }
        }
      },

      setPushConstants: (offset, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        if (!this.device) {
          this.recordedCommands.push({ kind: "set_push_constants", offset: offset >>> 0, len: dataU8.byteLength });
        }
      },

      setVertexBuffer: (slot, bufId, offset) => {
        if (!this.device) {
          this.recordedCommands.push({ kind: "set_vertex_buffer", slot: slot >>> 0, bufId: bufId >>> 0, offset: offset >>> 0 });
        }
        const buf = this.buffers.get(bufId >>> 0);
        if (this._renderPass && buf?.gpuBuffer) {
          this._renderPass.setVertexBuffer(slot >>> 0, buf.gpuBuffer, offset >>> 0);
        }
      },

      setScissorRect: (x, y, width, height) => {
        const sx = x >>> 0;
        const sy = y >>> 0;
        const sw = width >>> 0;
        const sh = height >>> 0;
        this.scissorCount += 1;
        if (!this.device) {
          this.recordedCommands.push({ kind: "set_scissor_rect", x: sx, y: sy, width: sw, height: sh });
        }
        if (this._renderPass) {
          const fbW = this.windowHost ? this.windowHost.fbWidth : 960;
          const fbH = this.windowHost ? this.windowHost.fbHeight : 540;
          const cx = Math.min(sx, fbW);
          const cy = Math.min(sy, fbH);
          const cw = Math.min(sw, Math.max(0, fbW - cx));
          const ch = Math.min(sh, Math.max(0, fbH - cy));
          this._scissorEmpty = cw === 0 || ch === 0;
          if (!this._scissorEmpty) {
            this._renderPass.setScissorRect(cx, cy, cw, ch);
          }
        }
      },

      draw: (vc, ic, fv, fi) => {
        this.drawCount += 1;
        if (!this.device) {
          this.recordedCommands.push({
            kind: "draw",
            vertexCount: vc >>> 0,
            instanceCount: ic >>> 0,
            firstVertex: fv >>> 0,
            firstInstance: fi >>> 0,
          });
        }
        if (this._renderPass && !this._scissorEmpty && (ic >>> 0) > 0) {
          this._renderPass.draw(vc >>> 0, ic >>> 0, fv >>> 0, fi >>> 0);
        }
      },

      endRenderPass: () => {
        if (!this.device) {
          this.recordedCommands.push({ kind: "end_render_pass" });
        }
        if (this._renderPass) {
          this._renderPass.end();
          this._renderPass = null;
        }
        if (this._encoder && this.device) {
          this.device.queue.submit([this._encoder.finish()]);
          this._encoder = null;
        }
      },

      beginComputePass: () => {
        if (!this.device) {
          this.recordedCommands.push({ kind: "begin_compute_pass" });
        }
        if (this.device) {
          this._encoder = this.device.createCommandEncoder();
          this._computePass = this._encoder.beginComputePass();
        }
      },

      dispatch: (wx, wy, wz) => {
        this.dispatchCount += 1;
        if (!this.device) {
          this.recordedCommands.push({ kind: "dispatch", wx: wx >>> 0, wy: wy >>> 0, wz: wz >>> 0 });
        }
        if (this._computePass) {
          this._computePass.dispatchWorkgroups(wx >>> 0, wy >>> 0, wz >>> 0);
        }
      },

      endComputePass: () => {
        if (!this.device) {
          this.recordedCommands.push({ kind: "end_compute_pass" });
        }
        if (this._computePass) {
          this._computePass.end();
          this._computePass = null;
        }
        if (this._encoder && this.device) {
          this.device.queue.submit([this._encoder.finish()]);
          this._encoder = null;
        }
      },
    };
  }
}

/**
 * WebGL2 (GLSL ES 300) + Headless fallback implementation of the `"grout.gfx"` boundary capability.
 *
 * Translates the exact same embedded `.spirv32` shaders via `naga.wasm` (`spvToGlsl`) so
 * browsers without WebGPU (Firefox/Safari/older Linux drivers) run `demo_mod.wasm` and
 * `ui_demo_mod.wasm` seamlessly with zero hand-written GLSL shaders.
 */
export class WebGl2GfxHost {
  constructor({ naga, gl = null, windowHost = null } = {}) {
    this.naga = naga;
    this.gl = gl;
    this.windowHost = windowHost;
    this.backend = "webgl2";

    this.nextShaderId = 1;
    this.nextBufferId = 1;
    this.nextTextureId = 1;
    this.nextSamplerId = 1;
    this.nextPipelineId = 1;
    this.nextBindGroupId = 1;

    this.shaders = new Map();
    this.buffers = new Map();
    this.textures = new Map();
    this.samplers = new Map();
    this.pipelines = new Map();
    this.bindGroups = new Map();

    this.recordedCommands = [];
    this.drawCount = 0;
    this.dispatchCount = 0;
    this.scissorCount = 0;
    this.textureRegionWrites = 0;
    this.lastClearColor = [0, 0, 0, 1];
    this.lastBufferWrite = new Uint8Array(0);

    this._activePipelineId = 0;
    this._emptyVao = gl ? gl.createVertexArray() : null;
  }

  _glTopology(topo) {
    const gl = this.gl;
    if (!gl) return 4;
    if (topo === "triangle-strip") return gl.TRIANGLE_STRIP;
    if (topo === "line-list") return gl.LINES;
    if (topo === "point-list") return gl.POINTS;
    return gl.TRIANGLES;
  }

  _compileGlShader(stage, source, label) {
    const gl = this.gl;
    const sh = gl.createShader(stage);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || "unknown GLSL compile error";
      gl.deleteShader(sh);
      throw new Error(`WebGL2 shader compile failed (${label}):\n${log}\n---\n${source}`);
    }
    return sh;
  }

  _parseGlslUniformBlockBindings(vertGlsl, fragGlsl) {
    // Naga emits separate GLSL ES 300 uniform blocks per stage when both vertex and fragment
    // shaders access the same SPIR-V `@group(G) @binding(B)` UBO (e.g. `type_7_block_0Vertex`
    // wrapping `_group_0_binding_0_vs` and `type_7_block_0Fragment` wrapping `_group_0_binding_0_fs`).
    // Map each GLSL block name back to its canonical `${group}:${binding}` key so both stages
    // bind to the same WebGL2 UBO binding point.
    const map = new Map();
    const re = /uniform\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{[^}]*?_group_(\d+)_binding_(\d+)_(?:vs|fs)\b/g;
    for (const src of [vertGlsl, fragGlsl]) {
      let m;
      while ((m = re.exec(src)) !== null) {
        map.set(m[1], `${m[2]}:${m[3]}`);
      }
    }
    return map;
  }

  _linkGlProgram(vertGlsl, fragGlsl, label) {
    const gl = this.gl;
    if (!gl) return { program: null, uboCount: 0, uboSlots: new Map(), samplerLocs: [] };
    const vs = this._compileGlShader(gl.VERTEX_SHADER, vertGlsl, `${label}:vert`);
    const fs = this._compileGlShader(gl.FRAGMENT_SHADER, fragGlsl, `${label}:frag`);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || "unknown GLSL link error";
      gl.deleteProgram(prog);
      throw new Error(`WebGL2 program link failed (${label}):\n${log}`);
    }

    const blockBindingMap = this._parseGlslUniformBlockBindings(vertGlsl, fragGlsl);
    const uboSlots = new Map();
    let nextUboSlot = 0;
    const uboCount = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORM_BLOCKS) || 0;
    for (let i = 0; i < uboCount; i += 1) {
      const blockName = typeof gl.getActiveUniformBlockName === "function"
        ? gl.getActiveUniformBlockName(prog, i) || ""
        : "";
      const key = blockBindingMap.get(blockName);
      let slot;
      if (key !== undefined) {
        if (uboSlots.has(key)) {
          slot = uboSlots.get(key);
        } else {
          slot = nextUboSlot;
          nextUboSlot += 1;
          uboSlots.set(key, slot);
        }
      } else {
        slot = nextUboSlot;
        nextUboSlot += 1;
      }
      gl.uniformBlockBinding(prog, i, slot);
    }

    const samplerLocs = [];
    const uniformCount = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) || 0;
    gl.useProgram(prog);
    for (let i = 0; i < uniformCount; i += 1) {
      const info = gl.getActiveUniform(prog, i);
      if (info && info.type === gl.SAMPLER_2D) {
        const loc = gl.getUniformLocation(prog, info.name);
        if (loc !== null) {
          gl.uniform1i(loc, samplerLocs.length);
          samplerLocs.push(loc);
        }
      }
    }
    const firstInstLoc = gl.getUniformLocation(prog, "naga_vs_first_instance");
    gl.useProgram(null);
    return { program: prog, uboCount, uboSlots, samplerLocs, firstInstLoc };
  }

  _compileShader(name, targetCode, spvHash, spvBytes, manifestJson) {
    if (spvBytes.byteLength < 20 || spvBytes.byteLength % 4 !== 0) {
      throw new Error(`Invalid SPIR-V byte length for shader '${name}': ${spvBytes.byteLength}`);
    }
    const dv = new DataView(spvBytes.buffer, spvBytes.byteOffset, spvBytes.byteLength);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x07230203) {
      throw new Error(`Invalid SPIR-V magic for shader '${name}': 0x${magic.toString(16)}`);
    }
    const manifest = manifestJson ? JSON.parse(manifestJson) : {};
    const stages = manifest.stages ?? manifest.entry_points ?? [];
    const vertEntry = stages.find((s) => s.stage === "vertex")?.name ?? "vert";
    const fragEntry = stages.find((s) => s.stage === "fragment")?.name ?? "frag";

    const vRes = this.naga.spvToGlsl(spvBytes, "vertex", vertEntry);
    if (!vRes.ok) {
      throw new Error(`Naga SPIR-V -> GLSL ES 300 vertex failed for '${name}': ${vRes.error}`);
    }
    const fRes = this.naga.spvToGlsl(spvBytes, "fragment", fragEntry);
    if (!fRes.ok) {
      throw new Error(`Naga SPIR-V -> GLSL ES 300 fragment failed for '${name}': ${fRes.error}`);
    }

    // Grout portable shaders emit WebGPU/OpenGL Y-up NDC (`+1` = top, `-1` = bottom); keep Naga's Z
    // `[0,1] -> [-1,1]` clip-space remap while preserving Y orientation so WebGL2 matches WebGPU.
    const vertGlsl = vRes.glsl.replace(
      "gl_Position.yz = vec2(-gl_Position.y,",
      "gl_Position.yz = vec2(gl_Position.y,",
    );
    const linked = this._linkGlProgram(vertGlsl, fRes.glsl, name);

    return {
      name,
      target: targetCode === 1 ? "spirv64" : "spirv32",
      spvHash: BigInt(spvHash),
      spvByteLen: spvBytes.byteLength,
      manifestJson,
      manifest,
      wgsl: `// Vertex (GLSL ES 300)\n${vertGlsl}\n// Fragment (GLSL ES 300)\n${fRes.glsl}`,
      vertGlsl,
      fragGlsl: fRes.glsl,
      glProgram: linked.program,
      uboSlots: linked.uboSlots,
      firstInstLoc: linked.firstInstLoc,
      vertEntry,
      fragEntry,
      replaceCount: 0,
      alive: true,
    };
  }

  clearRecordedCommands() {
    this.recordedCommands.length = 0;
    this.drawCount = 0;
    this.dispatchCount = 0;
    this.scissorCount = 0;
    this.textureRegionWrites = 0;
  }

  capabilityHandlers(getBuffer, onBuffer) {
    return {
      registerShader: (nameU8, targetCode, spvHash, spvU8, manifestU8) => {
        captureSliceBuffer(spvU8, onBuffer);
        const name = decodeUtf8(nameU8);
        const spvBytes = spvU8.slice();
        const manifestJson = decodeUtf8(manifestU8);
        const rec = this._compileShader(name, targetCode >>> 0, spvHash, spvBytes, manifestJson);
        const id = this.nextShaderId++;
        rec.id = id;
        this.shaders.set(id, rec);
        return id;
      },

      replaceShader: (handle, spvHash, spvU8, manifestU8) => {
        captureSliceBuffer(spvU8, onBuffer);
        const existing = this.shaders.get(handle >>> 0);
        if (!existing || !existing.alive) return 0;
        const spvBytes = spvU8.slice();
        const manifestJson = decodeUtf8(manifestU8);
        const updated = this._compileShader(
          existing.name,
          existing.target === "spirv64" ? 1 : 0,
          spvHash,
          spvBytes,
          manifestJson,
        );
        if (this.gl && existing.glProgram) {
          this.gl.deleteProgram(existing.glProgram);
        }
        updated.id = existing.id;
        updated.replaceCount = existing.replaceCount + 1;
        this.shaders.set(existing.id, updated);
        return 1;
      },

      destroyShader: (handle) => {
        const s = this.shaders.get(handle >>> 0);
        if (s) {
          s.alive = false;
          if (this.gl && s.glProgram) {
            this.gl.deleteProgram(s.glProgram);
            s.glProgram = null;
          }
        }
      },

      createBuffer: (sizeBytes, usage) => {
        const alignedSize = Math.max(16, Math.ceil((sizeBytes >>> 0) / 16) * 16);
        const id = this.nextBufferId++;
        let glBuffer = null;
        if (this.gl) {
          glBuffer = this.gl.createBuffer();
          this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, glBuffer);
          this.gl.bufferData(this.gl.UNIFORM_BUFFER, alignedSize, this.gl.DYNAMIC_DRAW);
          this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, null);
        }
        this.buffers.set(id, {
          id,
          sizeBytes: sizeBytes >>> 0,
          alignedSize,
          usage: usage >>> 0,
          glBuffer,
          writeCount: 0,
          bytesWritten: 0,
          alive: true,
        });
        return id;
      },

      writeBuffer: (handle, offset, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        const buf = this.buffers.get(handle >>> 0);
        if (!buf || !buf.alive) return;
        const len = dataU8.byteLength;
        buf.writeCount += 1;
        buf.bytesWritten += len;
        if (this.gl && buf.glBuffer && len > 0) {
          this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, buf.glBuffer);
          this.gl.bufferSubData(this.gl.UNIFORM_BUFFER, offset >>> 0, dataU8);
          this.gl.bindBuffer(this.gl.UNIFORM_BUFFER, null);
        } else if (!this.gl) {
          this.lastBufferWrite = dataU8.slice();
        }
      },

      destroyBuffer: (handle) => {
        const buf = this.buffers.get(handle >>> 0);
        if (buf) {
          buf.alive = false;
          if (this.gl && buf.glBuffer) {
            this.gl.deleteBuffer(buf.glBuffer);
            buf.glBuffer = null;
          }
        }
      },

      createTexture: (descPtr) => {
        const buf = getBuffer();
        const dv = new DataView(buf, descPtr >>> 0, 20);
        const width = Math.max(1, dv.getUint32(0, true));
        const height = Math.max(1, dv.getUint32(4, true));
        const fmtCode = dv.getUint8(8);
        const usage = dv.getUint32(12, true);
        const mipLevels = Math.max(1, dv.getUint32(16, true));
        const format = TEXTURE_FORMATS[fmtCode] ?? "rgba8unorm";
        const id = this.nextTextureId++;
        let glTexture = null;
        if (this.gl) {
          const gl = this.gl;
          glTexture = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, glTexture);
          const internalFmt = format === "r8unorm" ? gl.R8 : gl.RGBA8;
          gl.texStorage2D(gl.TEXTURE_2D, mipLevels, internalFmt, width, height);
          gl.bindTexture(gl.TEXTURE_2D, null);
        }
        this.textures.set(id, { id, width, height, format, usage, mipLevels, glTexture, alive: true });
        return id;
      },

      writeTexture: (handle, width, height, pixelsU8) => {
        captureSliceBuffer(pixelsU8, onBuffer);
        const tex = this.textures.get(handle >>> 0);
        if (!tex || !tex.alive) return;
        if (this.gl && tex.glTexture && pixelsU8.byteLength > 0) {
          const gl = this.gl;
          const glFmt = tex.format === "r8unorm" ? gl.RED : gl.RGBA;
          gl.bindTexture(gl.TEXTURE_2D, tex.glTexture);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width >>> 0, height >>> 0, glFmt, gl.UNSIGNED_BYTE, pixelsU8);
          gl.bindTexture(gl.TEXTURE_2D, null);
        }
      },

      writeTextureRegion: (handle, x, y, width, height, bytesPerRow, pixelsU8) => {
        captureSliceBuffer(pixelsU8, onBuffer);
        const tex = this.textures.get(handle >>> 0);
        if (!tex || !tex.alive) return;
        this.textureRegionWrites += 1;
        if (!this.gl) {
          this.recordedCommands.push({
            kind: "write_texture_region",
            handle: handle >>> 0,
            x: x >>> 0,
            y: y >>> 0,
            width: width >>> 0,
            height: height >>> 0,
            bytesPerRow: bytesPerRow >>> 0,
            byteLength: pixelsU8.byteLength,
          });
        }
        if (this.gl && tex.glTexture && pixelsU8.byteLength > 0 && width > 0 && height > 0) {
          const gl = this.gl;
          const isR8 = tex.format === "r8unorm";
          const bpp = isR8 ? 1 : 4;
          const glFmt = isR8 ? gl.RED : gl.RGBA;
          const rowPixels = bytesPerRow > 0 ? Math.floor((bytesPerRow >>> 0) / bpp) : 0;
          gl.bindTexture(gl.TEXTURE_2D, tex.glTexture);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, rowPixels === (width >>> 0) ? 0 : rowPixels);
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            x >>> 0,
            y >>> 0,
            width >>> 0,
            height >>> 0,
            glFmt,
            gl.UNSIGNED_BYTE,
            pixelsU8,
          );
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
          gl.bindTexture(gl.TEXTURE_2D, null);
        }
      },

      writeTextureMip: (handle, mipLevel, width, height, bytesPerRow, pixelsU8) => {
        captureSliceBuffer(pixelsU8, onBuffer);
        const tex = this.textures.get(handle >>> 0);
        if (!tex || !tex.alive) return;
        this.textureMipWrites = (this.textureMipWrites || 0) + 1;
        if (!this.gl) {
          this.recordedCommands.push({
            kind: "write_texture_mip",
            handle: handle >>> 0,
            mipLevel: mipLevel >>> 0,
            width: width >>> 0,
            height: height >>> 0,
            bytesPerRow: bytesPerRow >>> 0,
            byteLength: pixelsU8.byteLength,
          });
        }
        if (this.gl && tex.glTexture && pixelsU8.byteLength > 0 && width > 0 && height > 0) {
          const gl = this.gl;
          const isR8 = tex.format === "r8unorm";
          const isRG8 = tex.format === "rg8unorm";
          const bpp = isR8 ? 1 : isRG8 ? 2 : 4;
          const glFmt = isR8 ? gl.RED : isRG8 ? gl.RG : gl.RGBA;
          const rowPixels = bytesPerRow > 0 ? Math.floor((bytesPerRow >>> 0) / bpp) : 0;
          gl.bindTexture(gl.TEXTURE_2D, tex.glTexture);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, rowPixels === (width >>> 0) ? 0 : rowPixels);
          gl.texSubImage2D(
            gl.TEXTURE_2D,
            mipLevel >>> 0,
            0,
            0,
            width >>> 0,
            height >>> 0,
            glFmt,
            gl.UNSIGNED_BYTE,
            pixelsU8,
          );
          gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
          gl.bindTexture(gl.TEXTURE_2D, null);
        }
      },

      destroyTexture: (handle) => {
        const key = handle >>> 0;
        const tex = this.textures.get(key);
        if (tex) {
          tex.alive = false;
          if (this.gl && tex.glTexture) {
            this.gl.deleteTexture(tex.glTexture);
            tex.glTexture = null;
          }
          this.textures.delete(key);
        }
      },

      createSampler: (packed) => {
        const id = this.nextSamplerId++;
        const minFilter = FILTER_MODES[packed & 0xff] ?? "linear";
        const magFilter = FILTER_MODES[(packed >>> 8) & 0xff] ?? "linear";
        const addressU = ADDRESS_MODES[(packed >>> 16) & 0xff] ?? "clamp-to-edge";
        const addressV = ADDRESS_MODES[(packed >>> 24) & 0xff] ?? "clamp-to-edge";
        let glSampler = null;
        if (this.gl) {
          const gl = this.gl;
          const mapWrap = (m) =>
            m === "repeat" ? gl.REPEAT : m === "mirror-repeat" ? gl.MIRRORED_REPEAT : gl.CLAMP_TO_EDGE;
          glSampler = gl.createSampler();
          gl.samplerParameteri(
            glSampler,
            gl.TEXTURE_MIN_FILTER,
            minFilter === "nearest" ? gl.NEAREST_MIPMAP_NEAREST : gl.LINEAR_MIPMAP_LINEAR,
          );
          gl.samplerParameteri(glSampler, gl.TEXTURE_MAG_FILTER, magFilter === "nearest" ? gl.NEAREST : gl.LINEAR);
          gl.samplerParameteri(glSampler, gl.TEXTURE_WRAP_S, mapWrap(addressU));
          gl.samplerParameteri(glSampler, gl.TEXTURE_WRAP_T, mapWrap(addressV));
        }
        this.samplers.set(id, { id, minFilter, magFilter, addressU, addressV, glSampler, alive: true });
        return id;
      },

      destroySampler: (handle) => {
        const key = handle >>> 0;
        const s = this.samplers.get(key);
        if (s) {
          s.alive = false;
          if (this.gl && s.glSampler) {
            this.gl.deleteSampler(s.glSampler);
            s.glSampler = null;
          }
          this.samplers.delete(key);
        }
      },

      createRenderPipeline: (descPtr) => {
        const buf = getBuffer();
        const dv = new DataView(buf, descPtr >>> 0, 12);
        const shaderId = dv.getUint32(0, true);
        const topoCode = dv.getUint8(5);
        const blendCode = dv.getUint8(6);
        const cullCode = dv.getUint8(7);
        const depthTest = dv.getUint8(8) !== 0;
        const depthWrite = dv.getUint8(9) !== 0;
        const shader = this.shaders.get(shaderId);
        if (!shader || !shader.alive) {
          throw new Error(`createRenderPipeline (WebGL2): invalid shader handle ${shaderId}`);
        }
        const id = this.nextPipelineId++;
        const topology = TOPOLOGIES[topoCode] ?? "triangle-list";
        const cullMode = CULL_MODES[cullCode] ?? "none";
        this.pipelines.set(id, {
          id,
          shaderId,
          isCompute: false,
          topology,
          blendCode,
          cullMode,
          depthTest,
          depthWrite,
          glProgram: shader.glProgram,
          uboSlots: shader.uboSlots,
          firstInstLoc: shader.firstInstLoc,
          alive: true,
        });
        return id;
      },

      createComputePipeline: () => {
        throw new Error("Compute pipelines are not supported on the WebGL2 fallback backend");
      },

      destroyPipeline: (handle) => {
        const key = handle >>> 0;
        const p = this.pipelines.get(key);
        if (p) {
          p.alive = false;
          this.pipelines.delete(key);
        }
      },

      createBindGroup: (setIndex, entriesPtrOrPair, maybeLen) => {
        const [entriesPtr, entriesLen] = Array.isArray(entriesPtrOrPair)
          ? entriesPtrOrPair
          : [entriesPtrOrPair, maybeLen];
        const buf = getBuffer();
        const count = entriesLen >>> 0;
        const entries = [];
        const base = entriesPtr >>> 0;
        for (let i = 0; i < count; i += 1) {
          const dv = new DataView(buf, base + i * 20, 20);
          entries.push({
            binding: dv.getUint32(0, true),
            kind: dv.getUint8(4),
            resourceId: dv.getUint32(8, true),
            offset: dv.getUint32(12, true),
            size: dv.getUint32(16, true),
          });
        }
        const id = this.nextBindGroupId++;
        this.bindGroups.set(id, { id, setIndex: setIndex >>> 0, entries, alive: true });
        return id;
      },

      destroyBindGroup: (handle) => {
        const key = handle >>> 0;
        const bg = this.bindGroups.get(key);
        if (bg) {
          bg.alive = false;
          this.bindGroups.delete(key);
        }
      },

      surfaceWidth: () => (this.windowHost ? this.windowHost.fbWidth : 960) >>> 0,
      surfaceHeight: () => (this.windowHost ? this.windowHost.fbHeight : 540) >>> 0,

      beginRenderPass: (descPtr) => {
        const buf = getBuffer();
        const dv = new DataView(buf, descPtr >>> 0, 24);
        const target = dv.getUint32(0, true);
        const loadOp = dv.getUint8(4) === 1 ? "load" : "clear";
        const storeOp = dv.getUint8(5) === 1 ? "discard" : "store";
        const r = dv.getFloat32(8, true);
        const g = dv.getFloat32(12, true);
        const b = dv.getFloat32(16, true);
        const a = dv.getFloat32(20, true);
        this.lastClearColor = [r, g, b, a];
        if (!this.gl) {
          this.recordedCommands.push({ kind: "begin_render_pass", target, loadOp, storeOp, clear: [r, g, b, a] });
          return;
        }
        const gl = this.gl;
        const fbW = this.windowHost ? this.windowHost.fbWidth : gl.drawingBufferWidth;
        const fbH = this.windowHost ? this.windowHost.fbHeight : gl.drawingBufferHeight;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, fbW, fbH);
        gl.disable(gl.SCISSOR_TEST);
        if (loadOp === "clear") {
          gl.depthMask(true);
          gl.clearColor(r, g, b, a);
          gl.clearDepth(1.0);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        }
      },

      setPipeline: (pipeId) => {
        this._activePipelineId = pipeId >>> 0;
        if (!this.gl) {
          this.recordedCommands.push({ kind: "set_pipeline", pipeId: this._activePipelineId });
          return;
        }
        const pipe = this.pipelines.get(this._activePipelineId);
        if (!pipe?.glProgram) return;
        const gl = this.gl;
        gl.useProgram(pipe.glProgram);
        if (this._emptyVao) gl.bindVertexArray(this._emptyVao);
        if (pipe.blendCode === 1) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        } else if (pipe.blendCode === 2) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
        } else if (pipe.blendCode === 3) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        } else {
          gl.disable(gl.BLEND);
        }
        if (pipe.cullMode === "none") {
          gl.disable(gl.CULL_FACE);
        } else {
          gl.enable(gl.CULL_FACE);
          gl.cullFace(pipe.cullMode === "front" ? gl.FRONT : gl.BACK);
        }
        if (pipe.depthTest) {
          gl.enable(gl.DEPTH_TEST);
          gl.depthFunc(gl.LESS);
        } else {
          gl.disable(gl.DEPTH_TEST);
        }
        gl.depthMask(Boolean(pipe.depthWrite));
      },

      setBindGroup: (setIndex, bgId) => {
        const id = bgId >>> 0;
        if (!this.gl) {
          this.recordedCommands.push({ kind: "set_bind_group", setIndex: setIndex >>> 0, bgId: id });
          return;
        }
        const bg = this.bindGroups.get(id);
        if (!bg) return;
        const gl = this.gl;
        const pipe = this.pipelines.get(this._activePipelineId);
        const uboSlots = pipe?.uboSlots;
        const groupIdx = setIndex >>> 0;
        let uboSlot = 0;
        let texSlot = 0;
        let sampSlot = 0;
        for (const e of bg.entries) {
          if (e.kind === 0) {
            const buf = this.buffers.get(e.resourceId);
            if (buf?.glBuffer) {
              const sz = e.size > 0 ? e.size : buf.alignedSize - e.offset;
              const mapped = uboSlots?.get(`${groupIdx}:${e.binding}`);
              const slot = mapped !== undefined ? mapped : uboSlot;
              gl.bindBufferRange(gl.UNIFORM_BUFFER, slot, buf.glBuffer, e.offset, sz);
              uboSlot += 1;
            }
          } else if (e.kind === 2) {
            const tex = this.textures.get(e.resourceId);
            if (tex?.glTexture) {
              gl.activeTexture(gl.TEXTURE0 + texSlot);
              gl.bindTexture(gl.TEXTURE_2D, tex.glTexture);
              texSlot += 1;
            }
          } else if (e.kind === 3) {
            const samp = this.samplers.get(e.resourceId);
            if (samp?.glSampler) {
              gl.bindSampler(sampSlot, samp.glSampler);
              sampSlot += 1;
            }
          }
        }
      },

      setPushConstants: (offset, dataU8) => {
        captureSliceBuffer(dataU8, onBuffer);
        if (!this.gl) {
          this.recordedCommands.push({ kind: "set_push_constants", offset: offset >>> 0, len: dataU8.byteLength });
        }
      },

      setVertexBuffer: (slot, bufId, offset) => {
        if (!this.gl) {
          this.recordedCommands.push({ kind: "set_vertex_buffer", slot: slot >>> 0, bufId: bufId >>> 0, offset: offset >>> 0 });
        }
      },

      setScissorRect: (x, y, width, height) => {
        const sx = x >>> 0;
        const sy = y >>> 0;
        const sw = width >>> 0;
        const sh = height >>> 0;
        this.scissorCount += 1;
        if (!this.gl) {
          this.recordedCommands.push({ kind: "set_scissor_rect", x: sx, y: sy, width: sw, height: sh });
          return;
        }
        const gl = this.gl;
        const fbW = this.windowHost ? this.windowHost.fbWidth : gl.drawingBufferWidth;
        const fbH = this.windowHost ? this.windowHost.fbHeight : gl.drawingBufferHeight;
        const cx = Math.min(sx, fbW);
        const cy = Math.min(sy, fbH);
        const cw = Math.min(sw, Math.max(0, fbW - cx));
        const ch = Math.min(sh, Math.max(0, fbH - cy));
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(cx, Math.max(0, fbH - cy - ch), cw, ch);
      },

      draw: (vc, ic, fv, fi) => {
        this.drawCount += 1;
        if (!this.gl) {
          this.recordedCommands.push({
            kind: "draw",
            vertexCount: vc >>> 0,
            instanceCount: ic >>> 0,
            firstVertex: fv >>> 0,
            firstInstance: fi >>> 0,
          });
          return;
        }
        const pipe = this.pipelines.get(this._activePipelineId);
        if (!pipe) return;
        if (pipe.firstInstLoc !== null && pipe.firstInstLoc !== undefined) {
          this.gl.uniform1ui(pipe.firstInstLoc, fi >>> 0);
        }
        const instCount = ic >>> 0;
        if (instCount === 0) return;
        const mode = this._glTopology(pipe.topology);
        this.gl.drawArraysInstanced(mode, fv >>> 0, vc >>> 0, instCount);
      },

      endRenderPass: () => {
        if (!this.gl) {
          this.recordedCommands.push({ kind: "end_render_pass" });
          return;
        }
        this.gl.disable(this.gl.SCISSOR_TEST);
      },

      beginComputePass: () => {},
      dispatch: () => {},
      endComputePass: () => {},
    };
  }
}

/**
 * Portable browser (`AudioWorklet`) and headless/Node.js audio host implementing `"grout.audio"`.
 *
 * Runs the exact same freestanding pure-Tess `grout_audio_mixer.wasm` compiled from
 * `grout/src/audio/web_mixer_entry.tess`, keeping desktop and web mixing bit-for-bit identical.
 */
export class WebAudioHost {
  constructor({ sampleRate = 48000, wasmBytes = null, workletUrl = "./audio_worklet.mjs", headless = false, deferInit = false } = {}) {
    this.sampleRate = sampleRate >>> 0;
    this.wasmBytes = wasmBytes;
    this.workletUrl = workletUrl;
    this.headless = headless;
    this.exports = null;
    this.memory = null;
    this.renderPtr = 0;
    this.audioCtx = null;
    this.workletNode = null;
    this.workletReady = false;
    this._gestureAttached = false;
    this._onGesture = null;

    if (wasmBytes && !deferInit) {
      this._initLocalWasm(wasmBytes, this.sampleRate);
    }
  }

  _initLocalWasm(wasmBytes, sr) {
    const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, {});
    this._bindWasmInstance(inst, sr);
  }

  async initAsync() {
    if (!this.wasmBytes || this.exports) return;
    const bytes = this.wasmBytes instanceof Uint8Array ? this.wasmBytes : new Uint8Array(this.wasmBytes);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    this._bindWasmInstance(instance, this.sampleRate);
  }

  _bindWasmInstance(inst, sr) {
    this.exports = inst.exports;
    this.memory = inst.exports.memory;
    this.exports.grout_audio_init(sr >>> 0);
    this.renderPtr = this.exports.grout_audio_render_buf_ptr() >>> 0;
    this.sampleRate = this.exports.grout_audio_sample_rate() >>> 0;
  }

  async attachBrowserAudio() {
    if (this.headless || typeof AudioContext === "undefined" || !this.wasmBytes) return false;
    if (this.audioCtx) return true;
    try {
      const ctx = new AudioContext();
      this.audioCtx = ctx;
      this.sampleRate = ctx.sampleRate >>> 0;
      if (this.exports) {
        this.exports.grout_audio_init(this.sampleRate);
        this.renderPtr = this.exports.grout_audio_render_buf_ptr() >>> 0;
      }
      await ctx.audioWorklet.addModule(this.workletUrl);
      const copy = new Uint8Array(this.wasmBytes).buffer;
      const node = new AudioWorkletNode(ctx, "grout-audio-worklet", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { wasmBytes: copy },
      });
      node.connect(ctx.destination);
      node.port.onmessage = (ev) => {
        if (ev.data?.type === "ready") this.workletReady = true;
      };
      this.workletNode = node;
      this._attachUnlockGesture();
      return true;
    } catch (_) {
      return false;
    }
  }

  _attachUnlockGesture() {
    if (this._gestureAttached || typeof window === "undefined") return;
    this._gestureAttached = true;
    this._onGesture = () => {
      if (this.audioCtx && this.audioCtx.state === "suspended") {
        this.audioCtx.resume().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", this._onGesture, { passive: true });
    window.addEventListener("keydown", this._onGesture, { passive: true });
  }

  _postWorklet(msg, transfer = []) {
    if (this.workletNode) {
      this.workletNode.port.postMessage(msg, transfer);
    }
  }

  _stageLocal(u8) {
    if (!this.exports || !this.memory || u8.byteLength === 0) return 0;
    const ptr = this.exports.grout_audio_alloc(u8.byteLength >>> 0) >>> 0;
    if (ptr === 0) return 0;
    new Uint8Array(this.memory.buffer, ptr, u8.byteLength).set(u8);
    return u8.byteLength >>> 0;
  }

  /** Render `frameCount` interleaved stereo F32 frames synchronously (headless/Node testing). */
  renderFrames(frameCount) {
    const out = new Float32Array(frameCount * 2);
    if (!this.exports || !this.memory) return out;
    let done = 0;
    while (done < frameCount) {
      const chunk = Math.min(2048, frameCount - done);
      const got = this.exports.grout_audio_render(chunk >>> 0) >>> 0;
      const view = new Float32Array(this.memory.buffer, this.renderPtr, got * 2);
      out.set(view, done * 2);
      done += got;
      if (got === 0) break;
    }
    return out;
  }

  capabilityHandlers(onBuffer) {
    const toU8 = (val) => {
      if (val instanceof Uint8Array) {
        captureSliceBuffer(val, onBuffer);
        return val;
      }
      if (val instanceof ArrayBuffer) return new Uint8Array(val);
      if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      return new Uint8Array(0);
    };

    return {
      loadWavBytes: (bytesArg) => {
        const bytes = toU8(bytesArg);
        if (bytes.byteLength === 0) return 0;
        const cid = this.exports ? (this._stageLocal(bytes) > 0 ? this.exports.grout_audio_load_wav(bytes.byteLength >>> 0) >>> 0 : 0) : 0;
        if (this.workletNode) {
          const copy = bytes.slice().buffer;
          this._postWorklet({ type: "loadWav", bytes: copy }, [copy]);
        }
        return cid;
      },
      loadQoaBytes: (bytesArg) => {
        const bytes = toU8(bytesArg);
        if (bytes.byteLength === 0) return 0;
        const cid = this.exports ? (this._stageLocal(bytes) > 0 ? this.exports.grout_audio_load_qoa(bytes.byteLength >>> 0) >>> 0 : 0) : 0;
        if (this.workletNode) {
          const copy = bytes.slice().buffer;
          this._postWorklet({ type: "loadQoa", bytes: copy }, [copy]);
        }
        return cid;
      },
      loadOggBytes: (bytesArg) => {
        const bytes = toU8(bytesArg);
        if (bytes.byteLength === 0) return 0;
        const cid = this.exports ? (this._stageLocal(bytes) > 0 ? this.exports.grout_audio_load_ogg(bytes.byteLength >>> 0) >>> 0 : 0) : 0;
        if (this.workletNode) {
          const copy = bytes.slice().buffer;
          this._postWorklet({ type: "loadOgg", bytes: copy }, [copy]);
        }
        return cid;
      },
      loadPcmF32: (samplesArg, sr, ch) => {
        const bytes = toU8(samplesArg);
        if (bytes.byteLength === 0) return 0;
        const elemLen = (bytes.byteLength / 4) >>> 0;
        const cid = this.exports
          ? (this._stageLocal(bytes) > 0 ? this.exports.grout_audio_load_pcm_f32(elemLen, sr >>> 0, ch >>> 0) >>> 0 : 0)
          : 0;
        if (this.workletNode) {
          const copy = bytes.slice().buffer;
          this._postWorklet({ type: "loadPcmF32", bytes: copy, sampleCount: elemLen, sampleRate: sr >>> 0, channels: ch >>> 0 }, [copy]);
        }
        return cid;
      },
      unloadClip: (cid) => {
        if (this.exports) this.exports.grout_audio_unload_clip(cid >>> 0);
        this._postWorklet({ type: "unloadClip", clipId: cid >>> 0 });
      },
      play: (cid, bus, gain, pitch, pan, looping) => {
        const vid = this.exports ? this.exports.grout_audio_play(cid >>> 0, bus >>> 0, gain, pitch, pan, looping ? 1 : 0) >>> 0 : 0;
        this._postWorklet({ type: "play", clipId: cid >>> 0, bus: bus >>> 0, gain, pitch, pan, looping: !!looping });
        return vid;
      },
      play3D: (cid, bus, gain, pitch, looping, x, y, z, refDist, maxDist) => {
        const vid = this.exports
          ? this.exports.grout_audio_play_3d(cid >>> 0, bus >>> 0, gain, pitch, looping ? 1 : 0, x, y, z, refDist, maxDist) >>> 0
          : 0;
        this._postWorklet({ type: "play3D", clipId: cid >>> 0, bus: bus >>> 0, gain, pitch, looping: !!looping, x, y, z, refDist, maxDist });
        return vid;
      },
      stop: (vid, fadeOutSec) => {
        if (this.exports) this.exports.grout_audio_stop(vid >>> 0, fadeOutSec);
        this._postWorklet({ type: "stop", voiceId: vid >>> 0, fadeOutSec });
      },
      setVoicePaused: (vid, paused) => {
        if (this.exports) this.exports.grout_audio_set_voice_paused(vid >>> 0, paused ? 1 : 0);
        this._postWorklet({ type: "setVoicePaused", voiceId: vid >>> 0, paused: !!paused });
      },
      setVoiceGain: (vid, gain, rampSec) => {
        if (this.exports) this.exports.grout_audio_set_voice_gain(vid >>> 0, gain, rampSec);
        this._postWorklet({ type: "setVoiceGain", voiceId: vid >>> 0, gain, rampSec });
      },
      setVoicePitch: (vid, pitch) => {
        if (this.exports) this.exports.grout_audio_set_voice_pitch(vid >>> 0, pitch);
        this._postWorklet({ type: "setVoicePitch", voiceId: vid >>> 0, pitch });
      },
      setVoicePan: (vid, pan) => {
        if (this.exports) this.exports.grout_audio_set_voice_pan(vid >>> 0, pan);
        this._postWorklet({ type: "setVoicePan", voiceId: vid >>> 0, pan });
      },
      setVoicePosition: (vid, x, y, z) => {
        if (this.exports) this.exports.grout_audio_set_voice_pos(vid >>> 0, x, y, z);
        this._postWorklet({ type: "setVoicePos", voiceId: vid >>> 0, x, y, z });
      },
      isVoicePlaying: (vid) => {
        return this.exports ? this.exports.grout_audio_is_voice_playing(vid >>> 0) >>> 0 : 0;
      },
      setBusGain: (bus, gain, rampSec) => {
        if (this.exports) this.exports.grout_audio_set_bus_gain(bus >>> 0, gain, rampSec);
        this._postWorklet({ type: "setBusGain", bus: bus >>> 0, gain, rampSec });
      },
      setBusMuted: (bus, muted) => {
        if (this.exports) this.exports.grout_audio_set_bus_muted(bus >>> 0, muted ? 1 : 0);
        this._postWorklet({ type: "setBusMuted", bus: bus >>> 0, muted: !!muted });
      },
      setBusLowpass: (bus, cutoffHz) => {
        if (this.exports) this.exports.grout_audio_set_bus_lowpass(bus >>> 0, cutoffHz);
        this._postWorklet({ type: "setBusLowpass", bus: bus >>> 0, cutoffHz });
      },
      setListener3D: (px, py, pz, fx, fy, fz, ux, uy, uz) => {
        if (this.exports) this.exports.grout_audio_set_listener(px, py, pz, fx, fy, fz, ux, uy, uz);
        this._postWorklet({ type: "setListener3D", px, py, pz, fx, fy, fz, ux, uy, uz });
      },
      stopAll: (fadeOutSec) => {
        if (this.exports) this.exports.grout_audio_stop_all(fadeOutSec);
        this._postWorklet({ type: "stopAll", fadeOutSec });
      },
      sampleRate: () => this.sampleRate >>> 0,
    };
  }

  detach() {
    if (this._gestureAttached && typeof window !== "undefined" && this._onGesture) {
      window.removeEventListener("pointerdown", this._onGesture);
      window.removeEventListener("keydown", this._onGesture);
      this._gestureAttached = false;
    }
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch (_) {}
      this.workletNode = null;
    }
    if (this.audioCtx) {
      try {
        this.audioCtx.close();
      } catch (_) {}
      this.audioCtx = null;
    }
  }
}

/**
 * Portable browser and headless/Node.js image codec host implementing `"grout.image"`.
 *
 * Runs the exact same freestanding pure-Tess `grout_image_host.wasm` compiled from
 * `grout/src/image/web_codec_entry.tess` (BMP, PNG, JPEG, KTX2, and CPU mipmap generation).
 */
export class WebImageHost {
  constructor({ wasmBytes = null, deferInit = false } = {}) {
    this.wasmBytes = wasmBytes;
    this.exports = null;
    this.memory = null;
    if (wasmBytes && !deferInit) {
      const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod, {});
      this._bindWasmInstance(inst);
    }
  }

  async initAsync() {
    if (!this.wasmBytes || this.exports) return;
    const bytes = this.wasmBytes instanceof Uint8Array ? this.wasmBytes : new Uint8Array(this.wasmBytes);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    this._bindWasmInstance(instance);
  }

  _bindWasmInstance(inst) {
    this.exports = inst.exports;
    this.memory = inst.exports.memory;
    this.exports.grout_image_init();
  }

  _stageBytes(u8) {
    if (!this.exports || !this.memory || u8.byteLength === 0) return 0;
    const ptr = this.exports.grout_image_alloc(u8.byteLength >>> 0) >>> 0;
    if (ptr === 0) return 0;
    new Uint8Array(this.memory.buffer, ptr, u8.byteLength).set(u8);
    return ptr;
  }

  _stageFormat(fmtU8) {
    if (!this.exports || !this.memory || fmtU8.byteLength === 0) return 0;
    const len = Math.min(64, fmtU8.byteLength);
    const ptr = this.exports.grout_image_fmt_buf_ptr() >>> 0;
    new Uint8Array(this.memory.buffer, ptr, len).set(fmtU8.subarray(0, len));
    return len;
  }

  capabilityHandlers(onBuffer) {
    const toU8 = (val) => {
      if (val instanceof Uint8Array) {
        captureSliceBuffer(val, onBuffer);
        return val;
      }
      if (typeof val === "string") return TEXT_ENCODER.encode(val);
      if (val instanceof ArrayBuffer) return new Uint8Array(val);
      if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      return new Uint8Array(0);
    };

    return {
      decodeAuto: (bytesArg) => {
        const bytes = toU8(bytesArg);
        if (!this.exports || bytes.byteLength === 0) return 0;
        if (this._stageBytes(bytes) === 0) return 0;
        return this.exports.grout_image_decode_auto(bytes.byteLength >>> 0) >>> 0;
      },
      decodeAs: (fmtArg, bytesArg) => {
        const fmt = toU8(fmtArg);
        const bytes = toU8(bytesArg);
        if (!this.exports || fmt.byteLength === 0 || bytes.byteLength === 0) return 0;
        const flen = this._stageFormat(fmt);
        if (this._stageBytes(bytes) === 0) return 0;
        return this.exports.grout_image_decode_as(flen >>> 0, bytes.byteLength >>> 0) >>> 0;
      },
      generateMipmaps: (id, filterCode) => {
        if (!this.exports) return 0;
        return this.exports.grout_image_generate_mipmaps(id >>> 0, filterCode >>> 0) >>> 0;
      },
      encodeAs: (id, fmtArg, quality) => {
        const fmt = toU8(fmtArg);
        if (!this.exports || fmt.byteLength === 0) return 0;
        const flen = this._stageFormat(fmt);
        return this.exports.grout_image_encode_as(id >>> 0, flen >>> 0, quality >>> 0) >>> 0;
      },
      readEncodedBytes: (dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports || !this.memory || dst.byteLength === 0) return 0;
        const ptr = this.exports.grout_image_encoded_ptr() >>> 0;
        if (ptr === 0) return 0;
        const avail = Math.min(dst.byteLength, this.memory.buffer.byteLength - ptr);
        if (avail <= 0) return 0;
        dst.set(new Uint8Array(this.memory.buffer, ptr, avail));
        return avail >>> 0;
      },
      width: (id) => (this.exports ? this.exports.grout_image_width(id >>> 0) >>> 0 : 0),
      height: (id) => (this.exports ? this.exports.grout_image_height(id >>> 0) >>> 0 : 0),
      format: (id) => (this.exports ? this.exports.grout_image_format(id >>> 0) >>> 0 : 3),
      colorSpace: (id) => (this.exports ? this.exports.grout_image_color_space(id >>> 0) >>> 0 : 0),
      alphaMode: (id) => (this.exports ? this.exports.grout_image_alpha_mode(id >>> 0) >>> 0 : 0),
      mipLevels: (id) => (this.exports ? this.exports.grout_image_mip_levels(id >>> 0) >>> 0 : 0),
      mipWidth: (id, lvl) => (this.exports ? this.exports.grout_image_mip_width(id >>> 0, lvl >>> 0) >>> 0 : 0),
      mipHeight: (id, lvl) => (this.exports ? this.exports.grout_image_mip_height(id >>> 0, lvl >>> 0) >>> 0 : 0),
      mipByteLen: (id, lvl) => (this.exports ? this.exports.grout_image_mip_byte_len(id >>> 0, lvl >>> 0) >>> 0 : 0),
      mipRowStride: (id, lvl) => (this.exports ? this.exports.grout_image_mip_row_stride(id >>> 0, lvl >>> 0) >>> 0 : 0),
      readMipBytes: (id, lvl, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports || !this.memory || dst.byteLength === 0) return 0;
        const blen = this.exports.grout_image_mip_byte_len(id >>> 0, lvl >>> 0) >>> 0;
        const ptr = this.exports.grout_image_mip_ptr(id >>> 0, lvl >>> 0) >>> 0;
        if (ptr === 0 || blen === 0) return 0;
        const n = Math.min(dst.byteLength, blen);
        dst.set(new Uint8Array(this.memory.buffer, ptr, n));
        return n >>> 0;
      },
      unload: (id) => {
        if (this.exports) this.exports.grout_image_unload(id >>> 0);
      },
    };
  }
}

/**
 * Portable browser and headless/Node.js glTF 2.0 host implementing `"grout.gltf"`.
 *
 * Runs the exact same freestanding pure-Tess `grout_gltf_host.wasm` compiled from
 * `grout/src/gltf/web_host_entry.tess`.
 */
export class WebGltfHost {
  constructor({ wasmBytes = null, deferInit = false } = {}) {
    this.wasmBytes = wasmBytes;
    this.exports = null;
    this.memory = null;
    if (wasmBytes && !deferInit) {
      const bytes = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod, {});
      this._bindWasmInstance(inst);
    }
  }

  async initAsync() {
    if (!this.wasmBytes || this.exports) return;
    const bytes = this.wasmBytes instanceof Uint8Array ? this.wasmBytes : new Uint8Array(this.wasmBytes);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    this._bindWasmInstance(instance);
  }

  _bindWasmInstance(inst) {
    this.exports = inst.exports;
    this.memory = inst.exports.memory;
    this.exports.grout_gltf_init();
  }

  _stageBytes(u8) {
    if (!this.exports || !this.memory || u8.byteLength === 0) return 0;
    const ptr = this.exports.grout_gltf_alloc(u8.byteLength >>> 0) >>> 0;
    if (ptr === 0) return 0;
    new Uint8Array(this.memory.buffer, ptr, u8.byteLength).set(u8);
    return ptr;
  }

  _copyStagedOut(dst, stagedLen) {
    if (!this.exports || !this.memory || stagedLen === 0 || dst.byteLength === 0) return 0;
    const ptr = this.exports.grout_gltf_out_ptr() >>> 0;
    if (ptr === 0) return 0;
    const n = Math.min(dst.byteLength, stagedLen);
    dst.set(new Uint8Array(this.memory.buffer, ptr, n));
    return n >>> 0;
  }

  capabilityHandlers(onBuffer) {
    const toU8 = (val) => {
      if (val instanceof Uint8Array) {
        captureSliceBuffer(val, onBuffer);
        return val;
      }
      if (typeof val === "string") return TEXT_ENCODER.encode(val);
      if (val instanceof ArrayBuffer) return new Uint8Array(val);
      if (ArrayBuffer.isView(val)) return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      return new Uint8Array(0);
    };

    return {
      parseBytes: (bytesArg) => {
        const bytes = toU8(bytesArg);
        if (!this.exports || bytes.byteLength === 0) return 0;
        if (this._stageBytes(bytes) === 0) return 0;
        return this.exports.grout_gltf_parse_bytes(bytes.byteLength >>> 0) >>> 0;
      },
      unload: (id) => {
        if (this.exports) this.exports.grout_gltf_unload(id >>> 0);
      },
      sceneCount: (id) => (this.exports ? this.exports.grout_gltf_scene_count(id >>> 0) >>> 0 : 0),
      defaultScene: (id) => (this.exports ? this.exports.grout_gltf_default_scene(id >>> 0) >>> 0 : 0),
      nodeCount: (id) => (this.exports ? this.exports.grout_gltf_node_count(id >>> 0) >>> 0 : 0),
      meshCount: (id) => (this.exports ? this.exports.grout_gltf_mesh_count(id >>> 0) >>> 0 : 0),
      primitiveCount: (id, mi) => (this.exports ? this.exports.grout_gltf_primitive_count(id >>> 0, mi >>> 0) >>> 0 : 0),
      materialCount: (id) => (this.exports ? this.exports.grout_gltf_material_count(id >>> 0) >>> 0 : 0),
      imageCount: (id) => (this.exports ? this.exports.grout_gltf_image_count(id >>> 0) >>> 0 : 0),
      skinCount: (id) => (this.exports ? this.exports.grout_gltf_skin_count(id >>> 0) >>> 0 : 0),
      animationCount: (id) => (this.exports ? this.exports.grout_gltf_animation_count(id >>> 0) >>> 0 : 0),
      primitiveMaterial: (id, mi, pi) =>
        this.exports ? this.exports.grout_gltf_primitive_material(id >>> 0, mi >>> 0, pi >>> 0) | 0 : -1,
      primitiveVertexCount: (id, mi, pi) =>
        this.exports ? this.exports.grout_gltf_primitive_vertex_count(id >>> 0, mi >>> 0, pi >>> 0) >>> 0 : 0,
      primitiveIndexCount: (id, mi, pi) =>
        this.exports ? this.exports.grout_gltf_primitive_index_count(id >>> 0, mi >>> 0, pi >>> 0) >>> 0 : 0,
      readPrimitiveVertices: (id, mi, pi, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports) return 0;
        const n = this.exports.grout_gltf_stage_primitive_vertices(id >>> 0, mi >>> 0, pi >>> 0) >>> 0;
        return this._copyStagedOut(dst, n);
      },
      readPrimitiveIndices: (id, mi, pi, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports) return 0;
        const n = this.exports.grout_gltf_stage_primitive_indices(id >>> 0, mi >>> 0, pi >>> 0) >>> 0;
        return this._copyStagedOut(dst, n);
      },
      readSceneBounds: (id, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports) return 0;
        const n = this.exports.grout_gltf_stage_scene_bounds(id >>> 0) >>> 0;
        return n >= 24 && this._copyStagedOut(dst, n) >= 24 ? 1 : 0;
      },
      readMaterial: (id, matIdx, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports) return 0;
        const n = this.exports.grout_gltf_stage_material(id >>> 0, matIdx >>> 0) >>> 0;
        return n > 0 && this._copyStagedOut(dst, n) >= n ? 1 : 0;
      },
      imageByteLen: (id, imgIdx) =>
        this.exports ? this.exports.grout_gltf_image_byte_len(id >>> 0, imgIdx >>> 0) >>> 0 : 0,
      readImageBytes: (id, imgIdx, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports || !this.memory || dst.byteLength === 0) return 0;
        const blen = this.exports.grout_gltf_image_byte_len(id >>> 0, imgIdx >>> 0) >>> 0;
        const ptr = this.exports.grout_gltf_image_ptr(id >>> 0, imgIdx >>> 0) >>> 0;
        if (ptr === 0 || blen === 0) return 0;
        const n = Math.min(dst.byteLength, blen);
        dst.set(new Uint8Array(this.memory.buffer, ptr, n));
        return n >>> 0;
      },
      animationDuration: (id, animIdx) =>
        this.exports ? Math.fround(this.exports.grout_gltf_animation_duration(id >>> 0, animIdx >>> 0)) : 0,
      evaluatePose: (id, sceneIdx, animIdx, timeSec, looping) =>
        this.exports
          ? this.exports.grout_gltf_evaluate_pose(id >>> 0, sceneIdx >>> 0, animIdx | 0, Math.fround(timeSec), looping ? 1 : 0) >>> 0
          : 0,
      nodeMesh: (id, nodeIdx) => (this.exports ? this.exports.grout_gltf_node_mesh(id >>> 0, nodeIdx >>> 0) | 0 : -1),
      nodeSkin: (id, nodeIdx) => (this.exports ? this.exports.grout_gltf_node_skin(id >>> 0, nodeIdx >>> 0) | 0 : -1),
      readNodeWorldMatrix: (id, nodeIdx, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports) return 0;
        const n = this.exports.grout_gltf_stage_node_matrix(id >>> 0, nodeIdx >>> 0) >>> 0;
        return n >= 64 && this._copyStagedOut(dst, n) >= 64 ? 1 : 0;
      },
      readSkinnedPrimitiveVertices: (id, nodeIdx, pi, dstArg) => {
        const dst = toU8(dstArg);
        if (!this.exports) return 0;
        const n = this.exports.grout_gltf_stage_skinned_vertices(id >>> 0, nodeIdx >>> 0, pi >>> 0) >>> 0;
        return this._copyStagedOut(dst, n);
      },
    };
  }
}

/**
 * Portable browser / Node.js networking host implementing `"grout.net"` over `fetch()`,
 * `WebSocket`, and `WebTransport` (with automatic `WebSocket` fallback for UDP channels).
 */
export class WebNetHost {
  constructor({ allowedHosts = null, allowPlaintext = true } = {}) {
    this.allowedHosts = allowedHosts;
    this.allowPlaintext = allowPlaintext;
    this.nextHttpId = 1;
    this.nextWsId = 1;
    this.nextPeerId = 1;
    this.httpReqs = new Map();
    this.wsMap = new Map();
    this.udpMap = new Map();
  }

  _checkUrl(urlStr, allowedSchemes) {
    let u;
    try {
      u = new URL(urlStr, typeof globalThis.location !== "undefined" ? globalThis.location.href : undefined);
    } catch (_) {
      return null;
    }
    const scheme = u.protocol.replace(/:$/, "").toLowerCase();
    if (!allowedSchemes.includes(scheme)) return null;
    if (this.allowedHosts && this.allowedHosts.length > 0) {
      const host = u.hostname.toLowerCase();
      const ok = this.allowedHosts.some((pat) => {
        const p = pat.toLowerCase();
        if (p === "*") return true;
        if (p.startsWith("*.")) return host.endsWith(p.slice(1)) && host.length > p.length - 1;
        return host === p;
      });
      if (!ok) return null;
    }
    return u.toString();
  }

  _parseHeaders(raw) {
    const out = {};
    if (!raw) return out;
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k) out[k] = v;
      }
    }
    return out;
  }

  capabilityHandlers(onBuffer) {
    const METHODS = ["GET", "POST", "PUT", "DELETE", "HEAD", "PATCH"];
    const toU8 = (v) => (v instanceof Uint8Array ? v : new Uint8Array(0));
    return {
      httpRequest: (methodCode, urlArg, hdrsArg, bodyArg) => {
        captureSliceBuffer(urlArg, onBuffer);
        const urlStr = decodeUtf8(urlArg);
        const hdrsStr = decodeUtf8(hdrsArg);
        const bodyU8 = toU8(bodyArg).slice();
        const id = this.nextHttpId++;
        const schemes = this.allowPlaintext ? ["http", "https"] : ["https"];
        const checked = this._checkUrl(urlStr, schemes);
        if (!checked) {
          this.httpReqs.set(id, { poll: -2, status: 0, body: new Uint8Array(0) });
          return id;
        }
        const entry = { poll: 0, status: 0, body: new Uint8Array(0) };
        this.httpReqs.set(id, entry);
        const method = METHODS[methodCode >>> 0] ?? "GET";
        const headers = this._parseHeaders(hdrsStr);
        const init = { method, headers };
        if (bodyU8.byteLength > 0 && method !== "GET" && method !== "HEAD") {
          init.body = bodyU8;
        }
        globalThis
          .fetch(checked, init)
          .then(async (resp) => {
            entry.status = resp.status >>> 0;
            entry.body = new Uint8Array(await resp.arrayBuffer());
            entry.poll = 1;
          })
          .catch(() => {
            entry.poll = -1;
          });
        return id;
      },
      httpPoll: (id) => this.httpReqs.get(id >>> 0)?.poll ?? -1,
      httpStatus: (id) => this.httpReqs.get(id >>> 0)?.status ?? 0,
      httpBodyLen: (id) => this.httpReqs.get(id >>> 0)?.body.byteLength ?? 0,
      httpReadBody: (id, offset, dstArg) => {
        captureSliceBuffer(dstArg, onBuffer);
        const dst = toU8(dstArg);
        const entry = this.httpReqs.get(id >>> 0);
        if (!entry || entry.poll !== 1) return 0;
        const off = offset >>> 0;
        if (off >= entry.body.byteLength) return 0;
        const take = Math.min(entry.body.byteLength - off, dst.byteLength);
        dst.set(entry.body.subarray(off, off + take), 0);
        return take >>> 0;
      },
      httpClose: (id) => {
        this.httpReqs.delete(id >>> 0);
      },

      wsConnect: (urlArg) => {
        captureSliceBuffer(urlArg, onBuffer);
        const urlStr = decodeUtf8(urlArg);
        const schemes = this.allowPlaintext ? ["ws", "wss"] : ["wss"];
        const checked = this._checkUrl(urlStr, schemes);
        if (!checked || typeof globalThis.WebSocket !== "function") return 0;
        const id = this.nextWsId++;
        const slot = { state: 0, ws: null, inbox: [] };
        this.wsMap.set(id, slot);
        try {
          const sock = new globalThis.WebSocket(checked);
          sock.binaryType = "arraybuffer";
          slot.ws = sock;
          sock.onopen = () => {
            slot.state = 1;
          };
          sock.onmessage = (ev) => {
            if (typeof ev.data === "string") {
              slot.inbox.push({ isText: true, data: TEXT_ENCODER.encode(ev.data) });
            } else if (ev.data instanceof ArrayBuffer) {
              slot.inbox.push({ isText: false, data: new Uint8Array(ev.data) });
            }
          };
          sock.onerror = () => {
            slot.state = 4;
          };
          sock.onclose = () => {
            if (slot.state !== 4) slot.state = 3;
          };
        } catch (_) {
          slot.state = 4;
          return 0;
        }
        return id;
      },
      wsState: (id) => this.wsMap.get(id >>> 0)?.state ?? 3,
      wsSendText: (id, textArg) => {
        captureSliceBuffer(textArg, onBuffer);
        const slot = this.wsMap.get(id >>> 0);
        if (!slot || slot.state !== 1 || !slot.ws) return 0;
        try {
          slot.ws.send(decodeUtf8(textArg));
          return 1;
        } catch (_) {
          return 0;
        }
      },
      wsSendBinary: (id, dataArg) => {
        captureSliceBuffer(dataArg, onBuffer);
        const slot = this.wsMap.get(id >>> 0);
        if (!slot || slot.state !== 1 || !slot.ws) return 0;
        try {
          slot.ws.send(toU8(dataArg).slice());
          return 1;
        } catch (_) {
          return 0;
        }
      },
      wsPeekLen: (id) => {
        const slot = this.wsMap.get(id >>> 0);
        if (!slot || slot.inbox.length === 0) return -1;
        return slot.inbox[0].data.byteLength | 0;
      },
      wsPeekIsText: (id) => {
        const slot = this.wsMap.get(id >>> 0);
        if (!slot || slot.inbox.length === 0) return 0;
        return slot.inbox[0].isText ? 1 : 0;
      },
      wsPop: (id, dstArg) => {
        captureSliceBuffer(dstArg, onBuffer);
        const dst = toU8(dstArg);
        const slot = this.wsMap.get(id >>> 0);
        if (!slot || slot.inbox.length === 0) return 0;
        const msg = slot.inbox.shift();
        const take = Math.min(msg.data.byteLength, dst.byteLength);
        dst.set(msg.data.subarray(0, take), 0);
        return take >>> 0;
      },
      wsClose: (id, code, reasonArg) => {
        captureSliceBuffer(reasonArg, onBuffer);
        const slot = this.wsMap.get(id >>> 0);
        if (!slot) return;
        slot.state = 3;
        try {
          slot.ws?.close(code || 1000, decodeUtf8(reasonArg));
        } catch (_) {}
        this.wsMap.delete(id >>> 0);
      },

      // Browser UDP channel bridge: uses WebTransport datagrams when available, falling back cleanly to WebSocket.
      udpConnect: (hostArg, port) => {
        captureSliceBuffer(hostArg, onBuffer);
        const host = decodeUtf8(hostArg);
        const id = this.nextPeerId++;
        const proto = this.allowPlaintext ? "ws" : "wss";
        const wsUrl = `${proto}://${host}:${port >>> 0}/udp`;
        const slot = { state: 1, ws: null, wt: null, inbox: [], rttMs: 1, lossPermille: 0 };
        this.udpMap.set(id, slot);
        if (typeof globalThis.WebSocket === "function") {
          try {
            const sock = new globalThis.WebSocket(wsUrl);
            sock.binaryType = "arraybuffer";
            slot.ws = sock;
            sock.onopen = () => {
              slot.state = 2;
            };
            sock.onmessage = (ev) => {
              const raw = ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : TEXT_ENCODER.encode(String(ev.data));
              if (raw.byteLength >= 2) {
                slot.inbox.push({ channel: raw[0], data: raw.subarray(2) });
              }
            };
            sock.onclose = () => {
              slot.state = 0;
            };
          } catch (_) {
            slot.state = 0;
          }
        }
        return id;
      },
      udpState: (id) => this.udpMap.get(id >>> 0)?.state ?? 0,
      udpSend: (id, channel, mode, dataArg) => {
        captureSliceBuffer(dataArg, onBuffer);
        const slot = this.udpMap.get(id >>> 0);
        if (!slot || slot.state !== 2 || !slot.ws) return 0;
        const payload = toU8(dataArg);
        const frame = new Uint8Array(2 + payload.byteLength);
        frame[0] = channel & 0xff;
        frame[1] = mode & 0xff;
        frame.set(payload, 2);
        try {
          slot.ws.send(frame);
          return 1;
        } catch (_) {
          return 0;
        }
      },
      udpPeekLen: (id) => {
        const slot = this.udpMap.get(id >>> 0);
        if (!slot || slot.inbox.length === 0) return -1;
        return slot.inbox[0].data.byteLength | 0;
      },
      udpPeekChannel: (id) => {
        const slot = this.udpMap.get(id >>> 0);
        if (!slot || slot.inbox.length === 0) return 0;
        return slot.inbox[0].channel >>> 0;
      },
      udpPop: (id, dstArg) => {
        captureSliceBuffer(dstArg, onBuffer);
        const dst = toU8(dstArg);
        const slot = this.udpMap.get(id >>> 0);
        if (!slot || slot.inbox.length === 0) return 0;
        const msg = slot.inbox.shift();
        const take = Math.min(msg.data.byteLength, dst.byteLength);
        dst.set(msg.data.subarray(0, take), 0);
        return take >>> 0;
      },
      udpRttMs: (id) => this.udpMap.get(id >>> 0)?.rttMs ?? 0,
      udpLossPermille: (id) => this.udpMap.get(id >>> 0)?.lossPermille ?? 0,
      udpClose: (id) => {
        const slot = this.udpMap.get(id >>> 0);
        if (!slot) return;
        try {
          slot.ws?.close(1000, "closed");
        } catch (_) {}
        slot.state = 0;
        this.udpMap.delete(id >>> 0);
      },
    };
  }

  detach() {
    for (const slot of this.wsMap.values()) {
      try {
        slot.ws?.close(1000, "unload");
      } catch (_) {}
    }
    this.wsMap.clear();
    for (const slot of this.udpMap.values()) {
      try {
        slot.ws?.close(1000, "unload");
      } catch (_) {}
    }
    this.udpMap.clear();
    this.httpReqs.clear();
  }
}

/**
 * Complete Layer 2 WebGPU / WebGL2 + `EnvBuilder` + `HookRegistry` host for loading `demo_mod.wasm` and `ui_demo_mod.wasm`.
 */
export class TessWebHost {
  constructor({ naga, backend = "webgpu", device = null, context = null, gl = null, surfaceFormat = "bgra8unorm", canvas = null, width = 960, height = 540, audioWasmBytes = null, audioWorkletUrl = "./audio_worklet.mjs", headlessAudio = false, imageWasmBytes = null, gltfWasmBytes = null, netOptions = {}, deferWasmInit = false } = {}) {
    this.naga = naga;
    this.backend = backend;
    this.ecs = new JsEcsWorld(1);
    this.window = new BrowserWindowHost({ width, height, canvas });
    this.audio = new WebAudioHost({ wasmBytes: audioWasmBytes, workletUrl: audioWorkletUrl, headless: headlessAudio, deferInit: deferWasmInit });
    this.image = new WebImageHost({ wasmBytes: imageWasmBytes, deferInit: deferWasmInit });
    this.gltf = new WebGltfHost({ wasmBytes: gltfWasmBytes, deferInit: deferWasmInit });
    this.net = new WebNetHost(netOptions);
    this.gfx =
      backend === "webgl2"
        ? new WebGl2GfxHost({ naga, gl, windowHost: this.window })
        : new WebGpuGfxHost({
            naga,
            device,
            context,
            surfaceFormat,
            windowHost: this.window,
          });
    this.hooks = new HookRegistry();
    this.hooks.definePoint("demo.energy", { input: "i32", output: "i32" });
    this.guest = null;
    this._guestMemBuffer = null;
    this.abi = null;
    this.embeddedShaders = [];
    this.wgslByShader = new Map();
    this.glslByShader = new Map();
  }

  static async create({ nagaUrlOrBytes = "./naga.wasm", audioMixerUrlOrBytes = null, audioWorkletUrl = "./audio_worklet.mjs", headlessAudio = false, imageHostUrlOrBytes = null, gltfHostUrlOrBytes = null, backend = "webgpu", device = null, context = null, gl = null, surfaceFormat = "bgra8unorm", canvas = null, width = 960, height = 540 } = {}) {
    const naga = await NagaBridge.load(nagaUrlOrBytes);
    let audioWasmBytes = null;
    if (audioMixerUrlOrBytes instanceof Uint8Array || audioMixerUrlOrBytes instanceof ArrayBuffer) {
      audioWasmBytes = audioMixerUrlOrBytes instanceof Uint8Array ? audioMixerUrlOrBytes : new Uint8Array(audioMixerUrlOrBytes);
    } else if (typeof audioMixerUrlOrBytes === "string") {
      try {
        const resp = await fetch(audioMixerUrlOrBytes);
        if (resp.ok) audioWasmBytes = new Uint8Array(await resp.arrayBuffer());
      } catch (_) {}
    }
    let imageWasmBytes = null;
    if (imageHostUrlOrBytes instanceof Uint8Array || imageHostUrlOrBytes instanceof ArrayBuffer) {
      imageWasmBytes = imageHostUrlOrBytes instanceof Uint8Array ? imageHostUrlOrBytes : new Uint8Array(imageHostUrlOrBytes);
    } else if (typeof imageHostUrlOrBytes === "string") {
      try {
        const resp = await fetch(imageHostUrlOrBytes);
        if (resp.ok) imageWasmBytes = new Uint8Array(await resp.arrayBuffer());
      } catch (_) {}
    }
    let gltfWasmBytes = null;
    if (gltfHostUrlOrBytes instanceof Uint8Array || gltfHostUrlOrBytes instanceof ArrayBuffer) {
      gltfWasmBytes = gltfHostUrlOrBytes instanceof Uint8Array ? gltfHostUrlOrBytes : new Uint8Array(gltfHostUrlOrBytes);
    } else if (typeof gltfHostUrlOrBytes === "string") {
      try {
        const resp = await fetch(gltfHostUrlOrBytes);
        if (resp.ok) gltfWasmBytes = new Uint8Array(await resp.arrayBuffer());
      } catch (_) {}
    }
    const host = new TessWebHost({ naga, backend, device, context, gl, surfaceFormat, canvas, width, height, audioWasmBytes, audioWorkletUrl, headlessAudio, imageWasmBytes, gltfWasmBytes, deferWasmInit: true });
    await Promise.all([host.audio.initAsync(), host.image.initAsync(), host.gltf.initAsync()]);
    if (audioWasmBytes && !headlessAudio) {
      await host.audio.attachBrowserAudio();
    }
    return host;
  }

  buildEnv({ denyCaps = [], mockCaps = [] } = {}) {
    const onBuffer = (buf) => {
      this._guestMemBuffer = buf;
    };
    const getBuffer = () => this.guest?.defaultMemory?.buffer ?? this._guestMemBuffer;
    const denySet = new Set(denyCaps);
    const mockSet = new Set(mockCaps);

    const builder = new EnvBuilder().attachHooks(this.hooks);
    const caps = [
      ["grout.ecs", this.ecs.capabilityHandlers(onBuffer)],
      ["grout.gfx", this.gfx.capabilityHandlers(getBuffer, onBuffer)],
      ["grout.window", this.window.windowHandlers(onBuffer)],
      ["grout.input", this.window.inputHandlers()],
      ["grout.audio", this.audio.capabilityHandlers(onBuffer)],
      ["grout.image", this.image.capabilityHandlers(onBuffer)],
      ["grout.gltf", this.gltf.capabilityHandlers(onBuffer)],
      ["grout.net", this.net.capabilityHandlers(onBuffer)],
    ];
    for (const [name, handlers] of caps) {
      if (denySet.has(name)) {
        builder.deny(name, `capability '${name}' denied by host policy`);
      } else if (mockSet.has(name)) {
        builder.mock(name);
      } else {
        builder.provide(name, handlers);
      }
    }
    return builder;
  }

  async loadMod(wasmUrlOrBytes, { ownerId = 1, depRank = 0, envOptions = {} } = {}) {
    let wasmBytes;
    if (wasmUrlOrBytes instanceof Uint8Array || wasmUrlOrBytes instanceof ArrayBuffer) {
      wasmBytes = wasmUrlOrBytes instanceof Uint8Array ? wasmUrlOrBytes : new Uint8Array(wasmUrlOrBytes);
    } else {
      const resp = await fetch(wasmUrlOrBytes);
      if (!resp.ok) throw new Error(`Failed to fetch ${wasmUrlOrBytes}: ${resp.status} ${resp.statusText}`);
      wasmBytes = new Uint8Array(await resp.arrayBuffer());
    }

    this.abi = readAbiManifest(wasmBytes);
    this.embeddedShaders = readShadersSection(wasmBytes);
    this.wgslByShader.clear();
    this.glslByShader.clear();
    for (const sh of this.embeddedShaders) {
      const res = this.naga.spvToWgsl(sh.spirvBytes);
      if (res.ok) {
        this.wgslByShader.set(sh.name, res.wgsl);
      } else if (this.backend !== "webgl2") {
        throw new Error(`Embedded shader '${sh.name}' failed WGSL translation: ${res.error}`);
      }
      if (this.backend === "webgl2") {
        const stages = sh.manifest?.stages ?? sh.manifest?.entry_points ?? [];
        const vertEntry = stages.find((s) => s.stage === "vertex")?.name ?? "vert";
        const fragEntry = stages.find((s) => s.stage === "fragment")?.name ?? "frag";
        const vRes = this.naga.spvToGlsl(sh.spirvBytes, "vertex", vertEntry);
        const fRes = this.naga.spvToGlsl(sh.spirvBytes, "fragment", fragEntry);
        if (!vRes.ok || !fRes.ok) {
          throw new Error(`Embedded shader '${sh.name}' failed GLSL ES 300 translation: ${vRes.error || fRes.error}`);
        }
        this.glslByShader.set(sh.name, `// Vertex (GLSL ES 300)\n${vRes.glsl}\n// Fragment (GLSL ES 300)\n${fRes.glsl}`);
      }
    }

    const builder = this.buildEnv(envOptions);
    // `EnvBuilder.instantiate` automatically invokes `on_load` after wiring imports.
    this.guest = await builder.instantiate(wasmBytes, { ownerId });
    this._guestMemBuffer = this.guest.defaultMemory?.buffer ?? this._guestMemBuffer;

    if (typeof this.guest.exports.hook_energy_around === "function") {
      this.hooks.registerWasm("demo.energy", {
        ownerId,
        phase: HookPhase.AROUND,
        depRank,
        priority: 0,
        guest: this.guest,
        exportName: "hook_energy_around",
      });
    }

    return this.guest;
  }

  stepFrame(dt, elapsedSec) {
    if (!this.guest) return 0;
    const count = typeof this.guest.exports.on_frame === "function" ? this.guest.exports.on_frame(dt) >>> 0 : 0;
    if (typeof this.guest.exports.on_render === "function") {
      this.guest.exports.on_render(elapsedSec);
    }
    this.window.endFrameTransitions();
    return count;
  }

  readDemoMetrics() {
    const raw = this.ecs.readResourceByName("demo.Metrics");
    if (!raw || raw.byteLength < 20) return null;
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    return {
      tickCount: dv.getUint32(0, true),
      entityCount: dv.getUint32(4, true),
      energy: dv.getFloat32(8, true),
      mouseX: dv.getFloat32(12, true),
      mouseY: dv.getFloat32(16, true),
    };
  }

  unload() {
    if (this.guest && typeof this.guest.exports.on_unload === "function") {
      this.guest.exports.on_unload();
    }
    this.net.detach();
    this.audio.detach();
    this.window.detach();
  }
}

export { CapPolicy, HookPhase, HookRegistry, EnvBuilder, readAbiManifest, readShadersSection, NagaBridge };
