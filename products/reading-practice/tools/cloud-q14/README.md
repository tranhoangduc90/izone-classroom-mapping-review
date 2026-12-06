# Reading Q14 trên Codex Cloud

Ca này chạy Reading Practice với đề, Docs và học viên giả. Chromium kiểm Q14 ở 1440×900 và 390×844, xác nhận đáp án `i` qua API và hiển thị dẫn chứng đoạn A. Preview chỉ nghe trên loopback.

Chọn Codex Cloud mặc định với Node 24. Dùng đường dẫn scratch mới cho lần dựng đầu. Script ghim đồng thời hai commit Pages và Mapping Review đã kiểm, cài bằng lockfile backend và ghim Playwright 1.65.2. Nếu Cloud chưa có Chromium, script dùng trình cài gói được cấp cho Cloud. Khi dùng Linux khác, cung cấp Chromium trước.

```bash
bash products/reading-practice/tools/cloud-q14/run.sh --all /workspace/scratch/reading-q14-recovery
```

Để chuẩn bị trước khi chạy ca, dùng `--prepare` với đường dẫn mới. Task sau dùng `--run` và cùng đường dẫn staging. Mỗi lần `--run` tạo thư mục dữ liệu thử, cổng local và bằng chứng riêng. Chạy một ca Q14 tại một thời điểm cho mỗi staging.

Đọc ba loại dòng kết quả. `Q14_HEAD` ghi SHA nguồn, `Q14_TIME` ghi mốc theo UTC và `Q14_RESULT` ghi các kiểm tra. `Q14_PNG` ghi đường dẫn ảnh và SHA-256. Khi lỗi, đọc stderr và `server.log` trong thư mục `run.*` mà script in ra. Tạo một scratch mới nếu dựng dở. Khi mất staging, lấy lại script từ Git và chạy `--all`.

Khi cập nhật hai SHA, đọc diff adapter, thử dựng sạch và chạy lại từ staging trước khi cập nhật IZONE Lab. Quy trình này kiểm fixture Reading. Kiểm Google/Docs thật, SSO giảng viên và thiết bị thật theo đường nghiệm thu của Reading.
