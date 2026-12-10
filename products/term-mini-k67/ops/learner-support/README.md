# Đối soát nhãn hỗ trợ khóa 67

Chạy mỗi hai giờ chẵn theo giờ Việt Nam. Đối chiếu Term Test 2, Term Test 1 và Mini Test Buổi 5 theo thứ tự đó. Term Test 2 có Listening, Reading và một band Writing tổng hợp Task 1 và Task 2. Term Test 1 dùng Listening, Reading và Writing Task 2. Mini dùng Listening và Reading. Dùng tổng band để so trung bình chưa làm tròn với ngưỡng 6,0.

## Đường đọc và ghi

1. Nguồn Portal trả lớp đang học, đăng ký và band đã lưu. Trước khi đọc sổ điểm, đối chiếu đủ cột khóa 67 để tránh tự sinh cột. Ghim khóa lớp và học viên ERP.
2. Nguồn thi gốc xác minh biên nhận nộp, Writing đã chấm, lượt thu hồi và band ở cùng phiên bản đề. Xét bản ghi thi lại đã được sổ điểm chọn theo đúng kỹ năng. Xung đột chưa rõ khiến bài đó chờ đối soát.
3. Cron ghi vào bảng `assessment_support.k67_classification` theo phiên bản, lớp và học viên. Lượt lặp chỉ ghi hàng có thay đổi. Nguồn lớp nào lỗi thì giữ nhãn đã đọc ở lớp đó. Khóa giao dịch ngăn hai lượt tính cùng lúc.
4. Homeworks dùng vai đọc giới hạn vào các trường nhãn từ dữ liệu đã xác thực. Màn giới thiệu Materials và quy tắc đọc bảng mới có các công tắc riêng.

## Kiểm khi triển khai

- Áp dụng ba tệp SQL theo thứ tự sau khi tạo tài khoản chạy. Ghim hash gói và xác nhận vai chỉ đọc của Homework trước khi mở cờ nhãn.
- Tạo mã nguồn đọc Portal riêng bằng `node ops/learner-support/build-portal-reader.mjs`. Đặt mã này cạnh phiên Portal đã cấp quyền và gọi qua lệnh SSH giới hạn đúng tác vụ. Cấu hình host key từ phiên đáng tin, khóa riêng theo tác vụ và cách ly đầu ra chứa band/biên nhận khỏi log vận hành.
- Ghim runtime bằng `k67-learner-support.service` và `k67-learner-support.timer`. Chạy đối chiếu với cờ nhãn Homework ở trạng thái Mini. Đọc sự kiện `k67_support_run` để kiểm phạm vi, số thay đổi, thiếu biên nhận, Writing đang chấm, nguồn còn chưa đối soát và lần kích hoạt theo lịch.
- Để quay lại Mini, tắt cờ `latestCompletePolicy` trong Homework. Tắt riêng `entryIntro` để quay lại màn mở trước đó. Có thể dừng timer độc lập khi có lỗi nguồn hoặc tải. Giữ bảng và lịch sử để đối chiếu.
