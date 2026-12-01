# Tương thích yêu cầu Hành trình của Progress Log demo

Pages đã gửi `includeSkills` dạng boolean khi mở Hành trình. Máy chủ Mapping hiện hành hiểu trường này. Image Progress Log demo `4e3e2de16c62…` vẫn dùng router cũ với schema strict, nên bỏ qua trường thì mở được và có trường thì trả 400.

Gói này chỉ dùng cho hai module demo cũ có SHA-256 ghi trong script. Chạy `node add-journey-skills-option.mjs /path/to/copy/learning-routes.js` để mở tùy chọn boolean ở `POST /student/course-journey` và khai báo `portalSessionNumber: null` khi buổi thử thiếu số buổi Portal. Hai cách định danh cũ vẫn được kiểm theo kiểu và trường lạ vẫn bị từ chối. Chạy `node restrict-journey-to-active-run.mjs /path/to/copy/learning-demo.js` để kiểm mã phiếu thuộc lượt thử còn hiệu lực, cùng quy tắc khóa lượt cũ đã có cho access token. Router tiếp tục đọc Hành trình và bài chi tiết trong PGlite demo.

Kiểm bản sao trước và sau sửa bằng cùng phiên bản Pages, cùng hai payload và dữ liệu giả. Đọc lại người học, buổi và biên nhận. Kiểm trạng thái sau reset và giữ kho dữ liệu demo khi quay lại bản trước. Bản Mapping chính đã có contract hiện hành nên gói này không cần áp vào máy chủ lớp thật.
