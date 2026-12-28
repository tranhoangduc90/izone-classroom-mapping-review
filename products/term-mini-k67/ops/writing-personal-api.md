# Term 56 và 67 · Xác nhận lần đầu khi điểm đề xuất cao trên bài rất ngắn

Gói thử cách ly. Chỉ dùng cho kỳ đã được cấp theo phiên mới, sau khi cài writing-personal.sql trong kho thử. Mặc định không có đường duyệt. Không ghi đè điểm gốc hoặc giải quyết các lý do giữ khác.

## Lắp bản thử

- Tạo bản thử từ đúng app.js đã ghép phần Writing theo khóa. Chạy `python3 -B build-writing-personal.py k67 <app.js> <thư-mục-mới>` hoặc dùng k56. Dừng khi nền hoặc mô-đun thay đổi. Đặt cả năm tệp app.js, sql.js, teacher-short-review.js, writing-personal-api.mjs và writing-personal-access.mjs cạnh các mô-đun của đúng bản trong thư mục thử riêng.
- Chỉ truyền writingApprovalPool vào createApp khi đã gắn đúng một danh tính cá nhân được xác minh và có kết nối riêng cho đúng khóa. Quyền của bên duyệt giới hạn ở bốn hàm xem, xác nhận, tra biên nhận và đối chiếu bài đã công bố (writing_personal_published). Không cấp đọc bảng phiên, không cấp cho dịch vụ chấm. Không dùng tài khoản ứng dụng, chủ kho hoặc tài khoản quản trị thay người duyệt. Chỉ dùng đăng nhập Google và phiên do máy chủ xác nhận.
- Bộ kiểm độc lập dùng `node writing-personal-api.test.mjs`. Chạy Stryker trên Cloud với mục tiêu writing-personal-api.mjs. Kiểm tích hợp riêng với đúng kho và bộ đăng nhập. Bộ kiểm đơn vị dùng phương thức giả cho cơ sở dữ liệu và lớp HTTP.

## Thao tác

Các yêu cầu dùng POST trong /api/term-tests/teacher/writing/first-review/ qua phiên giáo viên hiện có và kiểm nguồn gửi của ứng dụng. Dữ liệu chỉ dùng trong phiên đang xem.

1. Gọi preview với attempt. Chỉ hiển thị dữ liệu đúng bài đang chọn. Khi đổi bài hoặc người xem, bỏ ngay kết quả cũ. Mỗi lần xem trả một mã receipt để đối chiếu, chưa phải bằng chứng đã duyệt.
2. Khi Đức xác nhận giữ nguyên đề xuất, gửi confirm đúng một lần với attempt, receipt và snapshot lấy từ lần xem. Không cho nhập điểm khác. Nếu đề xuất đã thay đổi, mở lại để rà. Không tự động xác nhận bản mới.
3. Khi mất phản hồi, giữ mã và chỉ gọi receipt với đúng attempt và receipt. Trạng thái confirmed xác nhận giao dịch nội bộ, chưa chứng minh điểm đã sang Portal. Trạng thái unverified hoặc không đọc được yêu cầu tiếp tục đối soát. Không gửi lại confirm. Không yêu cầu học viên nộp lại.
4. Khi tắt, ngừng nhận xác nhận mới, giữ quyền tra biên nhận cho các trường hợp đang đối soát qua đường được phép. Không xóa kết quả hay biên nhận. Khi đã xử lý hết, bỏ kết nối riêng và khôi phục gói ứng dụng trước nếu vẫn đọc được điểm đã chốt.

## Mở lại bài đã duyệt

Sau khi kiểm quyền lớp, máy chủ chỉ cấp personalReview cho phiên của người được gắn quyền. Giao diện đối chiếu lớp, học viên, đề, lượt, câu hỏi và bài với bản xem trước. Mã phân vùng bộ nhớ trên máy chỉ để tách biên nhận theo tài khoản. Máy chủ kiểm lại quyền từ phiên cho từng yêu cầu.

Bảng lớp đã công bố có trạng thái ready. Chi tiết bài có thể thiếu trạng thái. Chỉ hiện xác nhận khi máy chủ trả personalReceipt hợp lệ, không có trạng thái trái ngược. Tra hai lần không ghi lại. Khi máy khác đã xử lý, đối chiếu đúng biên nhận với máy chủ. Để nguyên mã khác đang chờ và giữ điểm lịch sử.
