"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { formatWorkerDateVi } from "./worker-portal-shell";

type Episode = { entry_id: string; project_display_name: string };
type AttendanceContext = {
  eligible_episodes: Episode[];
  open_shift: { entry_id: string; event_id: string; checkout_allowed: boolean } | null;
  photo_required: boolean;
};
type PhotoState = "AVAILABLE" | "EXPIRED" | "NONE";
type Shift = {
  event_id: string;
  checkout_event_id: string | null;
  project: string;
  recorded_at: string;
  checkout_at: string | null;
  checkin_photo_state: PhotoState;
  checkout_photo_state: PhotoState;
  status: "COMPLETED" | "MISSING_CHECKOUT" | "OPEN";
};
type History = { items: Shift[]; has_more: boolean };

const base = "/api/worker/attendance";
const expiredPhoto = "Ảnh chấm công chỉ hiển thị trong 60 ngày.";
const messages: Record<string, string> = {
  UNAUTHENTICATED: "Phiên đã hết. Vui lòng đăng nhập lại.",
  WORKER_ATTENDANCE_OUT_OF_RADIUS: "Bạn đang ở ngoài phạm vi 200 m của dự án.",
  WORKER_ATTENDANCE_GPS_ACCURACY_TOO_POOR: "Định vị chưa đủ chính xác. Hãy thử lại ở vị trí thoáng hơn.",
  WORKER_ATTENDANCE_GPS_STALE: "Tọa độ đã hết hạn. Hãy lấy lại vị trí.",
  WORKER_ATTENDANCE_PHOTO_METADATA_INVALID: "Ảnh chưa phù hợp. Hãy chọn ảnh JPEG, PNG hoặc WebP dưới 10 MB.",
  WORKER_ATTENDANCE_PROJECT_LOCATION_UNCONFIRMED: "Dự án chưa xác nhận vị trí chấm công.",
  WORKER_ATTENDANCE_SHIFT_PROJECT_MISMATCH: "Dự án đã đổi trong ca. Vui lòng liên hệ người phụ trách.",
  WORKER_ATTENDANCE_SHIFT_PAIR_WINDOW_EXCEEDED: "Ca đã quá thời gian chấm Ra.",
  WORKER_ATTENDANCE_OPEN_SHIFT_EXISTS: "Bạn đang có ca chưa chấm Ra. Hãy làm mới màn hình.",
  WORKER_ATTENDANCE_NO_OPEN_SHIFT: "Bạn chưa có lượt Vào để chấm Ra.",
};

async function load<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(base + path, { cache: "no-store", signal });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(messages[data?.code] ?? "Chưa tải được dữ liệu chấm công.");
  }
  return response.json() as Promise<T>;
}

function getPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Trình duyệt chưa hỗ trợ định vị."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, () => {
      reject(new Error("Chưa lấy được vị trí. Hãy bật quyền vị trí và thử lại."));
    }, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 });
  });
}

function AttendancePhoto({ state, id, label }: { state: PhotoState; id: string; label: string }) {
  return state === "AVAILABLE" ? (
    <a href={base + "/photos/" + encodeURIComponent(id)} target="_blank" rel="noopener noreferrer"
      className="font-medium text-primary underline underline-offset-2">{label}</a>
  ) : null;
}

