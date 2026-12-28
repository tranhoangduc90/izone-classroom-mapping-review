# Term 56 và 67 · Đối chiếu và chọn bản chấm lại

Chỉ Đức duyệt từng trường hợp. Kỳ cũ, bài chưa rõ nguồn hoặc chưa có biên nhận hợp lệ giữ nguyên. Không dùng quyền xem lớp, điểm cao hơn, thời gian chấm hay số phiên làm bằng chứng duyệt. Dùng lượt Writing gốc đã xác minh khi học viên chỉ thi lại Nghe và Đọc.

**Chỉ thử trong kho cách ly.** Không cài tự động. Không có tài khoản thật đã được gắn ở bước này. Thay bản cuối có thể tạo sự kiện chuyển điểm Portal trên hệ thống thật. Chưa được dùng cơ chế này làm công cụ cập nhật điểm thật.

## Thử nghiệm

Trên PostgreSQL thử mới, không nối ứng dụng thật, chạy từ thư mục này bằng `psql -X -v ON_ERROR_STOP=1 -f writing-review.test.sql`. Tệp kiểm tạo vai và dữ liệu giả trong giao dịch, tự quay lui. Kiểm ba dấu PASS_HOLD, PASS_APPLICATION và PASS_RECEIPT cùng mã thoát thành công. Đối chiếu tiếp với bộ nhận thật trong Lab và các vai đọc. Kiểm cả gói cũ chưa cài hai tệp SQL.

## Thứ tự chuẩn bị

- Đối soát danh tính, schema, chủ sở hữu, quyền mặc định, các trigger cùng dùng và mọi đường chuyển điểm. Không dùng tài khoản chung hoặc từ xa chưa xác minh. Chỉ chủ sở hữu tin cậy được tạo đối tượng trong schema. Dừng nếu ứng dụng có quyền ghi hoặc đặt lại bảng biên nhận, bảng chọn bản chấm, hoặc tên đối tượng đã có. Cần có writing_class_policy đúng bản và các bảng Term thực.
- Đưa bộ đọc tương thích vào Lab trước. Trong giao dịch của chủ sở hữu, đặt search_path chỉ gồm assessment_k56 hoặc assessment tương ứng, pg_catalog, pg_temp theo đúng thứ tự đó. Nạp writing-review.sql rồi writing-review-apply.sql một lần. Không đưa các tệp này vào bộ cài thường. Không cấp quyền cho người xem lớp, trình nhận điểm và tác vụ chuyển điểm.
- Chỉ sau khi có xác minh danh tính độc lập, dùng duy nhất phiên đăng nhập cá nhân writing_duc_approver của Đức và ghim mã vai nội bộ vào writing_approval_actor. Người duyệt chỉ cần quyền sử dụng schema và thực thi writing_review_approve. Tách phiên duyệt và phiên vận hành. Dùng đăng nhập riêng, đổi vai trong phiên khác không đủ.

## Một bài

1. Đối chiếu người, lớp, đề, hình, bài, từng Task và nhận xét của cả hai bản. Lập writing_review_snapshot với mã lượt và phiên dự kiến. NULL hoặc lỗi thì dừng. Chỉ hỗ trợ lần thay đầu trên kỳ mới, đủ Task có bài và dữ kiện hợp lệ. Không dùng cho Mini, thi thử hoặc bài trắng.
2. Đức kiểm hai bản và xác nhận bằng writing_review_approve với mã lượt gốc, số phiên mới, chính bản đối chiếu đã xem và mã biên nhận duy nhất. Không tạo lại bản đối chiếu trong lúc xác nhận. Quyết định này không tự đổi điểm.
3. Kiểm writing_review_verified theo đúng mã lượt, phiên và biên nhận. Nếu khác bản đã xem, có nhiều quyết định, nguồn hoặc đích chưa xác minh thì giữ nguyên. Không tự chọn bản thay. Không ghi nội dung bài vào nhật ký.
4. Trong Lab biệt lập, người vận hành dùng writing_review_apply với ba khóa trên trong giao dịch. Kiểm đối chiếu lại dưới khóa, lưu hai trạng thái trước và sau, giữ giờ công bố, cập nhật điểm cùng mã Task. Đọc lại điểm, nhận xét và sự kiện thử trước khi xác nhận giao dịch. Có lệch thì ROLLBACK.
5. Sau khi chọn, dùng writing_review_application đối chiếu theo mã lượt và mã biên nhận, so replacement với dòng điểm cuối. writing_review_verified chỉ kiểm bản chờ trước khi áp dụng. Nếu mất phản hồi, chỉ đọc đối soát, không gửi lại và không tạo mã mới. Không hiển thị mã biên nhận cho học viên.

## Bảo toàn lệnh chuyển điểm

- Khi chỉ thay nhận xét, không đổi band, giữ mốc cập nhật điểm. Không tác động lệnh đang chờ hoặc tạo yêu cầu chuyển điểm mới.
- Khi đổi band, cần kiểm trước cả lần chuyển trước đây, đúng người, đúng lớp, đúng cột và điểm đang có tại đích. Tệp SQL chỉ kiểm được bằng chứng tại nguồn. Chỉ thử trên kho tách biệt với đường truyền ra ngoài bị ngắt. Có biên nhận chấm lại chưa đủ căn cứ ghi đè điểm đã có trên Portal.
- WRITING_PORTAL_NOT_READY báo tuyến đang tắt, chưa xác định mốc hoặc điểm có trước mốc đồng bộ. WRITING_PORTAL_RECONCILE báo có yêu cầu đã lập, lệnh cũ, việc chưa rõ hoặc hàng đợi đang bị giữ. Giữ điểm cũ và đối chiếu biên nhận theo đúng mã. Trường hợp nhận hai bản khác nhau cho cùng đích cũng phải dừng. Không xóa lệnh, sửa trạng thái hoặc đổi mã để chạy lại.
- Tác vụ kiểm các bảng hàng đợi bằng khóa SHARE NOWAIT trong giao dịch ngắn. Có người đang ghi thì để giao dịch thất bại và quay lui. Không giữ giao dịch khi xem báo cáo hoặc chờ người duyệt. Chưa chứng minh tác động lên tải thật. WRITING_PORTAL_CAPTURE_MISSING báo không tìm thấy sự kiện cần thiết sau thay điểm, phải quay lui.
- Một lượt thật thường đã tạo sự kiện ngay lúc có điểm gốc. Trường hợp này chưa có đường tự thay điểm đã chuyển. Cần đối soát với nơi nhận và có cách sửa đúng bản ghi hiện hữu được hệ thống đích hỗ trợ trước khi mở. Không suy ra có quyền ghi từ kết quả thử với hàng đợi trống.

## Dừng và khôi phục

Ngừng cấp mới, dừng quyền thực thi duyệt và chọn. Giữ bộ đọc tương thích, lịch sử chấm, bản gốc và bảng đối chiếu. Không dùng bản cũ chỉ đọc phiên 1 để hiển thị điểm của phiên mới. Sau commit, nếu có sai khác, giữ nguyên bằng chứng và xử lý riêng từng bài theo quyết định của Đức, không chạy lệnh đảo điểm hàng loạt. Chưa có cơ chế tự sửa cột đã có điểm trên Portal. Khi nguồn đích chưa xác nhận, dừng tại Lab.
