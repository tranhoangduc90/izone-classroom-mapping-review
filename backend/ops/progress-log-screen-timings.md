# Kiểm màn chậm trong Progress Log

Dùng cho lớp khóa 56 và 67, cả khi còn tab của bản trước. Giữ cách chọn lớp, quyền đăng nhập, buổi học và việc xác nhận qua Portal. Không yêu cầu học viên tải lại khi còn nháp.

## Đọc một khoảng có giờ bắt đầu và kết thúc

Chạy `python3 -B backend/scripts/progress-log-window.py` trong môi trường đọc log. Truyền `--since` và `--until` theo ISO 8601, có múi giờ. Mốc cuối nằm ngoài khoảng. Đưa vào đầu vào chuẩn từng dòng JSON từ dịch vụ và từ nhật ký Nginx bổ sung [cấu hình riêng](../../docs/deploy/nginx-progress-log-timing.conf). Có thể đọc cả dòng Docker có tiền tố thời gian. Kiểm giờ quay vòng và cả tệp trước nếu cửa đọc đi qua hai tệp. Chỉ lưu thống kê tổng hợp vào hồ sơ. Không chép log truy cập chung, thông tin đăng nhập, URL mở lớp hay nội dung bài vào báo cáo.

1. Xem số ca thành công, hủy, lỗi và quá hạn trước thời gian của nhóm thành công. Nhóm theo vai, màn, nguồn, bản, thiết bị và đường vào. Trong `transport`, `outcomes` tách kết quả và `callsByClass` đếm lượt gọi ghép được với lớp, một màn có thể gọi nhiều lần. Giữ nhóm chưa rõ lớp. `legacyScreens` đếm màn cũ. Màn cũ có thể nối bằng mã của phản hồi, không có đủ mốc để suy ra thời gian từng chặng.
2. So `browserCalls`, `proxyCalls` và `apiCalls` trong `coverage` riêng biệt. Mỗi yêu cầu mới có mã thao tác ngẫu nhiên, số thứ tự và mã yêu cầu. Chỉ ghép đủ ba trường hợp lệ, tách trùng hoặc không rõ. `allThree` có đủ ba nguồn. `browserProxy` cho biết yêu cầu đã đến Nginx. `browserApi` có thể do thiếu tệp Nginx. `browserOnly` có thể do mất kết nối, hủy sớm, lệch cửa đọc hoặc mất log. Chỉ kết luận chưa đến API khi có đối chứng. Bản ghi thiếu không chứng minh cache trúng hoặc hệ thống không có lỗi.
3. Đọc `times` theo thứ tự. `controllerMs` gồm tải trang và khởi động đến khi mã màn chạy. `waitMs` tính từ đầu thao tác tới lần gửi. `headerMs` từ gửi tới phản hồi đầu, `bodyMs` và `parseMs` là đọc và giải mã. `interactiveMs` là lúc sẵn sàng. `frameMs` đo tới cơ hội vẽ tiếp theo nếu tab hiển thị. `batchWaitMs` là phần chờ gửi lô. Các khoảng có thể lồng nhau. Không cộng cơ học và không trừ giờ điện thoại cho giờ máy chủ. Cache trình duyệt không cùng nghĩa với cache siêu dữ liệu lớp và cache lịch của API.
4. Nếu chờ lâu trước khi có phản hồi mà API nhanh, kiểm mạng, kết nối, hàng đợi, khởi động và tác vụ giao diện. Đối chiếu thời gian Nginx với chặng xử lý ở API. Nếu API chậm, xem xác thực, truy vấn, cache lớp và cache lịch riêng. Nhánh `pinned_class` dùng cấu hình ghim, có thể không tra danh mục lớp. `metadataRoutes` giữ nguyên dấu thiếu. Chỉ tính mục tiêu 50 ms cho lượt thường có cả hai dấu trúng.
5. Bảng giảng viên cần mã bảng và phiên bản đúng bài. `ackToBoardApiMs` đo tới lúc máy chủ đáp ứng lần đọc có phiên bản đủ mới và có chứng cứ giao diện. `ackToFrameEstimateMs` chỉ ước lượng bằng giờ nhận lô trừ khoảng đợi gửi. Thiếu bảng mở, thiếu lần vẽ hoặc chưa đủ cửa đều ghi riêng. Không gọi đây là thời điểm Portal đã ghi xong. Nghiệm thu bằng hai phiên trình duyệt theo cùng một đồng hồ, xác nhận đúng dòng học viên đã đổi. Tách cập nhật trực tiếp và đọc định kỳ.

