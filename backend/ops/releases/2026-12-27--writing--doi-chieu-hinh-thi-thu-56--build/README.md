# Đối chiếu hình thi thử Writing 56

Bản thử cách ly. Chưa bật ở kỳ hiện hành. Chưa tự nối với tiến trình thật.

Trong bản sao riêng, đặt writing-worker.mjs gốc thành original.mjs. Dùng python3 build.py original.mjs src đường-dẫn-tới-writing-figure.js với tệp chung trong products/term-mini-k67/src. Trình tạo từ chối khi nguồn khác dấu hoặc src đã tồn tại. Sao chép mock.test.mjs vào src, chạy node --test src/mock.test.mjs trong Lab. Không gửi bài học viên đi thử.

Bộ nhận giữ cách tính thi thử, nhận tối đa bốn mục. Chỉ truyền đối số thứ tư cho writingInput khi hồ sơ tạo kỳ mới có mã kỳ trùng ở đề và lượt, mốc bật, mốc tạo sau mốc bật và chính sách figure-1. Kỳ mock-test-k56 giữ nguyên. Không suy phiên từ lần bắt đầu thi. Bảng hình chỉ dùng để giải thích, không tự đổi band. Đầu ra mong đợi từ bên chấm phải có imageSha256 và imageReadable đúng với ảnh thực dùng. Trường thiếu, sai dấu hoặc bị cắt phải chuyển phần dữ kiện sang chờ xác minh. Không lấy dấu gửi đi giả làm dấu trả về.

Trước khi mở cần nguồn cấp kỳ xác thực, xác minh bên chấm, luồng hiển thị đúng phiên và kiểm phục hồi. Tắt bằng ngừng cấp chính sách cho kỳ tiếp theo, vẫn đọc các phiên cũ và các bài đang chờ. Không ghi lại kết quả cũ.

## Tách kỳ thi thử · chỉ áp dụng cho gói cách ly

Máy chủ cũ và bộ nhận việc dùng chung một hàng đợi. Đổi riêng mã kỳ không cô lập được cấu hình, lớp và việc chấm. Gói mới dành cho một cặp máy chủ và tiến trình chấm riêng mỗi kỳ. Kỳ đang dùng giữ nguyên bản phát, đường vào, dữ liệu và định danh mock-test-k56. Không chạy migration hay lệnh cấp kỳ trên hệ thống thật khi thử gói này.

### Dựng và kiểm

- Dùng build.py như trên, rồi chạy `python3 -B sitting.py thu-muc-nguon-goc src`. Thư mục nguồn phải có server.mjs, store.mjs và worker.mjs đúng ba dấu trong trình tạo. Các thành phần khác của bản phát, tài sản và cấu hình giữ nguyên theo đúng nguồn tương ứng. Không lấy tệp thử thay tệp đang dùng.
- Sao chép provision.mjs, sitting-integration.mjs, sitting.test.mjs và mock.test.mjs vào src trong Lab. Chạy `node --test src/sitting.test.mjs src/mock.test.mjs`. Trong thư mục thử mới chưa có sitting-db, chạy lần lượt `node --liftoff-only src/sitting-integration.mjs <bước>` với original, create, wrong, queue-a, queue-b, finish-b, finish-old, finish-a. Các bước dùng chung một PGlite lưu trên đĩa, khởi động tiến trình mới mỗi lần. Chỉ dùng bài và bộ trả lời giả.
- So điểm theo kỳ 5, 6, 7, chỉ một lần nhận mỗi gói. Thiếu dấu ảnh trả về phải là unverified cho kỳ theo quy tắc mới. Ca sai phiên, sai ảnh, sai nội dung hoặc thiếu quyền không cho dùng lại dữ kiện từ đề khác.

### Vận hành dự kiến

