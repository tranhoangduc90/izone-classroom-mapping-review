# Phục hồi ba phép đo Progress Log ngày 09/12/2026

Các kịch bản chỉ dùng dữ liệu giả để mô phỏng tải đọc lịch Portal, lỗi nguồn lịch và thời gian mở phiếu. Bản chuẩn của mã backend tại thời điểm đo là `ad6e85e1b6809a875046a3a8fdd52e504d0a85e4`. Gói này lưu nguyên byte ba kịch bản phát sinh, tách khỏi bộ test thường chạy.

Khôi phục từng trường hợp vào thư mục thử riêng. Dựng `backend/` từ commit đã ghim. Sao chép tệp `.txt` bên dưới thư mục trường hợp về đúng đường dẫn tương đối, bỏ phần đuôi `.txt`. Kiểm SHA-256 với bảng dưới đây trước khi chạy. Hai kịch bản lịch mô phỏng upstream trong bộ nhớ. Kịch bản mở phiếu dùng fixture Express và PGlite.

| Tệp lưu | SHA-256 của tệp phục hồi |
|---|---|
| `portal-peak/cache-study.mjs.txt` | `d69421a0e4c92937f39e057893897c3ac9ad83716b027b6e7971dbbe5619964e` |
| `portal-schedule/cache-study.mjs.txt` | `44be54ba837a0316bf4f687dcf78c582ffef562d32d6bcbcbca814d937465f26` |
| `progress-open/backend/test/progress-open-measurement.test.js.txt` | `8679c4e38b47f53343f255d0ef98275289e7024cd348707041293e80398b0909` |
