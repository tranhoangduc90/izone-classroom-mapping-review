# Định dạng trạng thái Docs

Sửa format.mjs tại đây. Hàm nhận thông tin đoạn văn bản đã đọc, định danh tab, revision và chế độ một dòng. Hàm trả danh sách thao tác hoặc gọi fail của dịch vụ. Không đọc mạng, không cấp quyền ghi. Dịch vụ giữ việc kiểm tra chủ, lần làm, pre-homework, nháp và thời điểm ghi.

Chạy `node packages/docs-status-format/build.mjs --write` từ gốc kho để sinh tệp vào từng thư mục src đã đăng ký. Dùng `--check` để so toàn bộ tệp với nguồn. Mỗi gói Docker vẫn chỉ cần thư mục sản phẩm. Mỗi lần thêm bên nhận phải so với bản phục vụ cũ của chính bên đó, kiểm bộ test và gói quay lui riêng. Chưa tự nâng các sản phẩm chưa đăng ký.

## Reading và Listening Homework

Hai Homework dùng một tệp trong kho izone-writing-task1-practice. Sửa duy nhất format.mjs ở đây. Hai lệnh Practice phía trên chỉ xét hai Practice. Trước khi nhập thay đổi nguồn phải kiểm thêm Homework ở đúng worktree, đối chiếu cả bốn sản phẩm với mốc trước đổi.

- Chạy `node packages/docs-status-format/build.mjs --check-homework ROOT`, thay ROOT bằng thư mục gốc kho Writing. Lệnh chỉ đọc và báo mã băm của bản lệch.
- Khi đã so thay đổi, dùng `node packages/docs-status-format/build.mjs --write-homework ROOT PREVIOUS_SHA256` với SHA-256 đầy đủ của tệp cũ đã kiểm. Lệnh chỉ thay tệp có sẵn backend/src/reading-listening67/docs-status-format.js, dừng nếu tệp đổi. Đọc lại bằng --check-homework. Không truyền thư mục sản phẩm con.
- Giữ prefix riêng, requirePrevious, DOC_LINK_INVALID và cờ một dòng. Thử từng chế độ với tiếng Việt, chuỗi rỗng, nhiều phần, nội dung sửa tay, lỗi và đọc lại. Không gọi Google trong ca giả. Giữ điểm gắn ngoài phạm vi, phát từng dịch vụ và đối chiếu mã tệp trong gói thực nhận. Khi lùi chỉ dùng tệp cũ của đúng dịch vụ.