1. Trước khi cấp, xác minh danh tính quản trị, đúng kho mock_test_k56 và đúng môi trường. Dùng kết nối riêng của người cấp kỳ trên một giao dịch mới, không dùng tài khoản ứng dụng để cấp. Không đưa provision.mjs vào API người học hoặc cho tiến trình chấm gọi. Hàm provision nhận kết nối PostgreSQL và thao tác. enable ghi giờ máy chủ một lần, disable ngừng gắn quy tắc cho kỳ tạo sau đó. Không dùng giờ cấu hình máy khách.
2. create nhận bản ghi gồm examId dạng mock-test-k56- nối 1 đến 32 chữ thường hoặc chữ số, writingVersion gồm 16 ký tự hex, imageSha gồm 64 ký tự hex. Lấy hai dấu từ đề đã kiểm. Khóa trong giao dịch sắp thứ tự với thao tác bật hoặc dừng. Tạo kho riêng và biên nhận cùng lúc. Không tự mở, không cấp lại khi mở đề hay thêm người. Mất phản hồi cần đọc lại đúng exam_id ở public.mock56_sitting, kiểm mốc, phiên đề và dấu ảnh trước mọi thao tác khác.
3. Chỉ bắt đầu bản mới sau khi đã đối chiếu biên nhận. Dùng cùng MOCK_SITTING_ID trên máy chủ và worker riêng của kỳ, cùng đề, danh sách lớp, bản phát và cấu hình phiên của kỳ. Tách địa chỉ phục vụ và khóa phiên giữa các kỳ. Khi thử luôn đặt MOCK_OPEN=0, không gắn tuyến chấm thật. Không dùng cấu hình trống cho kỳ mới vì khi thiếu biến này bản đọc sẽ phục vụ kỳ gốc. Kiểm tín hiệu worker trong đúng kho, không dùng sức khỏe của tiến trình khác. Danh tính giáo viên đã gắn vẫn dùng bảng chung. Các bảng bài làm, cấu hình, yêu cầu hỗ trợ và hàng đợi chấm của kỳ mới nằm riêng.
4. Đọc lại cùng lượt ở cả hai vai. Kiểm số lần nhận việc, hạn giữ việc, bài nộp, dấu đề, kết quả và phiếu trước khi cho dùng. Nếu lệch, dừng nhận lượt mới ở đúng kỳ, giữ nguyên đường đọc và dữ liệu, đối soát việc đã nhận. Không chuyển việc hoặc phiên đăng nhập sang kỳ cũ. Không xóa schema, không chạy lại việc có kết quả chưa rõ. Với kỳ đã tạo, disable không đổi quy tắc. Muốn lùi bản phải giữ bộ đọc hiểu đúng kỳ và kết quả trước đó.

### Giới hạn

Đã kiểm ở tầng kho, hàng đợi và hàm xử lý chấm bằng PGlite. Chưa thay máy chủ, chưa cấp quyền PostgreSQL thật hoặc tạo kỳ thật. Chưa xác nhận cặp máy chủ và worker với tài khoản thật, ảnh phía dịch vụ chấm nhận, hay đường trình duyệt đầy đủ. Phải đối chiếu phiên, quyền và đường vào trước khi mở. Không kết luận về độ chính xác của AI từ dữ liệu giả.

## Phiếu có biểu đồ gốc cho giáo viên

Chỉ dựng trong gói riêng của kỳ thử trên một origin tách biệt. Dùng sitting.py cùng sitting.mjs của gói này. Sau bước kiểm tài khoản, lớp, lượt hoàn thành và phiên, API chi tiết giáo viên mới đính kèm hình của kỳ. Bản học viên và danh sách lớp không mang hình. Ảnh gốc để đối chiếu không chứng minh bên chấm đã đọc được ảnh.

Chạy python3 report.py <nguồn> <đích> với nguồn là term-tests/mock-test-k56/result-writing-e1.mjs từ Pages daff973a và đích là result.mjs chưa tồn tại trong thư mục web cách ly. Giữ các import result.mjs ở app.mjs và teacher/app.mjs. Kiểm lại hai vai, ảnh hỏng và trường hợp thiếu xác nhận hình. Không chép đè lên website hoặc bộ nhớ đệm kỳ đang phục vụ. Khi lùi, phục hồi đồng bộ máy chủ và giao diện thử trước đó, giữ nguyên bài và biên nhận.

## Giải thích band trên phiếu kỳ thử

Dựng từ đúng thư mục trong kho. report.py ghim bộ rà độ dài của Term và nhúng display-evidence.mjs. Gói cũ không có figureReview giữ cách hiển thị cũ. Với gói mới, phân biệt số từ, lý do cần rà và điểm gốc. Bài ngắn cần rà đủ căn cứ cho từng mức, không lấy việc bỏ trần làm căn cứ nâng điểm. Cảnh báo không phải chốt giữ điểm trước công bố.

