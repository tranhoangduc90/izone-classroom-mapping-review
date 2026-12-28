# Đối chiếu biên nhận Writing cho Term 56 và 67

Bản thử độc lập cho người vận hành. Chưa nối với quy trình ghi điểm. Chỉ Đức duyệt từng trường hợp. Giữ nguyên điểm gốc nếu thiếu biên nhận, sai dữ kiện hoặc chưa xác minh người duyệt. Không lấy lời khai của ứng dụng, quyền xem lớp, số phiên hay ngày tạo làm bằng chứng.

## Trước khi dùng

- Chỉ chạy thử với PostgreSQL riêng. Tệp kiểm tạo vai giả và tự quay lui. Chạy từ thư mục này bằng psql -X -v ON_ERROR_STOP=1 -f writing-review.test.sql trên kho thử mới. Không chạy tệp kiểm trên dữ liệu thật.
- Khi chuẩn bị cài, đối soát đúng schema của khóa, chủ sở hữu, quyền mặc định và nơi tạo đối tượng. Cần có writing_class_policy và các bảng chấm đúng bản. Hủy khi có tên trùng, vai ứng dụng được quyền ghi bảng biên nhận hay người ngoài chủ sở hữu được quyền tạo đối tượng trong schema. Trong giao dịch, đặt search_path chỉ gồm assessment_k56 hoặc assessment tương ứng, pg_catalog, pg_temp theo thứ tự đó. Nạp writing-review.sql một lần. Chưa cấp quyền nào cho ứng dụng.
- Chưa có danh tính thật được xác minh cho đường này. Không tự tạo tài khoản. Chỉ sau khi kiểm soát đăng nhập riêng của Đức, đối chiếu mã nội bộ của vai đăng nhập writing_duc_approver với đúng cá nhân và ghi một dòng cấu hình writing_approval_actor. Không dùng tài khoản chung, nhóm hay ủy quyền đổi vai. Người duyệt chỉ cần quyền sử dụng schema và thực thi writing_review_approve. Tách phiên duyệt và phiên đối chiếu.

## Một trường hợp

1. Người vận hành đối chiếu lượt gốc, lớp, người, đề, hình, bài và từng nhận xét, tiêu chí, điểm gốc và điểm dự kiến. Với thi lại Nghe Đọc dùng mã lượt Writing gốc đã xác minh. Tạo bản đối chiếu bằng writing_review_snapshot với mã lượt và phiên chấm lại. NULL hoặc lỗi thì dừng. Chưa hỗ trợ thay tiếp sau lần thay đầu tiên, bài trắng, bài thiếu Task hoặc kỳ cũ.
2. Đức xem đúng hai bản và duyệt trong phiên riêng bằng writing_review_approve với mã lượt, phiên, bản đối chiếu đã xem và mã biên nhận mới. Không tự tạo lại bản đối chiếu khi người duyệt bấm xác nhận. Mất phản hồi chỉ tra mã đã cấp. Cấm gửi lại hoặc đổi mã.
3. Người vận hành tra writing_review_verified đúng ba khóa trong phiên riêng. So lại mã biên nhận, người, đề, lớp, phiên, các mã Task và điểm. NULL, lỗi, khác phiên hoặc thiếu bằng chứng thì giữ điểm gốc. Nếu có hai phương án cạnh tranh, dừng để Đức xử lý. Không hiển thị dữ liệu cá nhân trong log.

## Giới hạn và phục hồi

Ba hàm chỉ lập bản đối chiếu, lưu quyết định và xác minh. Không cập nhật điểm cuối, không phát sự kiện Portal, không gửi AI. Chưa đủ điều kiện công bố thay điểm. Cần khóa giao dịch, kiểm lại biên nhận ngay lúc chọn, đọc nhất quán toàn bộ chi tiết từ phiên được chọn, đối chiếu quyền và trạng thái đích trước khi chuyển điểm, kiểm trả muộn và đường khôi phục. Không dùng bản đối chiếu đơn lẻ để cập nhật bảng cuối.

Muốn dừng, ngừng cấp quyền thực thi hàm duyệt, giữ kho biên nhận và bộ đọc. Không xóa dấu vết hoặc chạy lại lệnh ghi không rõ kết quả. Chưa ghép vào bộ cài mặc định.
