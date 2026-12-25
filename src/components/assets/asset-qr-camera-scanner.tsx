"use client";

import jsQR from "jsqr";
import { Camera, CameraOff, ScanLine } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { StatusBanner } from "@/components/ui/status-banner";

import { extractAssetCodeFromQrText } from "./assets-ui-model";

type BarcodeDetectorLike = {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
};

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike;

export function AssetQrCameraScannerDialog({
  open,
  onOpenChange,
  onScanned,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onScanned: (assetCodeOrRef: string, rawText: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDecodedRef = useRef<{ value: string; at: number } | null>(null);

  const [cameraState, setCameraState] = useState<
    "idle" | "starting" | "active" | "error"
  >("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastScannedText, setLastScannedText] = useState<string | null>(null);

  const stopCameraStreams = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    stopCameraStreams();
    setCameraState("idle");
  }, [stopCameraStreams]);

  useEffect(() => {
    if (!open) {
      stopCameraStreams();
      return;
    }

    let cancelled = false;

    const start = async () => {
      await Promise.resolve();
      if (cancelled) return;
      setErrorMessage(null);
      setLastScannedText(null);
      setCameraState("starting");
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        if (!cancelled) {
          setCameraState("error");
          setErrorMessage(
            "Trình duyệt hoặc kết nối hiện tại không hỗ trợ truy cập Camera. Vui lòng mở qua HTTPS trên điện thoại/laptop hoặc nhập mã thủ công.",
          );
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        if (cancelled) return;
        setCameraState("active");

        const globalWindow = window as unknown as {
          BarcodeDetector?: BarcodeDetectorCtor;
        };
        let detector: BarcodeDetectorLike | null = null;
        if (typeof globalWindow.BarcodeDetector === "function") {
          try {
            detector = new globalWindow.BarcodeDetector({ formats: ["qr_code"] });
          } catch {
            detector = null;
          }
        }

        let lastScanTick = 0;
        const scanFrame = async (now: number) => {
          if (cancelled) return;
          const v = videoRef.current;
          if (v && v.readyState >= 2 && now - lastScanTick >= 180) {
            lastScanTick = now;
            let decodedRaw: string | null = null;

            if (detector) {
              try {
                const hits = await detector.detect(v);
                const firstVal = hits.find((h) => typeof h.rawValue === "string" && h.rawValue.trim() !== "")?.rawValue;
                if (firstVal) decodedRaw = firstVal.trim();
              } catch {
                // Fall back to jsQR below
              }
            }

            if (!decodedRaw && canvasRef.current && v.videoWidth > 0 && v.videoHeight > 0) {
              const canvas = canvasRef.current;
              const targetW = Math.min(720, v.videoWidth);
              const scale = targetW / v.videoWidth;
              const targetH = Math.max(1, Math.round(v.videoHeight * scale));
              if (canvas.width !== targetW || canvas.height !== targetH) {
                canvas.width = targetW;
                canvas.height = targetH;
              }
              const ctx = canvas.getContext("2d", { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(v, 0, 0, targetW, targetH);
                const imgData = ctx.getImageData(0, 0, targetW, targetH);
                const result = jsQR(imgData.data, targetW, targetH, {
                  inversionAttempts: "dontInvert",
                });
                if (result?.data) {
                  decodedRaw = result.data.trim();
                }
              }
            }

            if (decodedRaw && !cancelled) {
              const extracted = extractAssetCodeFromQrText(decodedRaw);
              const prev = lastDecodedRef.current;
              if (extracted && (!prev || prev.value !== extracted || now - prev.at > 1800)) {
                lastDecodedRef.current = { value: extracted, at: now };
                setLastScannedText(extracted);
                onScanned(extracted, decodedRaw);
                stopCamera();
                onOpenChange(false);
                return;
              }
            }
          }
          if (!cancelled) {
            rafRef.current = window.requestAnimationFrame((ts) => {
              void scanFrame(ts);
            });
          }
        };

        rafRef.current = window.requestAnimationFrame((ts) => {
          void scanFrame(ts);
        });
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "Bạn chưa cấp quyền truy cập Camera cho trình duyệt. Vui lòng bật quyền Camera rồi thử lại."
            : "Không thể mở Camera thiết bị lúc này. Kiểm tra lại thiết bị hoặc dùng ô gõ/máy quét mã vạch.";
        setCameraState("error");
        setErrorMessage(msg);
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopCameraStreams();
    };
  }, [onOpenChange, onScanned, open, stopCamera, stopCameraStreams]);

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) stopCamera();
        onOpenChange(next);
      }}
      title="Quét mã QR tài sản bằng Camera"
      description="Đưa tem QR gắn trên máy tính, điện thoại, thiết bị hoặc thẻ tài sản vào khung hình để kiểm kê nhanh."
      dataTestId="asset-qr-camera-scanner-dialog"
    >
      <div className="space-y-3">
        {errorMessage ? (
          <StatusBanner tone="warning" title="Chưa mở được Camera">
            {errorMessage}
          </StatusBanner>
        ) : null}

        <div className="relative overflow-hidden rounded-xl border border-border bg-slate-950 aspect-[4/3] w-full flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className="h-full w-full object-cover"
            data-testid="asset-qr-camera-video"
          />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
          {cameraState === "starting" ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/75 text-white text-xs">
              <Camera className="h-6 w-6 animate-pulse" aria-hidden="true" />
              <span>Đang khởi động Camera…</span>
            </div>
          ) : null}
          {cameraState === "error" ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/85 text-slate-200 text-xs px-4 text-center">
              <CameraOff className="h-7 w-7 text-amber-400" aria-hidden="true" />
              <span>Camera không khả dụng</span>
            </div>
          ) : null}
          {cameraState === "active" ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div className="h-48 w-48 rounded-2xl border-2 border-primary shadow-[0_0_0_9999px_rgba(15,23,42,0.45)] flex items-center justify-center">
                <ScanLine className="h-8 w-8 text-primary/80 animate-pulse" />
              </div>
            </div>
          ) : null}
        </div>

        {lastScannedText ? (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-mono text-emerald-800 dark:text-emerald-200">
            Đã nhận mã: <strong>{lastScannedText}</strong>
          </div>
        ) : (
          <p className="text-xs text-muted">
            Hỗ trợ cả mã tài sản (<span className="font-mono">TS-2026-…</span>) lẫn link tem QR in trực tiếp từ BI.
          </p>
        )}

        <div className="flex justify-end border-t border-border pt-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              stopCamera();
              onOpenChange(false);
            }}
          >
            Đóng Camera
          </Button>
        </div>
      </div>
    </FormDialog>
  );
}
