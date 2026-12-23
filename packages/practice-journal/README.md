# Nhật ký Practice

Hai tệp .js.in là nguồn duy nhất. Mỗi gói độc lập nhận đúng từng byte khi dựng. Import domain.js vẫn dùng của sản phẩm, thư viện nhật ký vẫn do máy chủ cung cấp. Giữ cờ bật, định danh và điểm ghi sau commit.

Từ gốc Mapping chạy node packages/practice-journal/build.mjs --check. Nếu sửa nguồn, chạy lại với --write, kiểm diff, chạy node --test packages/practice-journal/contract.test.mjs và test từng Practice. So SHA-256 từng tệp với bản chạy và lưu cùng commit khi phát. Nếu khác, lùi từng sản phẩm bằng gói đã kiểm trước. Không thử gửi dữ liệu thật.
