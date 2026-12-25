/* Minimal device-only C shim around vendored miniaudio.h for /grout/audio.
 * Strips decoding, encoding, generation, node graph, resource manager, and stdio so
 * only the runtime-dlopen OS playback device sink is compiled. */

#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_GENERATION
#define MA_NO_ENGINE
#define MA_NO_NODE_GRAPH
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_STDIO
#define MINIAUDIO_IMPLEMENTATION

#include "miniaudio.h"
#include "grout_miniaudio.h"

#include <stdlib.h>
#include <string.h>

struct GroutAudioDevice {
    ma_context context;
    ma_device device;
    GroutAudioCallback callback;
    void* user_data;
    uint32_t sample_rate;
    uint32_t channels;
    int context_initialized;
    int device_initialized;
};

static void grout_ma_data_callback(
    ma_device* pDevice,
    void* pOutput,
    const void* pInput,
    ma_uint32 frameCount
) {
    (void)pInput;
    if (pDevice == NULL || pOutput == NULL) {
        return;
    }
    GroutAudioDevice* dev = (GroutAudioDevice*)pDevice->pUserData;
    if (dev != NULL && dev->callback != NULL) {
        dev->callback(dev->user_data, (float*)pOutput, (uint32_t)frameCount, dev->channels);
    } else {
        size_t bytes = (size_t)frameCount * (size_t)pDevice->playback.channels * sizeof(float);
        memset(pOutput, 0, bytes);
    }
}

uint32_t grout_audio_version_packed(void) {
    return ((uint32_t)MA_VERSION_MAJOR << 16) |
           ((uint32_t)MA_VERSION_MINOR << 8) |
           ((uint32_t)MA_VERSION_REVISION);
}

GroutAudioDevice* grout_audio_device_open(
    uint32_t sample_rate,
    uint32_t channels,
    uint32_t period_frames,
    int32_t backend,
    GroutAudioCallback callback,
    void* user_data
) {
    GroutAudioDevice* dev = (GroutAudioDevice*)calloc(1, sizeof(GroutAudioDevice));
    if (dev == NULL) {
        return NULL;
    }

    dev->callback = callback;
    dev->user_data = user_data;

    ma_context_config ctx_cfg = ma_context_config_init();
    ma_result rc;
    if (backend == GROUT_AUDIO_BACKEND_NULL) {
        ma_backend null_backends[1] = { ma_backend_null };
        rc = ma_context_init(null_backends, 1, &ctx_cfg, &dev->context);
    } else {
        rc = ma_context_init(NULL, 0, &ctx_cfg, &dev->context);
    }
    if (rc != MA_SUCCESS) {
        free(dev);
        return NULL;
    }
    dev->context_initialized = 1;

    ma_device_config dev_cfg = ma_device_config_init(ma_device_type_playback);
    dev_cfg.playback.format = ma_format_f32;
    dev_cfg.playback.channels = channels > 0 ? channels : 2;
    dev_cfg.sampleRate = sample_rate > 0 ? sample_rate : 48000;
    if (period_frames > 0) {
        dev_cfg.periodSizeInFrames = period_frames;
    }
    dev_cfg.dataCallback = grout_ma_data_callback;
    dev_cfg.pUserData = dev;

    rc = ma_device_init(&dev->context, &dev_cfg, &dev->device);
    if (rc != MA_SUCCESS) {
        ma_context_uninit(&dev->context);
        free(dev);
        return NULL;
    }
    dev->device_initialized = 1;
    dev->sample_rate = dev->device.sampleRate;
    dev->channels = dev->device.playback.channels;
    return dev;
}

int32_t grout_audio_device_start(GroutAudioDevice* dev) {
    if (dev == NULL || !dev->device_initialized) {
        return -1;
    }
    return (int32_t)ma_device_start(&dev->device);
}

int32_t grout_audio_device_stop(GroutAudioDevice* dev) {
    if (dev == NULL || !dev->device_initialized) {
        return -1;
    }
    return (int32_t)ma_device_stop(&dev->device);
}

uint32_t grout_audio_device_sample_rate(const GroutAudioDevice* dev) {
    if (dev == NULL || !dev->device_initialized) {
        return 0;
    }
    return dev->sample_rate;
}

uint32_t grout_audio_device_channels(const GroutAudioDevice* dev) {
    if (dev == NULL || !dev->device_initialized) {
        return 0;
    }
    return dev->channels;
}

int32_t grout_audio_device_backend_id(const GroutAudioDevice* dev) {
    if (dev == NULL || !dev->context_initialized) {
        return -1;
    }
    return (int32_t)dev->context.backend;
}

void grout_audio_device_close(GroutAudioDevice* dev) {
    if (dev == NULL) {
        return;
    }
    if (dev->device_initialized) {
        ma_device_uninit(&dev->device);
        dev->device_initialized = 0;
    }
    if (dev->context_initialized) {
        ma_context_uninit(&dev->context);
        dev->context_initialized = 0;
    }
    free(dev);
}