## Quyết định trong giờ học

- Kiểm ngay, sau 15 phút, đầu và giữa buổi, chốt lúc 21 giờ 35 trên cửa từ 18 giờ 20 tới trước 21 giờ 30 giờ Việt Nam. Báo lỗi lưu nháp 500, nhận xét chưa rõ kết quả, ít nhất hai lỗi 503 cùng phụ thuộc trong 60 giây, sai ô, ghi trùng hoặc nộp đủ thiếu biên nhận. Với ba cửa 5 phút có p95 tăng liên tiếp và mỗi cửa có ít nhất 20 mẫu cùng nhóm, kiểm lại theo chặng. Không suy từ ít mẫu.
- Nếu mất mạng, giữ hạn đã xác minh. Hết 7 giây ở trạng thái nền và 15 giây ở Hành trình thì quá hạn. Tín hiệu có mạng hoặc hiện lại tab được ưu tiên. Thử lại có điều tiết và không chồng lên lần đọc trước. Kiểm nội dung, vị trí nhập, vùng chọn, lớp và buổi sau phục hồi.
- Đọc ngay kết quả lần nộp đầu, sự kiện, biên nhận, tác vụ, xác nhận Hub và kết quả GET đúng ô. Tách số đã đối soát trực tiếp trên tổng. Nếu đã cấp quyền ghi mà phản hồi chưa rõ, giữ nguyên yêu cầu và đích, chỉ đọc. Không gửi lại lệnh hay nộp thay học viên.

## Mở và quay lui

Xác nhận bản lưu của API, cấu hình, gói web liền trước, phạm vi lớp, lớp mẫu và trạng thái ghi. Kiểm lớp mẫu trước, cập nhật API tương thích trước khi chuyển web. Đọc trước điểm kiểm phiên bản và kiểm lại bản đã xác minh. Không đổi mặt nạ tính năng để mở rộng thí điểm.

Nginx dùng thêm một log có điều kiện. Giữ nguyên log đang có và kiểm phạm vi kế thừa, chủ sở hữu, quyền đọc và quay vòng trên đúng máy. Chỉ nhận yêu cầu hợp lệ của giao diện công khai. Khi đưa vào hoặc gỡ ra phải kiểm cấu hình, nạp lại nhẹ và đọc hai nguồn. Không đưa URL, địa chỉ, cookie, yêu cầu nguyên văn hoặc nội dung trả lời vào log bổ sung. Thử một truy vấn có mã, một truy vấn thường và đảm bảo chỉ truy vấn có mã phát sinh bản ghi bổ sung.

Nếu có trục trặc, gỡ riêng cấu hình bổ sung theo đúng băm khi lỗi nằm ở ghi log. Nếu lỗi ở giao diện, dùng gói tương thích ngay trước đó, giữ tệp có phiên bản của các tab cũ. Nếu phải lùi API, chỉ dùng bản còn đọc được dữ liệu sau sửa nháp và phục hồi nguồn. Trang mới tự gửi mẫu gọn khi nhận phản hồi của API cũ. Không khôi phục đè cơ sở dữ liệu. Kiểm lại người học, lớp, nháp, bản giao, biên nhận và hàng đợi sau chuyển.
