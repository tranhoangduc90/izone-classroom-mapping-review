# Progress Log · Bảo toàn quy tắc khi nhập đề và giao phiếu

## Tương thích

Câu khảo sát chọn nhiều vẫn được để tự do. Khi đề yêu cầu, số lượng tối đa và một phương án đứng riêng được lưu độc lập trong `interactionConfig`. Khảo sát không có điểm. Đáp án chấm và dấu vết cần duyệt thuộc phần riêng của giảng viên. Nếu nguồn mâu thuẫn hoặc chưa rõ, giảng viên đối chiếu rồi xác nhận trước khi duyệt, chia sẻ hoặc giao.

Đưa bộ đọc tương thích lên cả lớp mẫu và API trước. Giữ bản web cũ cho đến khi hai máy chủ khỏe và giữ đúng dữ liệu, lớp, quyền, lịch và tuyến điểm danh. Dùng bản web có thể đọc và gửi `selectionVersion` cùng mã thao tác ổn định. Nếu trình duyệt bị từ chối vì tab cũ, giữ nguyên nội dung chưa lưu, mở bản mới để đọc lại nháp rồi đối chiếu. Không gửi lại lệnh từ tab cũ. Nhóm buổi chỉ ảnh hưởng hiển thị, không thay khóa lưu và đích Portal.

## Khác biệt giữa nguồn Git và dịch vụ đã tích hợp

Bản tích hợp có nhánh nhập tài liệu riêng. Giữ nguyên phần đó trong `learning-form-drafts.js` và `learning-routes.js`. Áp dụng phần thay đổi của Git trên cơ sở đã kiểm tra bằng phép ghép ba bên. Giữ cặp trình đọc tài liệu bên dưới, áp dụng `progress-log-docs-selection.patch` từ thư mục backend và chạy `scripts/learning-docs-selection-check.mjs` trên bản có đủ hai tệp. Dừng nếu khác cơ sở, có xung đột hoặc kiểm tra đầu ra không khớp. Không đưa nội dung tài liệu thật vào bộ thử.

Lớp mẫu sở hữu bộ định tuyến khác. Dùng hai tệp hợp đồng và nghiệp vụ đã kiểm của bản mới cùng phần xử lý lỗi trong `progress-log-demo-selection.patch`. Trên bản sao, đối chiếu tệp gốc trước khi chuẩn hóa xuống dòng CRLF sang LF. Tệp sau chuẩn hóa có SHA-256 `b7b8fed7588c8af3bd11223bc5a5da8ce92549958889f6053a86a6da14f42cad`. Kiểm khả năng áp dụng rồi mới ghép bản vá. Giữ ứng dụng, cơ sở dữ liệu mẫu và quyền đọc nguồn độc lập.

| Đích và tệp | SHA-256 của bản tích hợp gốc | SHA-256 sau ghép |
|---|---|---|
| API · `learning-docs-batch.js` | `e22d69666b2b485392975f6cc7f42d6dd86423f6e010ed2bafe45b3b3efe1750` | `ba6342bf0d3aea71acd3fb8953090836e245ddd4e93e7ea9f2c00cf01b644fbb` |
| API · `learning-docs-import.js` | `b7ef2bc79fe7b10d631b209329052825520eed74a6f4501356facd206e3bc3d2` | `8a06aaf736b59d11857bc540167971be488d765a1538637a076a5f0fc4aa0bd7` |
| API · `learning-form-drafts.js` | `9ec979132f5112bcecc52aa162c2f504473a4840dd5427654fe2f74ef742550d` | `5bcc07ffac32dc7b7e09f7709d1be96bc475e870effbc5e31a20c606cde676d2` |
| API · `learning-routes.js` | `e2a491772bec37d054aaee416f72dc45f1b22cf9264eb11ffa197312067c5382` | `07adc9ebb4ec118209e2721e0cbd9a1736bc1d9a6e7a4757c8558f6e1f54ff07` |
| Lớp mẫu · `learning-routes.js` | `b5a178cd5c6daf0db0241784ed486d3f04e5981295dcd5529833b2e0e3955d08` | `2b7cf6041bbaccd5065d7340b3104ae0628609e5c0d634a741c1674fded43a6a` |

## Cách mở và dừng

Tệp do vận hành quản lý tại `LEARNING_SELECTION_POLICY_FILE`. Gắn thư mục chỉ đọc vào tiến trình, thay tệp nguyên tử ở nơi cấp tệp. Nếu đã cấu hình mà không đọc được hoặc giá trị ngoài danh sách, hệ thống giữ chế độ `hold`. Khi biến đường dẫn hoàn toàn vắng mặt, mặc định là `open`. Do đó phải cấu hình trước lúc chuyển phiên bản cần giữ giới hạn.

| Giá trị | Hành vi |
|---|---|
| `hold` | Dừng nhập AI và tạo, phát quy tắc mới. Giữ bộ đọc, bài đã giao và nộp bài. |
| `manual` | Cho soạn thủ công, tạm dừng nhập bằng AI. |
| `open` | Cho phép cả hai đường khi bản web và hai máy chủ đã tương thích. |

Hai cờ `LEARNING_AI_IMPORT_PAUSED=1` và `LEARNING_SELECTION_WRITES_DISABLED=1` có thể khóa thêm. Đối chiếu giá trị thực trong tiến trình. Nếu chỉ có vấn đề hiệu năng đọc, `LEARNING_PUBLIC_WINDOW_SNAPSHOT_DISABLED=1` khôi phục cách đọc tách. Không thay điều kiện xác nhận người học, hạn nộp hoặc phân quyền.

Trước khi mở, thử đề tổng hợp trên cả hai đường, lưu và tải lại, đối chiếu cảnh báo, sao chép và giao lớp thử. Kiểm phần nộp trống, chọn sai, nộp hợp lệ, nhận lại cùng biên nhận, đối soát nguồn và đích mô phỏng. Kiểm các sự kiện `progress_log_ai_import`, `progress_log_selection_rejected` và `progress_log_read`. Đếm theo thao tác, phân biệt xem trước, lưu và lặp. Không ghi đề, đáp án, nội dung nháp hay thông tin người học vào log.

## Phát phiên bản thay thế

`scripts/learning-selection-catalog.mjs` nhận kết nối có quyền ứng dụng, giảng viên đã xác thực, danh sách riêng đã đối chiếu và dấu kiểm toàn bộ danh sách. Thứ tự theo bảng sau.

| Chế độ | Kết quả cần thấy |
|---|---|
| `exercise` | Dựng thử từng mẫu trong giao dịch và quay lui. Kiểm lại phiên bản, câu, mã phương án, nội dung và nháp đang có. |
| `pilot`, `verify-pilot` | Phát mẫu đầu và xác nhận từ nguồn mới. Mở thử mẫu đó từ kho trên lớp mẫu trước khi tiếp tục. |
| `rest`, `verify` | Xác nhận mẫu đầu, xử lý phần còn lại từng giao dịch. Đọc lại toàn bộ. Khi mất kết quả, kiểm biên nhận theo mã cũ trước khi tiếp tục. |

Không ghi danh sách thực vào kho mã. Dừng mở rộng khi thấy sai nguồn, sai quyền, thiếu câu, mất luật, thay đổi nháp gốc hay sai đích. Khi đã có bản ghi mới, giữ bộ đọc tương thích và chuyển sang chế độ phù hợp. Không hạ API về hợp đồng cũ, khôi phục đè cơ sở dữ liệu, sửa bài đã nộp hay tự giao lại bài.
