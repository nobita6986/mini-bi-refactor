# Chấm công NLĐ trên web Việc làm miền Bắc

Đợt 1 đã được UAT và merge vào `main` tại `7515bdaf`. Đợt 2 nằm trong Draft PR #68 và chỉ mở cho cổng NLĐ trên web.

## Đăng nhập và phạm vi

- `vieclammienbac.com.vn/login` dùng số CCCD và mật khẩu. Tin việc làm và ứng tuyển công khai tiếp tục dùng các tuyến hiện có.
- Cổng Việc làm chỉ mở các tuyến NLĐ đã liệt kê trong proxy. API đăng nhập từ host này chỉ nhận chế độ NLĐ. Phiên xác thực dùng cookie theo host.
- Cấp tài khoản và đăng nhập trên web BI giữ hành vi Đợt 1. App iOS và Android nằm ngoài phạm vi.

## Ghi chấm công

- `GET /api/worker/attendance/context` trả đợt làm việc đủ điều kiện, ca mở và yêu cầu GPS/ảnh.
- `POST /api/worker/attendance/punch` nhận một multipart request gồm metadata, GPS và ảnh khi bắt buộc. Máy chủ xác minh ảnh và đợt làm việc, kiểm tra khoảng cách 200 m theo tọa độ đã xác minh của dự án và ghi Vào/Ra.
- API tạo key riêng cho từng lần tải ảnh trực tiếp vào bucket NLĐ. PostgreSQL lưu đúng key của lượt thắng và dùng mã do browser gửi để trả lại kết quả đã ghi. Khi kết quả ghi chưa rõ, ảnh của lượt đó được giữ để tránh mất chứng từ.
- Migration `20261201170000_worker_attendance_dot2.sql` nối tiếp mốc 275 và tạo bảng chấm công, bảng ảnh riêng với RPC chỉ dành cho máy chủ.

## Lịch sử và ảnh

- `GET /api/worker/attendance/history` phân trang theo ca, giữ giờ Vào/Ra và kết quả kể cả ca cũ.
- `GET /api/worker/attendance/photos/<eventId>` chỉ trả ảnh thuộc ca của NLĐ đang đăng nhập. Quá 60 ngày từ thời điểm ghi nhận lượt Vào, API trả `410` trước khi truy cập kho. Cả hai ảnh của ca đều hết quyền hiển thị. Màn hình chỉ hiện thông báo.
- Thời hạn trên là quy tắc hiển thị và truy cập ảnh. Kho ảnh có thể quản lý vòng đời độc lập với ứng dụng.

## UAT trước khi mở

Bật `WORKER_PORTAL_ENABLED=true` và `WORKER_ATTENDANCE_ENABLED=true` trên bản web preview. Cấu hình bucket NLĐ riêng. Dùng dữ liệu UAT và dự án đã xác minh tọa độ. Kiểm đăng nhập CCCD có số 0 đầu, phiên hết hạn, trong/ngoài 200 m, ca qua nửa đêm, thử lại và ca quá 60 ngày phát sinh 0 request ảnh.
