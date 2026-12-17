# Xác minh dẫn chứng Speaking Homework 67

## Bản đồ xử lý

- Hai dịch vụ dùng speaking-ai-verification.js, speaking-check-worker.js, speaking-practice-worker.js và speaking-how-to-checker.js. Tuyến độc lập còn có speaking-story-checker.js, speaking-story-detail-checker.js, speaking-story-outcome-checker.js và speaking-object-checker.js. Tuyến cũ không cài thêm họ bài chưa phục vụ.
- Máy chủ dựng danh mục từ bản chụp trong từng yêu cầu. Số chỉ có nghĩa trong danh mục hiện tại. Hai danh mục có thể trùng số, không dùng số để định danh hội thoại hoặc làm khóa cache. Máy chủ giữ mã đầy đủ, vai và vị trí. Các trường vị trí cũ nếu có phải khớp. Dẫn chứng ngoài danh mục hoặc sai vai không được công nhận.
- Các bài dùng số tin trực tiếp, bộ kiểm xác nhận hoàn thành, quy tắc đếm và chống trùng giữ nguyên. Khi xác minh Kết cục và ý nghĩa vẫn trùng dẫn chứng sau sửa, chuyển sang CHECK_REVIEW_REQUIRED nếu không có chứng cứ hoàn thành hợp lệ. Không cộng lượt hoặc tự nộp.
- Đầu ra đi qua worker và dịch vụ ghi kết quả hiện có. Đọc trạng thái giáo viên, tiến độ Docs, bản chụp và biên nhận theo đúng phiên. Bài đặc cách, đã đạt hoặc đã nộp không thuộc diện chạy lại.

## Đối soát

Gom speaking_check_decision theo jobId, part, status và basis. Tách accepted theo standard và chatbot_completion. Đối chiếu speaking_evidence_validation_failed theo jobId, jobAttempt và responseAttempt rồi so với speaking_ai_worker_metrics cho thời gian và số cuộc gọi. Giữ sự kiện cũ kể cả khi chưa có referenceMode. Với dữ liệu cũ dùng trạng thái link mới nhất và acceptanceBasis, không suy kết quả cuối từ last_error. Nếu không có sự kiện kết thúc thì kiểm trạng thái job thay vì coi là đạt. Không ghi nội dung hội thoại vào log.

Kiểm hồi quy trong test/speaking-ai-verification, story-outcome, story-checker, story-detail, how-to, object, object-lesson14, practice-choices, check-worker, teacher-progress và progress-docs. Khi quay lui, khôi phục đúng container và cấu hình trước phát của từng dịch vụ, đối chiếu health và mã nguồn. Giữ nguyên dữ liệu học viên.

## Máy chủ xác định thứ tự luyện tập

- Cả hai dịch vụ dùng practiceTurns trong speaking-practice-worker.js cho Bước 3 có cấu trúc. Máy chủ xác định câu hỏi, lượt trả lời, góp ý và lượt nói lại. Phản hồi có thể giao ngay câu kế tiếp. Quay lại câu trước cần bằng chứng riêng. AI chỉ xét nội dung từng bộ đã ghép. Bài rút gọn câu còn ở Bước 2 có dấu hiệu rõ thì báo thiếu bước áp dụng.
- Speaking độc lập dùng orderedOutcome trong speaking-story-outcome-checker.js cho tám bước Kết cục và ý nghĩa. Kiểm vai, thứ tự và trùng lặp trước khi xét nội dung. Bài Kết cục và bài Chi tiết có lịch sử gộp trong một tin theo copiedStoryContext sẽ yêu cầu hội thoại gốc nếu không có xác nhận hoàn thành hợp lệ.
- Nếu cấu trúc không rõ, giữ bộ kiểm dẫn chứng hiện có. Không suy đủ bài từ số lượt. Tra orderSource trong speaking_check_decision và evidence để tách luồng server khỏi luồng cũ. Tách riêng acceptanceBasis để biết có dùng xác nhận cuối của chatbot hay không. Sự kiện cũ có thể thiếu orderSource. Kiểm bằng test/speaking-turn-order.test.js.

## Nói lại bản đã sửa trong bài bổ trợ

Khi học viên tự trả lời, sau đó gửi lại nguyên văn bản chatbot sửa cho câu đó, chỉ tính lượt nói lại nếu chatbot xác nhận đó là bản sửa của câu gốc. Máy chủ dùng confirmedRevisions để ghép năm tin theo vai, đối chiếu nguyên văn trước câu hỏi tiếp theo và giữ vị trí xác nhận. AI kiểm nội dung trên bộ đã ghép. Việc chatbot nói chưa tính cho câu 2 vẫn có thể xác nhận bản sửa câu 1. Không cộng thêm cho câu 2. Từ chối ghép qua lời khen chung, câu mẫu trước lượt tự làm hoặc thiếu xác nhận. Kiểm chung cả hai dịch vụ qua speaking-turn-order.test.js.
