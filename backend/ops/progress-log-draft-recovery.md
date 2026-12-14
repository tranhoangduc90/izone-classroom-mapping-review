# Progress Log · Giữ nháp và nhận xét khi nguồn gián đoạn

## Phạm vi

Giữ quyền lớp, cửa nhận bài, thời điểm ghi nhận phần đầu và quyền ghi của Portal Hub. Không có thay đổi lược đồ. Không nới thời gian dùng dữ liệu lớp. Giữ chính sách lựa chọn hiện hành và tuyến đọc tài liệu đang chạy.

- Lỗi câu trả lời thuộc danh sách đã kiểm trả về lỗi đầu vào. Phiên bản không khớp vẫn yêu cầu đối chiếu. Với lỗi nội bộ, giữ mã tra cứu và trạng thái máy chủ.
- Dùng mảng tối đa 40 mục trong hợp đồng trả lời. Luôn kiểm lại số mục theo từng câu, loại trừ, câu phụ, số ô và trần điểm của đúng phiên bản. Không cắt mảng hay tự sửa điểm.
- Web giữ ô sai tại chỗ và giữ giá trị gần nhất máy chủ đã xác nhận cho ô ấy khi lưu những câu còn lại. Chỉ dùng bản nền cùng học viên, phiếu và phiên bản. Đọc lại sau khi sửa hoặc mất phản hồi. Khi hai nơi cùng sửa, để người làm bài so sánh hai bản.
- Khi gặp gián đoạn, những màn đã mở có thể giữ nội dung kèm thời điểm đọc. Quyền mới phải do máy chủ xác minh. Đổi danh tính hoặc mất quyền thì dọn nội dung. Bộ đọc xác thực dùng chung một lượt làm mới cho các lệnh đang chờ, làm mới sớm khi cần, tôn trọng hạn an toàn và loại bỏ token bị từ chối.
- Trình soạn nhận xét kiểm mã thao tác cũ, dấu vân tay yêu cầu, đúng lớp, buổi, người học, người ghi, phiên bản và kết quả hiện hành trước khi báo thành công. Nếu có bản mới hơn, giữ văn bản đang gõ và cho giáo viên so sánh. Không gửi thử trên học viên thật.

## Dựng lại gói

Dùng bản sao riêng của đúng nguồn đang phục vụ. Kiểm SHA-256 trước khi chép. Nếu có khác biệt, so ba phía và kiểm lại phần chồng. Bản API lớp thật giữ các tích hợp nằm ngoài Git trong `app.js` và `learning-routes.js`. Giữ nguyên bộ đọc Docs và các nguồn nền. Lớp mẫu dùng nhánh máy chủ riêng sau [đợt sửa lựa chọn](progress-log-selection.md). Bốn tệp lớp mẫu được chốt như sau.

1. Dùng `src/learning-domain.js` và `src/learning-response-input.js` từ Git cùng đợt. Giữ hợp đồng tương thích đã đọc được lựa chọn ở lớp mẫu.
2. Trên bản sao, chuẩn hóa tạm hai tệp định tuyến và nghiệp vụ về LF. Kiểm trước rồi áp dụng [bản vá lớp mẫu](progress-log-demo-draft.patch) từ thư mục backend với mức khớp tuyệt đối. Giữ nguyên cách xuống dòng ban đầu của từng tệp khi ghi bản cuối. Kiểm cả hai mã băm đầu ra.
3. Chạy [bài thử lớp mẫu](../scripts/learning-demo-draft-check.mjs) bằng đầu vào mô-đun của Node từ gốc bản sao có đủ thư viện và thư mục tạm biệt lập. Chế độ `BEFORE=1` chỉ dùng để chứng minh lỗi trên bản cũ. Dữ liệu sinh trong lượt kiểm. Không đọc hồ sơ mẫu thật và không dùng quyền lớp thật.
4. Phát lớp mẫu, kiểm trước rồi mới chuyển API với cùng cấu hình, đúng tệp đè chỉ đọc. Kiểm cả hai vai khóa 56 và 67, web cũ gặp API mới, web mới gặp API cũ. Chỉ đưa web mới ra sau khi hai dịch vụ đã khỏe. Kiểm từng tệp bất biến theo phiên bản và sáu trang vào, đối chiếu nguồn công khai với điểm trả phiên bản của API. Không ép tải lại tab đang giữ nháp.

