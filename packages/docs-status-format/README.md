# Định dạng trạng thái Docs

Sửa format.mjs tại đây. Hàm nhận thông tin đoạn văn bản đã đọc, định danh tab, revision và chế độ một dòng. Hàm trả danh sách thao tác hoặc gọi fail của dịch vụ. Không đọc mạng, không cấp quyền ghi. Dịch vụ giữ việc kiểm tra chủ, lần làm, pre-homework, nháp và thời điểm ghi.

Chạy `node packages/docs-status-format/build.mjs --write` từ gốc kho để sinh tệp vào từng thư mục src đã đăng ký. Dùng `--check` để so toàn bộ tệp với nguồn. Mỗi gói Docker vẫn chỉ cần thư mục sản phẩm. Mỗi lần thêm bên nhận phải so với bản phục vụ cũ của chính bên đó, kiểm bộ test và gói quay lui riêng. Chưa tự nâng các sản phẩm chưa đăng ký.
