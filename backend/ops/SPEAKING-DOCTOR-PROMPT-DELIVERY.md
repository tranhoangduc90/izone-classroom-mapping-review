# Phiên bản lời hướng dẫn luyện Speaking theo lần giao bài

Danh mục đề xuất giữ ID bài luyện và các đường dẫn mặc định. Khi danh mục học viên mở qua một lần giao mới đã được xác minh, backend có thể hiển thị đường dẫn lời hướng dẫn dành cho lần giao đó. Biên nhận, hội thoại học viên và bộ kiểm dẫn chứng tiếp tục dùng dữ liệu của lượt đang xử lý.

## Chuẩn bị lần phát

1. Đọc trực tiếp Coursework bằng tài khoản Classroom quản lý lớp. Giữ khóa course, coursework, lớp ERP, mã bài và bằng chứng đã xuất bản. Với lịch giao sau, lấy mốc bài thật sự được công bố. Thời điểm bộ quét quan sát, tạo nháp, tạo hồ sơ, hoặc gắn CTA không chứng minh thời điểm giao. Khi thiếu bằng chứng bài được giao sau mốc bắt đầu áp dụng, giữ đường dẫn mặc định.
2. Kiểm phiên bản bài đã giao. Với tuyến độc lập, dùng digest của mẫu đã khóa cho lần giao, đối chiếu nguồn đã xuất bản và tệp tương ứng. Với tuyến cũ, đọc digest từ `speaking_homework.doctor_legacy_assignment_version` theo ID assignment thật. Một lần giao trực tiếp vẫn phải có định danh lần giao xác định. Tuyến mở web chưa ghép Coursework dùng danh mục gốc.
3. Lấy ID bài luyện đang hoạt động từ danh mục đúng khóa. Đọc đúng Share của bản lời hướng dẫn mới, giữ nguồn gốc và SHA nội dung trong biên nhận phát. Chỉ cung cấp URL ChatGPT Share của những bài đã đổi trong `urls`, đặt khóa theo ID bài luyện hiện có. Giữ phiên bản và URL của Homework đã giao trước đó.

## Gắn và kiểm

- Áp dụng migration tạo bảng và `202611301420_speaking_independent_doctor_prompt_delivery_read.sql` trước khi bật tính năng. Bảng `speaking_homework.doctor_prompt_delivery` trống giữ nguyên danh mục học viên. Kiểm truy vấn qua phiên Docs đã liên kết dưới vai trò thực tế của từng dịch vụ. Tuyến độc lập kế thừa `USAGE` trên schema `speaking_homework` và `SELECT` trên đúng bảng qua `speaking_independent_api`.
- Ghi một hàng theo khóa định danh của lần giao đã xác minh. Ghi `published_at` theo bằng chứng Classroom, `eligible_from` theo mốc bắt đầu đợt phát, và SHA của biên nhận kiểm nguồn vào `publication_proof_sha256`. Dùng INSERT với khóa đầy đủ rồi đọc lại. Khi hàng đã có, so lại toàn bộ danh tính, mốc, phiên bản, SHA và URL. Một lần chạy lại giống hệt không đổi dữ liệu. Gặp khác biệt thì dừng ở lần giao đó và đối chiếu nguồn.
- Với tuyến độc lập, áp dụng `202612070002_speaking_doctor_prompt_activation.sql` trước khi phát mã mới. Bản đăng ký mới dùng mặc định `activated_at` của PostgreSQL. Truy vấn yêu cầu hồ sơ tạo sau cả mốc công bố lẫn mốc kích hoạt. Bản đăng ký đã hoạt động trước migration giữ hành vi cũ. Không đặt lùi `activated_at` cho lần giao đã có người mở bài.
- Sau khi kiểm trên dữ liệu giả, đọc qua đường danh mục học viên của cả Homework đã giao trước và Homework mới đủ điều kiện. Kiểm cả đề xuất cá nhân và danh mục chung khi bài cho phép. Xác nhận đúng link gốc và mới, cùng ID bài luyện, cùng lịch sử, và số bản ghi không tăng khi đọc lại. Với tuyến Docs, kiểm cả đúng tài liệu và liên kết với nguồn Classroom.
- Nếu xảy ra sai đích hoặc hồi quy, khôi phục hai phiên bản dịch vụ đã sao lưu. Các bảng phiên bản vẫn giữ bằng chứng để đối soát. Đọc lại link cũ và kiểm tuyến trước khi phát lại.

Đặc tả bài luyện to-V của đợt đầu chốt hoàn thành bài chính sau Part 1. Part 3 là luyện thêm. Nội dung giảng dạy được kiểm ở từng bản Share riêng.