Khi giao điểm đang tranh chấp hoặc thiếu căn cứ, tạm ẩn từng dòng nhận xét có dấu hiệu nhắc giao điểm, kể cả ví dụ ở tiêu chí khác. Giữ bài viết gốc, điểm và dữ liệu lưu. Mẫu chữ có thể bỏ sót hoặc che thêm nội dung cùng dòng. Kiểm bằng hai phản hồi giả ở cùng kỳ thử, một đủ và một thiếu căn cứ, cộng kiểm tại chỗ bằng dữ liệu được phép. Không đưa bài thật vào kho.

## Thử giữ đề xuất thiếu căn cứ trước khi công bố

Chỉ trong Lab, thêm --review-short sau hai đường dẫn của sitting.py để dựng cặp máy chủ và tiến trình chấm cùng bản. Sao chép short-review.test.mjs vào thư mục đích và chạy node --test src/short-review.test.mjs trong cấu hình Lab. Giữ nguyên gói mặc định, mọi kỳ cũ và giao diện. Không bật trên kỳ thật.

Chỉ xét kỳ mới có figure-1. Kiểm nguồn và trạng thái trắng trước khi xét độ dài. Task 1 có chữ dưới 150 từ được đối chiếu lý do áp trần, trích dẫn ở bốn tiêu chí, lặp căn cứ và phạm vi câu. Đây là cách thử phát hiện thiếu căn cứ, chưa phải quy tắc chấm. Không lấy trích dẫn làm chứng nhận band. Câu diễn giải không đặt trong ngoặc kép, viết tắt, dấu câu, câu ghép hoặc trích dẫn lặp có thể khiến bài hợp lệ phải chờ. Hai đoạn trích khác nhau vẫn có thể cùng khen sai.

Nếu cần rà, giữ đề xuất cùng lý do ở kết quả nội bộ của công việc, bài và danh sách chỉ báo cần kiểm tra. Đọc lại theo đúng mã kỳ và lượt. Không đưa đề xuất vào API công khai, không gọi lại bên chấm và không tự công bố. Trước khi dùng thật cần xác nhận cách xử lý các ca giữ nhầm và đường giải quyết từng bài trong thẩm quyền. Khi lùi, ngừng cấp kỳ thử, giữ kho cách ly và các bản chờ. Không chuyển trạng thái hàng loạt.

## Kiểm lại bản bị giữ vì thiếu trích dẫn

Chỉ dùng với kho Lab cách ly có dữ liệu giả. Không có tuyến web gọi replay-trial.mjs. Sau khi tạo gói --review-short, đặt replay-trial.mjs và hai tệp kiểm short-review.test.mjs, replay-trial.test.mjs cạnh short-review.mjs, short-length.mjs và sitting.mjs. Dùng node --test với hai tệp kiểm trong Lab. Các bộ đọc nhận dấu ngoặc kép, dấu nháy đơn thành cặp và ngoặc kép kiểu Pháp. Không dùng dấu nháy giữa các chữ làm biên trích dẫn.

replayTrial nhận một kết nối PostgreSQL riêng ngoài giao dịch và định danh kỳ, lớp, học viên, lượt. Chỉ xét lý do support, không nhận điểm hoặc bài thay thế. Kiểm lại đúng phiên và đề xuất đang lưu, khóa cả hai hàng, giữ điểm và lời giải gốc nếu khôi phục, lưu dấu kiểm nội bộ. Trả false khi không khớp hoặc đã xử lý. Khi mất phản hồi, đọc lại cả hai hàng trước khi quyết định. Lỗi giữa hai lần ghi phải hủy giao dịch. Không có quyền công bố thật từ phép thử này. Không dùng để duyệt thay điểm Term.

Đây là kiểm tra cấu trúc. Diễn giải đúng không trích nguyên văn vẫn có thể bị giữ, trích đúng chữ vẫn có thể sai nghĩa. Không gỡ hàng loạt, không tự nâng điểm, không đổi kỳ đang thi. Khi lùi giữ nguyên kho thử và dấu kiểm.