| Phần đã ghép | SHA-256 trước | SHA-256 sau |
|---|---|---|
| Lớp thật · `app.js` | `a7e1a7c3e2cf16e71c0be3935bed238c85aa84b398fa454363ca7b02cc724b90` | `52fadbf2553d5b7dd459c84abfece059d009a3703d1a04be018a77cb2e3e2449` |
| Lớp thật · `learning-routes.js` | `07adc9ebb4ec118209e2721e0cbd9a1736bc1d9a6e7a4757c8558f6e1f54ff07` | `c94862248c8e03ee03078020e71d8c69cf5f0164bda9ad014ef1e5d504d37cd2` |
| Lớp mẫu · `learning-domain.js` | `149344a92c6fb339a8e7f262e3fab2a0a0b0cae8838fa9909f40d4d019500adc` | `6d7c08879d85d4f605042ccc69f3b24cdcf8e357dd3b7c474bcc25fb623d8eae` |
| Lớp mẫu · `learning-response-input.js` | Tệp mới | `9bf33949a938327f871e48c7416b1e2fd00e9148e1c2738128ee8032c0fcb671` |
| Lớp mẫu · `learning-routes.js` | `2b7cf6041bbaccd5065d7340b3104ae0628609e5c0d634a741c1674fded43a6a` | `f27a06caae17e74b1262bac69e3d9858c22dbd1e4a079099e4160969122441c1` |
| Lớp mẫu · `learning-service.js` | `c536f9bb3c8f6d41c29004f3db2cc5daa3c5b3849e8d398e2daa9f16a65379c4` | `0d595b5673676e715fb09a652f54a13974bb565e150fa9e15d9bd02e5ee5089a` |

## Hậu kiểm và phục hồi

Đọc cùng một cửa giờ Việt Nam đã lọc qua hai bộ tổng hợp. [Báo cáo cửa thời gian](../scripts/progress-log-window.py) giữ riêng yêu cầu HTTP, lần đọc, số đo màn hình và lượt gọi nguồn. [Báo cáo phục hồi](progress_log_recovery.py) nhận JSON theo dòng, có thể kèm mốc Docker, từ đầu vào chuẩn. Tất cả định danh dùng để nối chỉ nằm trong bộ nhớ. Không lưu dòng thô, nội dung người học, địa chỉ nhận xét hoặc thông tin xác thực trong báo cáo.

- Dòng cũ thiếu giai đoạn thuộc nhóm `legacy`. Mã `portal_schedule_token` là chẩn đoán tương thích. Không cộng nó với các lượt `portal_token_refresh`. Một lần làm mới có thể có hai lượt thử. Phân biệt thời gian lấy ở nguồn và thời gian dùng chung, chờ hoặc bị hãm của từng thao tác. Tổng lượt và tổng người là hai phép đo khác nhau.
- Báo ngay khi có nháp 5xx, nhận xét chưa rõ kết quả, hai lỗi 503 cùng nguồn trong 60 giây, sai ô, trùng ghi hoặc đủ phần mà thiếu biên nhận. Khi không có dấu nối nguồn, dùng nhóm đường gọi làm tín hiệu để điều tra, tránh gán nguyên nhân. Cảnh báo gửi nhận xét là lịch sử cần đối soát. Bản được xác nhận sau đó có thể giải quyết cảnh báo ban đầu. Không gửi lại dựa trên thống kê. Nếu chưa đủ mẫu thì ghi rõ. Đối chiếu ba cửa 5 phút tăng p95 liên tiếp có ít nhất 20 mẫu mỗi cửa.
- Đối chiếu mỗi cặp học viên và phiếu tại DB, từng mã phần riêng, đặc biệt hai phần cùng mốc. Đếm theo phần đã giao, biên nhận, việc đầu đủ điều kiện, quyền ghi, ô và kết quả đọc lại. Báo số lượng kiểm trực tiếp Hub trên tổng. Tách thời gian báo thành công với người học khỏi thời gian đồng bộ nền. Khi Hub đã nhận quyền mà lệnh chưa rõ thì chỉ GET đúng đích. Không gửi lại lệnh ghi, không khôi phục đè dữ liệu.
- Hạn chế thay đổi khi có sự cố. Có thể tắt làm mới sớm bằng `LEARNING_PORTAL_TOKEN_EARLY_REFRESH=0`, dùng nhánh nghỉ dài bằng `LEARNING_PORTAL_TOKEN_RECOVERY=0`, tắt cung cấp chức năng đối chiếu nhận xét cho lần mở mới bằng `LEARNING_COMMENT_RECONCILIATION=0`. Mỗi thay đổi biến môi trường cần triển khai lại dịch vụ và xác minh sức khỏe, bản phục vụ và người có quyền.
- Trên web, đặt `COMMENT_RECOVERY` hoặc `PORTAL_READ_RECOVERY` thành `false` trong cấu hình Progress Log cho bản sửa có chủ đích. Không bỏ qua một lần gửi chưa rõ. Nếu cần lùi, dùng gói web liền trước rồi trả dịch vụ về đúng cấu hình và tệp đã lưu sau khi xác nhận còn đọc được dữ liệu hiện hành. Giữ tất cả phần chồng, bộ đọc quy tắc lựa chọn và mã nguồn ghi. Kiểm lại nháp, lịch lớp, bản giao, biên nhận và hàng đợi ngay sau thay đổi, sau 15 phút và trong buổi có lớp.
