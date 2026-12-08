import * as faceapi from '@vladmandic/face-api';
import { assessFaceQuality } from './biometrics';
import type { DetectedFaceBox } from './types';

let modelsLoaded = false;
let modelLoadPromise: Promise<void> | null = null;

export const ACTIVE_MODEL_METADATA = {
  modelKey: 'faceapi-ssd-mobilenetv1-resnet128-v1',
  detectorVersion: 'SSD-MobileNetV1 + FaceLandmark68Net',
  embeddingVersion: 'ResNet34-128d-FaceRecognitionNet',
  embeddingDim: 128,
};

/**
 * Loads locally hosted pretrained TensorFlow.js neural network weights from /models.
 * Zero external CDN dependencies.
 */
export async function ensureFaceModelsLoaded(): Promise<void> {
  if (modelsLoaded) return;
  if (modelLoadPromise) return modelLoadPromise;

  modelLoadPromise = (async () => {
    const modelUrl = '/models';
    await Promise.all([
      faceapi.nets.ssdMobilenetv1.loadFromUri(modelUrl),
      faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
      faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
    ]);
    modelsLoaded = true;
  })();

  try {
    await modelLoadPromise;
  } catch (err) {
    modelLoadPromise = null;
    throw err;
  }
}

/**
 * Computes real Laplacian sharpness variance and mean luminance from an image's detected face ROI.
 */
function analyzeFaceRegionPixels(
  img: HTMLImageElement | HTMLCanvasElement,
  box: { x: number; y: number; width: number; height: number }
): { sharpnessScore: number; brightnessScore: number } {
  const sampleSize = 64;
  const canvas = document.createElement('canvas');
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { sharpnessScore: 45, brightnessScore: 128 };

  const sx = Math.max(0, Math.floor(box.x));
  const sy = Math.max(0, Math.floor(box.y));
  const sw = Math.max(8, Math.floor(box.width));
  const sh = Math.max(8, Math.floor(box.height));

  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sampleSize, sampleSize);
  const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);

  const gray = new Float32Array(sampleSize * sampleSize);
  let sumLum = 0;
  for (let i = 0; i < gray.length; i++) {
    const lum = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    gray[i] = lum;
    sumLum += lum;
  }
  const brightnessScore = Number((sumLum / gray.length).toFixed(1));

  // Discrete 3x3 Laplacian variance for edge sharpness estimation
  let lapSum = 0;
  let lapSqSum = 0;
  let count = 0;
  for (let y = 1; y < sampleSize - 1; y++) {
    for (let x = 1; x < sampleSize - 1; x++) {
      const idx = y * sampleSize + x;
      const lap =
        gray[idx - sampleSize] +
        gray[idx + sampleSize] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      count++;
    }
  }
  const mean = lapSum / Math.max(1, count);
  const variance = lapSqSum / Math.max(1, count) - mean * mean;
  const sharpnessScore = Number(Math.min(100, Math.sqrt(Math.max(0, variance)) * 2.2).toFixed(1));

  return { sharpnessScore, brightnessScore };
}

/**
 * Estimates yaw and roll angles from 68-point facial landmarks.
 */
function estimatePoseFromLandmarks(positions: Array<{ x: number; y: number }>): {
  yawDeg: number;
  rollDeg: number;
} {
  if (positions.length < 68) return { yawDeg: 0, rollDeg: 0 };
  const leftEye = positions[36];
  const rightEye = positions[45];
  const noseTip = positions[30];

  const dx = rightEye.x - leftEye.x;
  const dy = rightEye.y - leftEye.y;
  const rollDeg = Number(((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(1));

  const eyeMidX = (leftEye.x + rightEye.x) / 2;
  const interOcular = Math.max(1, Math.hypot(dx, dy));
  const noseOffsetRatio = (noseTip.x - eyeMidX) / interOcular;
  const yawDeg = Number(Math.max(-65, Math.min(65, noseOffsetRatio * 85)).toFixed(1));

  return { yawDeg, rollDeg };
}

export async function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image for face detection.'));
    img.src = src;
  });
}

/**
 * Runs real multi-face detection, 68-point landmarks, quality checks, and 128-d embedding extraction.
 */
export async function detectAndExtractFaces(
  img: HTMLImageElement | HTMLCanvasElement
): Promise<DetectedFaceBox[]> {
  await ensureFaceModelsLoaded();

  const rawDetections = await faceapi
    .detectAllFaces(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.25 }))
    .withFaceLandmarks()
    .withFaceDescriptors();

  // Filter out tiny background artifacts while keeping all genuine foreground subjects
  const detections = rawDetections.filter(
    (d) => d.detection.box.width >= 28 && d.detection.box.height >= 28
  );

  // Sort left-to-right for stable indexing
  detections.sort((a, b) => a.detection.box.x - b.detection.box.x);

  return detections.map((det, idx) => {
    const box = det.detection.box;
    const pts = det.landmarks.positions.map((p) => ({ x: p.x, y: p.y }));
    const { sharpnessScore, brightnessScore } = analyzeFaceRegionPixels(img, box);
    const { yawDeg, rollDeg } = estimatePoseFromLandmarks(pts);

    const quality = assessFaceQuality({
      facePixelWidth: Math.round(box.width),
      facePixelHeight: Math.round(box.height),
      sharpnessScore,
      brightnessScore,
      estimatedYawDeg: yawDeg,
      estimatedRollDeg: rollDeg,
      detectionScore: det.detection.score,
    });

    // L2-normalize 128-d descriptor
    const rawVec = Array.from(det.descriptor);
    const norm = Math.sqrt(rawVec.reduce((acc, v) => acc + v * v, 0)) || 1;
    const embedding = rawVec.map((v) => Number((v / norm).toFixed(6)));

    return {
      faceIndex: idx,
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
      detectionScore: Number(det.detection.score.toFixed(3)),
      qualityState: quality.state,
      qualityScore: quality.score,
      warnings: quality.warnings,
      metrics: {
        facePixelWidth: Math.round(box.width),
        facePixelHeight: Math.round(box.height),
        sharpnessScore,
        brightnessScore,
        estimatedYawDeg: yawDeg,
        estimatedRollDeg: rollDeg,
      },
      landmarks: pts,
      embedding,
    };
  });
}

/**
 * Computes SHA-256 hex checksum of a File/Blob in browser using Web Crypto API.
 */
export async function sha256FileBrowser(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