export function WorkerAttendanceView() {
  const [context, setContext] = useState<AttendanceContext | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [entry, setEntry] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const pending = useRef<FormData | null>(null);
  const inFlight = useRef(false);
  const [retryable, setRetryable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    void load<AttendanceContext>("/context", controller.signal).then(setContext).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    void load<History>("/history?page=" + page, controller.signal).then(setHistory).catch((err: Error) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [page, revision]);

  const open = context?.open_shift;
  const episodes = context?.eligible_episodes ?? [];
  const entryId = open?.entry_id || (episodes.some((item) => item.entry_id === entry) ? entry : "")
    || (episodes.length === 1 ? episodes[0].entry_id : "");
  const allowed = Boolean(context && entryId && (!open || open.checkout_allowed));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || (!pending.current && (!allowed || !context))) return;
    inFlight.current = true;
    setBusy(true);
    setStatus("");
    setError("");
    setRetryable(false);
    try {
      if (!pending.current) {
        const pos = await getPosition();
        const form = new FormData();
        form.set("metadata", JSON.stringify({
          client_request_id: crypto.randomUUID(),
          punch_type: open ? "CHECK_OUT" : "CHECK_IN",
          paired_checkin_id: open?.event_id ?? null,
          entry_id: entryId,
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy_meters: pos.coords.accuracy,
          gps_captured_at: new Date(pos.timestamp).toISOString(),
        }));
        if (context?.photo_required && photo) form.set("photo", photo);
        pending.current = form;
      }
      const response = await fetch(base + "/punch", {
        method: "POST", body: pending.current, cache: "no-store",
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status < 500) {
          pending.current = null;
          refresh();
        }
        throw new Error(messages[result?.code] ?? "Chưa xác nhận được lượt chấm công. Vui lòng thử lại.");
      }
      if (!result?.recorded_at) throw new Error("Chưa nhận được kết quả. Vui lòng thử lại.");
      pending.current = null;
      setPhoto(null);
      formRef.current?.reset();
      setStatus("Đã chấm " + (result.punch_type === "CHECK_IN" ? "Vào" : "Ra") + " lúc " + formatWorkerDateVi(result.recorded_at) + ".");
      setPage(1);
      refresh();
    } catch (err) {
      setRetryable(pending.current !== null);
      setError(err instanceof Error ? err.message : "Chưa chấm công được.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={open ? "Chấm công ra" : "Chấm công vào"} />
        <form method="post" ref={formRef} onSubmit={submit} className="space-y-4">
          {episodes.length > 1 && !open && (
            <label className="grid gap-1.5 text-sm font-medium">
              Dự án đang làm
              <select required name="entry" value={entry} disabled={busy || retryable} onChange={(event) => setEntry(event.target.value)}
                className="min-h-12 max-w-full rounded-lg border border-border bg-surface px-3 text-base">
                <option value="">Chọn dự án</option>
                {episodes.map((item) => <option key={item.entry_id} value={item.entry_id}>{item.project_display_name}</option>)}
              </select>
            </label>
          )}
          {entryId && <p className="text-sm font-medium">{episodes.find((item) => item.entry_id === entryId)?.project_display_name}</p>}
          {open && !allowed && <p className="text-sm">Ca này cần người phụ trách đối soát trước khi chấm Ra.</p>}
          {context && !open && episodes.length === 0 && <p className="text-sm">Chưa có dự án đang làm đủ điều kiện chấm công.</p>}
          {context?.photo_required && (allowed || episodes.length > 1) && (
            <label className="grid gap-1.5 text-sm font-medium">
              Ảnh chấm công
              <input name="photo" type="file" required disabled={busy || retryable} accept="image/jpeg,image/png,image/webp"
                capture="user" onChange={(event) => setPhoto(event.target.files?.[0] ?? null)} className="min-h-12 max-w-full text-base" />
            </label>
          )}
          {status && <p role="status" className="text-sm text-status-success-text">{status}</p>}
          {error && <p role="alert" className="text-sm text-status-danger-text">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || (!allowed && !retryable)} className="min-h-12">
              {busy ? "Đang chấm công…" : retryable ? "Thử lại" : open ? "Chấm Ra" : "Chấm Vào"}
            </Button>
            <Button type="button" variant="secondary" disabled={busy} className="min-h-12" onClick={() => {
              pending.current = null;
              setRetryable(false);
              setError("");
              refresh();
            }}>Làm mới</Button>
          </div>
        </form>
      </Card>
      <Card>
        <CardHeader title="Lịch sử chấm công" />
        {history === null && <p className="text-sm text-muted">Đang tải lịch sử…</p>}
        {history?.items.length === 0 && <p className="text-sm text-muted">Chưa có ca chấm công.</p>}
        <ul className="divide-y divide-border">
          {history?.items.map((shift) => (
            <li key={shift.event_id} className="space-y-1 py-3 text-sm">
              <p className="font-semibold">{shift.project}</p>
              <p>Vào {formatWorkerDateVi(shift.recorded_at)}</p>
              <p>{shift.checkout_at ? "Ra " + formatWorkerDateVi(shift.checkout_at) : shift.status === "OPEN" ? "Đang trong ca" : "Thiếu lượt Ra"}</p>
              {shift.checkin_photo_state === "EXPIRED" ? (
                <p className="text-muted">{expiredPhoto}</p>
              ) : (
                <div className="flex flex-wrap gap-3">
                  <AttendancePhoto state={shift.checkin_photo_state} id={shift.event_id} label="Xem ảnh Vào" />
                  {shift.checkout_event_id && <AttendancePhoto state={shift.checkout_photo_state} id={shift.checkout_event_id} label="Xem ảnh Ra" />}
                </div>
              )}
            </li>
          ))}
        </ul>
        {history && (page > 1 || history.has_more) && (
          <nav aria-label="Trang lịch sử chấm công" className="mt-3 flex items-center gap-3">
            <Button type="button" variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Trước</Button>
            <span>Trang {page}</span>
            <Button type="button" variant="secondary" disabled={!history.has_more} onClick={() => setPage(page + 1)}>Sau</Button>
          </nav>
        )}
      </Card>
    </div>
  );
}
