import React, { useEffect, useRef, useState } from 'react';
import {
  Upload,
  ScanFace,
  AlertTriangle,
  CheckCircle2,
  ArrowRight,
  Users,
  ShieldAlert,
} from 'lucide-react';
import { useWorkspace } from '../context/WorkspaceContext';
import { MAX_UPLOAD_BYTES, validateImageMagicBytes } from '../lib/biometrics';
import {
  ACTIVE_MODEL_METADATA,
  detectAndExtractFaces,
  loadImageElement,
  sha256FileBrowser,
} from '../lib/faceEngine';
import { SYNTHETIC_IMAGES } from '../lib/sandboxSeed';
import type { DetectedFaceBox } from '../lib/types';

export const FaceDetectionView: React.FC = () => {
  const { activeProbe, setActiveProbe, setActiveScreen, cases } = useWorkspace();
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showLandmarks, setShowLandmarks] = useState(true);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runDetectionOnSource = async (meta: {
    imageUrl: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
    sha256Checksum: string;
  }) => {
    setAnalyzing(true);
    setErrorMsg(null);
    try {
      const img = await loadImageElement(meta.imageUrl);
      setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
      const faces = await detectAndExtractFaces(img);

      setActiveProbe({
        probeId: null,
        caseId: cases[0]?.id || null,
        imageUrl: meta.imageUrl,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        fileSize: meta.fileSize,
        sha256Checksum: meta.sha256Checksum,
        detectedFaces: faces,
        selectedFaceIndex: 0,
      });

      if (faces.length === 0) {
        setErrorMsg(
          'No detectable faces found in this image. Upload a clearer JPEG/PNG/WebP image with at least one unobstructed face.'
        );
      }
    } catch (err) {
      console.error('Face detection error:', err);
      setErrorMsg(
        err instanceof Error ? err.message : 'Neural face detection failed on this image.'
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    setErrorMsg(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      const check = validateImageMagicBytes(bytes, file.type, MAX_UPLOAD_BYTES);
      if (!check.valid) {
        setErrorMsg(check.reason || 'File rejected by security magic-byte inspection.');
        return;
      }

      const checksum = await sha256FileBrowser(file);
      const objectUrl = URL.createObjectURL(file);

      await runDetectionOnSource({
        imageUrl: objectUrl,
        fileName: file.name,
        mimeType: check.detectedMime || file.type,
        fileSize: file.size,
        sha256Checksum: checksum,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to process uploaded image.');
    }
  };

  const handleQuickLoadSynthetic = async (key: keyof typeof SYNTHETIC_IMAGES, label: string) => {
    const url = SYNTHETIC_IMAGES[key];
    try {
      const resp = await fetch(url);
      const blob = await resp.blob();
      const checksum = await sha256FileBrowser(blob);
      await runDetectionOnSource({
        imageUrl: url,
        fileName: `${label}.jpg`,
        mimeType: 'image/jpeg',
        fileSize: blob.size,
        sha256Checksum: checksum,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load synthetic evaluation probe.');
    }
  };

  // Render image + detected face bounding boxes + optional 68 landmarks onto canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeProbe?.imageUrl) return;

    let cancelled = false;
    void loadImageElement(activeProbe.imageUrl).then((img) => {
      if (cancelled) return;
      const w = img.naturalWidth || 800;
      const h = img.naturalHeight || 500;
      canvas.width = w;
      canvas.height = h;
      setNaturalSize({ w, h });

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const scaleLine = Math.max(2, Math.round(w / 320));
      const fontSize = Math.max(12, Math.round(w / 68));

      activeProbe.detectedFaces.forEach((face: DetectedFaceBox) => {
        const isSelected = face.faceIndex === activeProbe.selectedFaceIndex;
        const color =
          face.qualityState === 'INCONCLUSIVE'
            ? '#f87171'
            : isSelected
              ? '#38bdf8'
              : '#94a3b8';

        ctx.strokeStyle = color;
        ctx.lineWidth = isSelected ? scaleLine * 1.5 : scaleLine;
        ctx.strokeRect(face.x, face.y, face.width, face.height);

        // Corner brackets for selected face
        if (isSelected) {
          const corner = Math.max(12, Math.round(face.width * 0.14));
          ctx.lineWidth = scaleLine * 2.2;
          ctx.beginPath();
          // Top-left
          ctx.moveTo(face.x, face.y + corner);
          ctx.lineTo(face.x, face.y);
          ctx.lineTo(face.x + corner, face.y);
          // Top-right
          ctx.moveTo(face.x + face.width - corner, face.y);
          ctx.lineTo(face.x + face.width, face.y);
          ctx.lineTo(face.x + face.width, face.y + corner);
          // Bottom-left
          ctx.moveTo(face.x, face.y + face.height - corner);
          ctx.lineTo(face.x, face.y + face.height);
          ctx.lineTo(face.x + corner, face.y + face.height);
          // Bottom-right
          ctx.moveTo(face.x + face.width - corner, face.y + face.height);
          ctx.lineTo(face.x + face.width, face.y + face.height);
          ctx.lineTo(face.x + face.width, face.y + face.height - corner);
          ctx.stroke();
        }

        // Compact clamped label plate above box
        const labelText = `#${face.faceIndex + 1} · ${face.qualityState}`;
        ctx.font = `600 ${fontSize}px "IBM Plex Mono", monospace`;
        const textWidth = ctx.measureText(labelText).width;
        const padX = 6;
        const labelW = textWidth + padX * 2;
        const labelH = fontSize + 8;
        const labelX = Math.max(0, Math.min(w - labelW, face.x));
        const labelY = Math.max(0, face.y - labelH - 4);
        ctx.fillStyle = 'rgba(7, 11, 20, 0.9)';
        ctx.fillRect(labelX, labelY, labelW, labelH);
        ctx.fillStyle = color;
        ctx.fillText(labelText, labelX + padX, labelY + fontSize);

        // Optional 68-point facial landmarks
        if (showLandmarks && face.landmarks) {
          ctx.fillStyle = isSelected ? 'rgba(56, 189, 248, 0.85)' : 'rgba(148, 163, 184, 0.55)';
          const r = Math.max(1.8, w / 500);
          for (const pt of face.landmarks) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      });
    }).catch(() => {
      if (!cancelled) {
        setErrorMsg('Unable to render probe image on canvas. Please re-upload or select another probe.');
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeProbe, showLandmarks]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current || !activeProbe || !naturalSize) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const clickX = ((e.clientX - rect.left) / rect.width) * naturalSize.w;
    const clickY = ((e.clientY - rect.top) / rect.height) * naturalSize.h;

    const hit = activeProbe.detectedFaces.find(
      (f) => clickX >= f.x && clickX <= f.x + f.width && clickY >= f.y && clickY <= f.y + f.height
    );
    if (hit) {
      setActiveProbe((prev) => (prev ? { ...prev, selectedFaceIndex: hit.faceIndex } : prev));
    }
  };

  const selectedFace = activeProbe?.detectedFaces[activeProbe.selectedFaceIndex] || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div>
          <p className="text-xs text-sky-400 font-medium mb-1">Biometric Intake &amp; Quality Gate</p>
          <h1 className="font-display text-2xl font-bold text-slate-50 tracking-tight">
            Face Detection Workspace
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Validate file signatures, detect single or multiple faces, inspect quality &amp; pose
            metrics, and select the target face before authorized gallery comparison.
          </p>
        </div>

        <button
          type="button"
          disabled={!selectedFace}
          onClick={() => setActiveScreen('matching')}
          className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-40 text-slate-950 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-2"
        >
          <span>Proceed to Authorized Matching</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>

      {/* Upload & Synthetic Test Probe Controls */}
      <section className="bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFileUpload(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={analyzing}
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 text-xs font-semibold flex items-center gap-2 whitespace-nowrap"
            >
              <Upload className="w-4 h-4" />
              <span>{analyzing ? 'Running Neural Detector...' : 'Upload Permitted Image'}</span>
            </button>

            <span className="text-xs text-slate-500">or load synthetic test probe:</span>

            <button
              type="button"
              disabled={analyzing}
              onClick={() => void handleQuickLoadSynthetic('groupProbe', 'synthetic_atrium_group')}
              className="px-3 py-2 rounded-lg bg-[#070B14] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
            >
              <Users className="w-3.5 h-3.5 text-sky-400" />
              <span>Multi-Face Group Probe (3 Subjects)</span>
            </button>

            <button
              type="button"
              disabled={analyzing}
              onClick={() => void handleQuickLoadSynthetic('arjun', 'synthetic_probe_arjun')}
              className="px-3 py-2 rounded-lg bg-[#070B14] hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 whitespace-nowrap"
            >
              Single Subject Probe (Arjun)
            </button>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-300 select-none">
            <input
              type="checkbox"
              checked={showLandmarks}
              onChange={(e) => setShowLandmarks(e.target.checked)}
              className="rounded border-slate-600 bg-[#070B14] text-sky-500"
            />
            <span>Show 68-Point Facial Landmarks</span>
          </label>
        </div>

        <p className="text-[11px] text-slate-500">
          Intake security: Magic-byte verification (JPEG / PNG / WebP only, max 10 MB, polyglot
          script rejection) · Model: {ACTIVE_MODEL_METADATA.detectorVersion}
        </p>

        {errorMsg && (
          <div
            role="alert"
            className="p-3 rounded-lg bg-red-950/50 border border-red-800/70 text-xs text-red-200 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}
      </section>

      {/* Main Detection Viewport + Face Quality Telemetry */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Canvas Surface */}
        <section className="lg:col-span-8 bg-[#0E1525] border border-slate-800/80 rounded-xl p-4">
          {!activeProbe ? (
            <div className="aspect-16/9 rounded-lg border border-dashed border-slate-700 bg-[#070B14] flex flex-col items-center justify-center p-8 text-center">
              <ScanFace className="w-10 h-10 text-slate-600 mb-3" />
              <p className="text-sm font-medium text-slate-200">No Probe Image Loaded</p>
              <p className="text-xs text-slate-400 mt-1 max-w-md">
                Upload a permitted JPEG, PNG, or WebP file—or load the Multi-Face Group Probe
                above—to run real SSD-MobileNetV1 detection, 68-point landmarks, and 128-d ResNet
                embedding extraction.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-mono truncate">{activeProbe.fileName}</span>
                <span className="font-mono tabular-nums whitespace-nowrap">
                  {activeProbe.detectedFaces.length} face(s) detected · SHA-256{' '}
                  {activeProbe.sha256Checksum.slice(0, 12)}
                </span>
              </div>
              <div className="rounded-lg overflow-hidden bg-[#070B14] border border-slate-800">
                <canvas
                  ref={canvasRef}
                  data-testid="face-detection-canvas"
                  onClick={handleCanvasClick}
                  className="w-full h-auto block cursor-crosshair"
                />
              </div>
              {activeProbe.detectedFaces.length > 1 && (
                <p className="text-xs text-slate-400">
                  Multiple faces detected. Click any bounding box on the image or select a face tab
                  on the right to designate the single intended probe face.
                </p>
              )}
            </div>
          )}
        </section>

        {/* Right Face Selector & Quality Analysis Panel */}
        <aside className="lg:col-span-4 bg-[#0E1525] border border-slate-800/80 rounded-xl p-5 space-y-5">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Detected Faces &amp; Quality
            </h2>
            <span className="font-mono tabular-nums text-xs text-slate-400">
              {activeProbe?.detectedFaces.length || 0} found
            </span>
          </div>

          {!activeProbe || activeProbe.detectedFaces.length === 0 ? (
            <p className="text-xs text-slate-400">
              Load an image to inspect face bounding boxes, sharpness, brightness, yaw/roll pose
              estimates, and embedding status.
            </p>
          ) : (
            <>
              {/* Face Selection Tabs */}
              <div className="flex flex-wrap gap-2" role="tablist" aria-label="Detected faces">
                {activeProbe.detectedFaces.map((face) => {
                  const selected = face.faceIndex === activeProbe.selectedFaceIndex;
                  return (
                    <button
                      key={face.faceIndex}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() =>
                        setActiveProbe((prev) =>
                          prev ? { ...prev, selectedFaceIndex: face.faceIndex } : prev
                        )
                      }
                      className={`px-3 py-1.5 rounded-md text-xs font-mono transition-colors whitespace-nowrap ${
                        selected
                          ? 'bg-sky-500 text-slate-950 font-semibold'
                          : 'bg-[#070B14] border border-slate-700 text-slate-300 hover:text-slate-100'
                      }`}
                    >
                      Face #{face.faceIndex + 1}
                    </button>
                  );
                })}
              </div>

              {selectedFace && (
                <div className="space-y-4">
                  {/* Overall Quality Gate */}
                  <div className="p-3.5 rounded-lg bg-[#070B14] border border-slate-800">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-400">Quality Gate</span>
                      <span
                        className={`text-xs font-mono font-semibold flex items-center gap-1.5 ${
                          selectedFace.qualityState === 'ACCEPTABLE'
                            ? 'text-emerald-400'
                            : selectedFace.qualityState === 'WARNING'
                              ? 'text-amber-400'
                              : 'text-red-400'
                        }`}
                      >
                        {selectedFace.qualityState === 'ACCEPTABLE' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <ShieldAlert className="w-3.5 h-3.5" />
                        )}
                        {selectedFace.qualityState}
                      </span>
                    </div>
                    <p className="mt-2 font-mono tabular-nums text-xs text-slate-300">
                      Quality Score: {selectedFace.qualityScore.toFixed(2)} · Detector Conf:{' '}
                      {selectedFace.detectionScore.toFixed(3)}
                    </p>
                    {selectedFace.warnings.length > 0 && (
                      <p className="mt-2 text-xs text-amber-300">
                        Warnings: {selectedFace.warnings.join(', ')}
                      </p>
                    )}
                    {selectedFace.qualityState === 'INCONCLUSIVE' && (
                      <p className="mt-2 text-[11px] text-red-300">
                        Low-quality probe: matching will return &ldquo;Unable to assess /
                        Inconclusive&rdquo; rather than forcing a candidate match.
                      </p>
                    )}
                  </div>

                  {/* Detailed Metrics Table */}
                  <dl className="divide-y divide-slate-800/70 text-xs">
                    <div className="py-2 flex justify-between">
                      <dt className="text-slate-400">Face Region Size</dt>
                      <dd className="font-mono tabular-nums text-slate-200">
                        {selectedFace.metrics.facePixelWidth} × {selectedFace.metrics.facePixelHeight} px
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between">
                      <dt className="text-slate-400">Laplacian Sharpness</dt>
                      <dd className="font-mono tabular-nums text-slate-200">
                        {selectedFace.metrics.sharpnessScore} / 100
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between">
                      <dt className="text-slate-400">Mean Luminance</dt>
                      <dd className="font-mono tabular-nums text-slate-200">
                        {selectedFace.metrics.brightnessScore} / 255
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between">
                      <dt className="text-slate-400">Estimated Yaw / Roll</dt>
                      <dd className="font-mono tabular-nums text-slate-200">
                        {selectedFace.metrics.estimatedYawDeg}° / {selectedFace.metrics.estimatedRollDeg}°
                      </dd>
                    </div>
                    <div className="py-2 flex justify-between">
                      <dt className="text-slate-400">Embedding Vector</dt>
                      <dd className="font-mono tabular-nums text-sky-300">
                        {selectedFace.embedding ? `${selectedFace.embedding.length}-d L2 Ready` : 'None'}
                      </dd>
                    </div>
                  </dl>

                  <button
                    type="button"
                    onClick={() => setActiveScreen('matching')}
                    className="w-full py-2.5 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold transition-colors flex items-center justify-center gap-2"
                  >
                    <span>Compare Face #{selectedFace.faceIndex + 1} Against Authorized Gallery</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
