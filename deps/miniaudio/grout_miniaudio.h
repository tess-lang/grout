#ifndef GROUT_MINIAUDIO_H
#define GROUT_MINIAUDIO_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct GroutAudioDevice GroutAudioDevice;

typedef void (*GroutAudioCallback)(
    void* user_data,
    float* out_pcm,
    uint32_t frame_count,
    uint32_t channels
);

typedef enum GroutAudioBackend {
    GROUT_AUDIO_BACKEND_AUTO = 0,
    GROUT_AUDIO_BACKEND_NULL = 1
} GroutAudioBackend;

/* Packed miniaudio version: (major << 16) | (minor << 8) | revision. */
uint32_t grout_audio_version_packed(void);

/* Open a playback audio device outputting interleaved F32 PCM frames. Returns NULL on error. */
GroutAudioDevice* grout_audio_device_open(
    uint32_t sample_rate,
    uint32_t channels,
    uint32_t period_frames,
    int32_t backend,
    GroutAudioCallback callback,
    void* user_data
);

/* Start invoking the playback callback on the audio thread. Returns 0 on success. */
int32_t grout_audio_device_start(GroutAudioDevice* dev);

/* Stop playback callbacks cleanly (blocks until any in-flight callback exits). Returns 0 on success. */
int32_t grout_audio_device_stop(GroutAudioDevice* dev);

/* Query the actual negotiated device sample rate in Hz. */
uint32_t grout_audio_device_sample_rate(const GroutAudioDevice* dev);

/* Query the actual negotiated channel count. */
uint32_t grout_audio_device_channels(const GroutAudioDevice* dev);

/* Query the active miniaudio backend ID (ma_backend enum value, or -1 if null). */
int32_t grout_audio_device_backend_id(const GroutAudioDevice* dev);

/* Stop and destroy the audio device and its underlying context. Safe to call with NULL. */
void grout_audio_device_close(GroutAudioDevice* dev);

#ifdef __cplusplus
}
#endif

#endif /* GROUT_MINIAUDIO_H */
