# Đối chiếu hình thi thử Writing 56

Bản thử cách ly. Chưa bật ở kỳ hiện hành. Chưa tự nối với tiến trình thật.

Trong bản sao riêng, đặt writing-worker.mjs gốc thành original.mjs. Dùng python3 build.py original.mjs src đường-dẫn-tới-writing-figure.js với tệp chung trong products/term-mini-k67/src. Trình tạo từ chối khi nguồn khác dấu hoặc src đã tồn tại. Sao chép mock.test.mjs vào src, chạy node --test src/mock.test.mjs trong Lab. Không gửi bài học viên đi thử.

Bộ nhận giữ cách tính thi thử, nhận tối đa bốn mục. Chỉ truyền đối số thứ tư cho writingInput khi hồ sơ tạo kỳ mới có mã kỳ trùng ở đề và lượt, mốc bật, mốc tạo sau mốc bật và chính sách figure-1. Kỳ mock-test-k56 giữ nguyên. Không suy phiên từ lần bắt đầu thi. Bảng hình chỉ dùng để giải thích, không tự đổi band. Đầu ra mong đợi từ bên chấm phải có imageSha256 và imageReadable đúng với ảnh thực dùng. Trường thiếu, sai dấu hoặc bị cắt phải chuyển phần dữ kiện sang chờ xác minh. Không lấy dấu gửi đi giả làm dấu trả về.

Trước khi mở cần nguồn cấp kỳ xác thực, xác minh bên chấm, luồng hiển thị đúng phiên và kiểm phục hồi. Tắt bằng ngừng cấp chính sách cho kỳ tiếp theo, vẫn đọc các phiên cũ và các bài đang chờ. Không ghi lại kết quả cũ.
