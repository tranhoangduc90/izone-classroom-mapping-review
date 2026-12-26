# Ngữ cảnh lớp và chủ bài Practice

Năm tệp .in là nguồn. Từ gốc kho chạy node packages/practice-context/build.mjs --write, sau đó --check. Cài phụ thuộc từng Practice trong môi trường kiểm, chạy node --test packages/practice-context/contract.test.mjs và bộ kiểm của cả hai.

Mã khóa hiện diện phải là chuỗi 5. Khi thiếu hoặc null, chỉ chấp nhận lớp trong danh sách cũ. Không coi ID tài liệu là quyền. Giữ kiểm chủ hiện tại và phiên còn hạn. Mã trong hai image VPS1 đã có các điều kiện này. So theo LF, giữ nguyên cả hai lời chú thích. Không đưa dữ liệu học viên vào fixture. Không phát lại toàn dịch vụ từ Git khi chưa đối chiếu từng tệp gắn riêng.

Tra Homework dùng chung qua shared-homework.js.in. Mỗi sản phẩm giữ lessonFor, owner và nhãn môn. Kiểm cả hai test/shared-homework.test.js và test/owner.test.js. Giữ kiểm chủ với đích đã lưu, mã đúng tab con và từ chối nhiều đích. Không dùng tài liệu thật để thử.

Kiểm đúng kỹ năng trước khi nhập bài bằng tools/validate-authored.mjs trong từng sản phẩm. Sửa validate-authored.mjs.in một lần, sinh lại cả hai và chạy node --test packages/practice-context/validators.test.mjs. Gói soạn phải có authored đúng kiểu boolean và giá trị true. Listening cần thời lượng và tài nguyên audio. Reading không nhận gói có audio. Không dùng tên mã hay số buổi để đoán kỹ năng. Công cụ này không ghi cơ sở dữ liệu và không xác nhận quyền mở lớp.


Danh sách thực chiến dùng practice-context.js.in. Mỗi lần chọn lớp, đăng ký Homework qua link chung hoặc mở bài dùng một lần đọc cho lớp và học viên. Không giữ bản đọc qua thao tác khác. Kiểm cả hai sản phẩm bằng node --test packages/practice-context/selection.test.mjs.
