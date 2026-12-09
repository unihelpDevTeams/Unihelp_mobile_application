import * as FileSystem from 'expo-file-system/legacy';
import { NativeModules, Platform } from 'react-native';

export const MAX_STICKER_VIDEO_BYTES = 3024 * 1024;

// A short sticker can still be huge when it comes from a modern phone. Try
// progressively smaller encodes and verify the result instead of trusting a
// codec's estimated size.
const PROFILES = [
  { maxSize: 720, bitrate: 700000 },
  { maxSize: 640, bitrate: 500000 },
  { maxSize: 480, bitrate: 320000 },
  { maxSize: 360, bitrate: 220000, stripAudio: true },
];

let compressorModule;
function getVideoCompressor() {
  if (Platform.OS === 'web') throw new Error('Video compression is available in the Android and iOS app only.');
  // Avoid importing the package in Expo Go or an old dev client. Its module
  // intentionally throws from NativeEventEmitter when the native side is not
  // installed, which otherwise appears as an uncaught red-screen error.
  if (!NativeModules.Compressor && !globalThis.__turboModuleProxy) {
    throw new Error('Video compression is not available in this build. Use a fresh development build, not Expo Go.');
  }
  if (!compressorModule) {
    try {
      // Load this native module only when compression is requested. This keeps
      // Expo Go/web preview and the rest of the app from crashing at startup.
      compressorModule = require('react-native-compressor').default;
    } catch (_error) {
      throw new Error('Video compression is not available in this build. Install a fresh development build and try again.');
    }
  }
  return compressorModule;
}

export async function compressVideoForSticker(media, { onProgress } = {}) {
  if (!media?.uri) throw new Error('The selected video is unavailable.');
  const sourceInfo = await FileSystem.getInfoAsync(media.uri);
  const sourceBytes = Number(sourceInfo.size || media.fileSize || 0);
  if (sourceBytes > 0 && sourceBytes <= MAX_STICKER_VIDEO_BYTES) {
    onProgress?.(100);
    return media;
  }

  let lastError;
  const VideoCompressor = getVideoCompressor();
  for (let index = 0; index < PROFILES.length; index += 1) {
    const profile = PROFILES[index];
    try {
      const outputUri = await VideoCompressor.compress(
        media.uri,
        { ...profile, compressionMethod: 'manual', preserveMetadata: false },
        (value) => onProgress?.(Math.round((index * 100 + Number(value || 0)) / PROFILES.length)),
      );
      const outputInfo = await FileSystem.getInfoAsync(outputUri);
      const outputBytes = Number(outputInfo.size || 0);
      if (outputBytes > 0 && outputBytes <= MAX_STICKER_VIDEO_BYTES) {
        onProgress?.(100);
        return {
          ...media,
          uri: outputUri,
          type: 'video',
          mimeType: 'video/mp4',
          fileSize: outputBytes,
          name: `${String(media.name || 'sticker-video').replace(/\.[^/.]+$/, '')}.mp4`,
        };
      }
      if (outputUri && outputUri !== media.uri) await FileSystem.deleteAsync(outputUri, { idempotent: true }).catch(() => {});
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(lastError?.message || 'This video could not be compressed below 3024 KB. Try a shorter clip.');
}
