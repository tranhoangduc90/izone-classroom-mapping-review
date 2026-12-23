# Reading và Listening Practice · Điều phối và theo dõi

Phạm vi là năm mô-đun đang dùng trong mỗi ảnh độc lập. Khôi phục nguồn từ 1d0c7c7f77921c14bc496df5ac60630cea21096b, giữ đường dẫn backend/src và công cụ products/test-support/work-runtime-sync.mjs. Tệp bắt đầu bằng test- ở src là mã chạy. Các kiểm thử nằm trong backend/test và products/test-support.

## Giữ nguyên và kiểm

Giữ lịch quét bù, giới hạn đồng thời, quyền và phiên khi nhận phản hồi muộn. Khi trạng thái không đổi, học viên giữ vùng đọc. Khi hết quyền, kiểm không còn nhận dữ liệu cũ. Không ép mở lại bài hoặc nhận việc đã xong. Đối chiếu riêng học viên, giảng viên và hai ảnh dịch vụ. Lịch sử Listening giữ route của từng lượt, kể cả bài 15 có phần 3–4. Reading không thêm trường này ở hàng rút gọn. Không sửa điểm, nháp, lượt đầu, 120 giây rà, điều kiện chuẩn bị và Materials.

## Dùng lại

Chỉ sửa năm nguồn tại backend/src và phần chọn trường lịch sử trong bộ sinh. Bốn tệp giống hệt giữa hai sản phẩm. Tệp lịch sử Listening có thêm route trong danh sách, giữ toàn bộ chi tiết của lượt chọn và lượt cuối. Không đặt bản sinh vào Git. Không chép server.js hay đổi cấu hình lớp. Lịch sử Reading vẫn dùng bản gốc.

## Kiểm từ gốc kho

- Sau khi cài phụ thuộc theo tệp khóa trong cả hai sản phẩm, chạy `node --test products/test-support/practice-operation-contract.test.mjs`. Kiểm hai lượt đọc trạng thái, sai quyền, biên nhận cũ, hạn phiên và thao tác trùng trên dịch vụ thật với kho dữ liệu giả. Lệnh đọc trạng thái không xác nhận riêng mã thao tác. Không gọi lại lệnh ghi để tìm biên nhận trên máy thật. Khi thiếu đồng thời bằng chứng phiên và lượt hiện tại, giữ kết quả chưa rõ và đối soát ở dịch vụ chủ.

- Chạy node --test backend/test/test-{work-runtime,work-signals,state-runtime,practice-history,practice-student}.test.js products/test-support/practice-runtime.test.mjs trong Bash. Đối chiếu mã băm trong ca kiểm với bản tin cậy của từng dịch vụ. Không thay mốc để làm xanh ca lỗi.
- Chạy node products/test-support/work-runtime-sync.mjs --export THU_MUC_MOI để tạo gói đối chiếu gồm reading-practice/src và listening-practice/src. Thư mục đích chưa tồn tại. Nếu lỗi giữa chừng bỏ toàn bộ kết quả dở. Chạy với --check THU_MUC_DA_TRICH để so từng byte với hai thư mục nguồn trích riêng từ ảnh đích. Không chạy trên máy đang phục vụ.
- Khi đổi nguồn phải so từng khác biệt với bản đang dùng, chạy lại cả hai phía, kiểm quyền khi hủy luồng, ghi Docs giả và luồng chuẩn bị từng bài. Chỉ cập nhật mã băm sau khi đối chiếu bản dự kiến phát. Đóng gói từng dịch vụ từ bản đã đối chiếu đầy đủ. Đây không phải bộ dựng dịch vụ. main còn khác server.js, một số tệp gắn ngoài và danh mục bài. Không dựng lại toàn bộ từ main.
- Quay lui từng dịch vụ bằng ảnh cùng các tệp gắn đã biết tốt, giữ cờ, phiên và hàng đợi. Chỉ đọc biên nhận khi mất phản hồi. Thay đổi bộ sinh không tự cập nhật container hoặc các đường thi.
