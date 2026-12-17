# Listening thực chiến Buổi 15 · Cambridge IELTS 21 Test 1

Áp dụng cho lượt mới của đúng bài và phiên bản trong `src/listening-routes.js`. Giữ nguyên link bài giao và danh sách lớp hiện hành. Không mở thêm lớp hoặc tạo mã giao thứ hai.

## Học viên vào bài

- Link chung giữ màn chọn lớp và tên. Link Docs cá nhân giữ ràng buộc đúng người. Classroom tiếp tục đối chiếu tài khoản và thời gian mở bài. Tên do trình duyệt nhớ không quyết định lộ trình.
- `src/service.js` xác minh phiên và bài giao trước khi gọi `src/listening-preparation.js`. Với Classroom, `src/listening-classroom-mapping.js` đối chiếu lớp và người. Chỉ đọc nguồn nhãn có hiệu lực của Reading `assessment_support.k67_effective_classification`. Chỉ `needs_support` đi vào 20 câu. Nhãn thông thường, đang chờ và thiếu nhãn hợp lệ đi vào 40 câu. Lỗi nguồn yêu cầu thử lại.
- `POST /api/pre-homework` trả bước được phép, lưu tiến độ với phiên bản và số lần cập nhật. `POST /api/pre-homework/audio` kiểm quyền trước khi trả âm thanh của bước đó. Tệp hỏng được thử lại từ bản đã kiểm. Học viên nghe lại thoải mái ở cả hai vòng. Hội thoại cho phép tua. Sau 4/4 hoặc sau 15 phút, ghi đúng kết quả đã làm được. Thao tác ôn không tạo lượt chính và không đẩy trạng thái nộp.
- Ngay trước Bắt đầu hoặc Reset, máy chủ đọc lại phân loại và kiểm phiên bản. Khi lộ trình đổi, giao diện phải hiển thị lại phần chuẩn bị. Trình duyệt cũ cần tải lại. Lượt đã cấp đọc theo cấu hình tại thời điểm bắt đầu. Reset giữ tiến độ ôn hợp lệ của cùng người, lớp, bài và phiên bản.

## Phạm vi, đồng hồ và bài chữa

- Bài đầy đủ giữ câu 1–40 và tệp gốc 1.615.060 ms. Bài hỗ trợ chỉ cấp câu 21–40, có 30.000 ms đọc thêm ở đầu tệp. Part 4 bắt đầu tại 414.235 ms. Audio riêng dài 880.090 ms. Không tăng thời gian khi tải lại hoặc chuyển thiết bị.
- `src/domain.js` đối chiếu vị trí phát với thời gian đã xác nhận của lượt. Hai lộ trình mới bám vị trí phát, chuyển sang rà một lần trong 120.000 ms. Giữ cách đọc nháp cũ. Tổng thời gian lần lượt 1.735.060 và 1.000.090 ms.
- `src/listening-routes.js` lọc nhóm câu, khóa chấm và lời giải theo lượt. Điểm riêng hai phần giữ mẫu số 20, mỗi phần 10 câu. Câu 21–22 và 23–24 tính từng cặp theo hai lựa chọn khác nhau, không phụ thuộc thứ tự.
- Giảng viên xem theo mã lượt ở `src/teacher-progress.js` và đường xem kết quả. Lịch sử có thể có cả hai mẫu số. Ghi đúng ô Listening bằng hàng đợi Docs hiện có, giữ ghi chú thủ công.
- Mã giao diện tương ứng ở `izone-ai-team-pages/listening-practice/`. `app.js` giữ lựa chọn và tiếp tục bài, `listening-preparation.mjs` phục vụ hai vòng, `authored-ui.js` hiển thị hướng dẫn theo phạm vi. R2 và bản dự phòng Pages phải có cùng SHA-256 trong `src/r2-audio-catalog.json`.

## Vận hành

Thư mục riêng được gắn chỉ đọc qua `LISTENING_PRE_HOMEWORK_DIR`. Tệp `pre.json`, các WAV được duyệt, `media.json`, MP3 và `review34.json` là tài nguyên triển khai. Không ghi nội dung riêng, khóa chấm, tài khoản hoặc tệp môi trường vào kho nguồn. Dịch mốc transcript theo tệp gốc trừ 734.970 ms một lần. Kiểm bản gốc và bản 20 câu độc lập.

Dùng hai kết nối chỉ đọc `LISTENING_PRE_HOMEWORK_SUPPORT_DATABASE_URL` và `LISTENING_PRE_HOMEWORK_MAPPING_DATABASE_URL` theo quyền Reading. Giữ các quyền còn lại của Listening. Kiểm ứng dụng bằng `/api/health`, kiểm phiên bản qua mã băm tệp đang phục vụ, đọc trạng thái và kiểm thang điểm theo lượt.

Tệp `rollout` chỉ dùng cho Buổi 15. Trước khi mở lần đầu dùng `legacy`, sau khi giao diện và hai nguồn audio đã khớp dùng `on`. Khi có sự cố, thay tệp nguyên tử thành `hold` để dừng cấp lượt mới và giữ quyền phục hồi, nộp và xem lại. Không thay phiên bản đang đọc được nháp 20 câu bằng bản cũ thiếu hỗ trợ. Các lượt đã cấp luôn giữ dữ liệu riêng.

Theo dõi các sự kiện `listening_route_begin`, `listening_route_read_ahead`, `listening_read_ahead_complete`, `listening_route_study`, `listening_route_audio`, `listening_route_expired` và `listening_route_unavailable`. Dùng nhật ký sẵn có cho lưu, phục hồi, nộp và ghi Docs. Kiểm các lượt trước ngày mở khi chưa có trường `route` theo cấu hình đầy đủ ban đầu.

## Nguồn kiểm

`test/listening-routes.test.js` kiểm hai thang điểm, chấm cặp, hai vòng, lỗi nguồn, hết giờ, chuyển thiết bị và đồng hồ khi phát bị khựng. Các bài kiểm Docs dùng nút mở bài và mã ngay dưới nút theo bố cục đích. Cần đối chiếu mã nguồn triển khai với các tệp đang gắn trên máy chủ để giữ các bản sửa riêng đã có trước lần phát hành này.
