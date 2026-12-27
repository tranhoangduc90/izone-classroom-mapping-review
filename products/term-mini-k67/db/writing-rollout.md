# Chuyển phiên chấm Writing theo lớp

Phạm vi gồm Term 1 và 2 khóa 67, Term 1 và 2 và Mini khóa 56. Không dùng cho thi thử. Tệp thao tác chỉ định nghĩa hàm tạm trong phiên của người vận hành. Nạp tệp không bật chấm mới.

## Trước khi bật

1. Kiểm tra kho, bản đang chạy và đúng cơ sở dữ liệu. Đối chiếu lịch thay đổi bảng lớp, bộ nhận điểm, tiến trình xuất điểm và trang đọc. Nếu thiếu lịch sử cấp lớp, giữ nguyên đường đang phục vụ, đối soát tại nguồn trước khi nạp. Không suy từ ngày nộp bài.
2. Trong giao dịch có thời hạn chờ khóa ngắn, chủ lược đồ cài writing-class-policy.sql cho khóa 67. Với khóa 56 dùng class-policy.sql ở backend/ops/releases/2026-12-27--writing--cham-term-56--build. Kiểm tra từng lớp đã cấp, các lớp không còn trong danh sách và các kỳ đóng. Mốc kích hoạt ban đầu của từng tuyến phải trống. Gặp sai khác thì hủy giao dịch.
3. Triển khai bộ đọc tương thích cho tất cả bản dịch vụ trước. Khóa 67 dùng TERM_WRITING_CLASS_READER=1, Term 56 dùng K56_WRITING_CLASS_READER=1, Mini dùng K56_MINI_GUIDANCE_READER=1. Kiểm tra kết quả cũ ở cả hai vai và khả năng nhận kết quả đến muộn. Cờ đọc không thay mốc bật. Chỉ chuyển tuyến đã nghiệm thu đủ đầu gửi, nhận và đọc lại.
4. Dùng phiên riêng đúng quyền, nạp writing-switch.sql cùng thư mục với tệp cài của từng khóa. Hàm khóa 67 là pg_temp.switch_writing67, khóa 56 là pg_temp.switch_writing56. Dùng tên kỳ trong bảng writing_activation tương ứng ở assessment hoặc assessment_k56. Kiểm tra chỉ một hàng và lưu giá trị activated_at nguyên độ chính xác kèm múi giờ.

## Mở và dừng

Trong một giao dịch READ COMMITTED cho một kỳ, đặt SET LOCAL lock_timeout = '2s'. Gọi hàm đúng khóa với ba tham số theo thứ tự tên kỳ, mốc đã đọc và trạng thái yêu cầu. Bật dùng NULL và true. Dừng dùng đúng mốc đang bật và false. Đối chiếu giá trị trả về với hàng vừa đọc lại trước khi COMMIT. Nếu không đúng, ROLLBACK. Sau COMMIT đọc lại bằng phiên khác. Mất phản hồi thì chỉ đọc đối soát. Không thử gửi lại khi chưa rõ trạng thái.

- Bật chỉ áp dụng cho lớp được cấp lần đầu sau mốc. Lớp cấp đúng mốc, lớp cũ, học viên thêm muộn, thi lại và chấm muộn giữ chính sách đã gắn. Đọc lại assigned_at và activation_snapshot trên writing_class_policy. Chỉ khi assigned_at lớn hơn activation_snapshot mới dùng chính sách mới.
- Dừng khi sai điểm, sai đích, sai bài hoặc sai phiên. Dừng chỉ ảnh hưởng lần cấp mới. Giữ bộ đọc, hàng đợi và dữ liệu đã lưu. Không tắt cờ đọc khi đã có lớp dùng phiên mới. Đối soát các lần cấp từ mốc bật và biên nhận theo đúng nguồn. Không gửi thử điểm hoặc chấm lại học viên.
- WRITING_SWITCH_CONFLICT yêu cầu đọc lại mốc và kiểm tra người đang vận hành. WRITING_GRANT_TRIGGER_MISSING yêu cầu kiểm tra cơ chế ghi lần cấp đầu. WRITING_INVALID_SWITCH yêu cầu kiểm tra giao dịch và tham số. Nếu quá hạn khóa, hủy giao dịch và phối hợp lại thời điểm. Không sửa trực tiếp bản ghi đã gắn với lớp.
