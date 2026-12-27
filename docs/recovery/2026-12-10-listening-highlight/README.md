# Khôi phục bộ chạy thử Listening ngày 10/12/2026

Bản lưu `split-suite.mjs.txt` giữ nguyên mã của bộ chạy kiểm thử tách tiến trình trong lab Listening thực chiến. SHA-256 của tệp là `828b05cec5cbef59465d636d305c66b1ad100f3cb35d2459662eaaa2f5b6998c`.

Để phục hồi lab từ mốc `67afc7a3cb47e4f803c9369a207eddc65f57d589`, chép tệp về `products/listening-practice/split-suite.mjs` trong bản dựng cô lập và đối chiếu SHA-256. Bộ chạy được lưu để đối chiếu ca thử cũ. Tệp trong thư mục này dùng hậu tố .txt để công cụ chạy test không tự nạp.

Để dựng lại bản thử quay lui, đặt `rollback-domain.mjs.txt` tại `src/rollback-domain.mjs` và `rollback-proof.mjs.txt` tại `rollback-proof.mjs` trong bản dựng cô lập. Mã kiểm tra bản nháp giả giữ được 200 mục, đáp án và vị trí nghe. Hai tệp lần lượt có SHA-256 `43609fdf1d9b1bfa15affc58a59aef53ba5f35d98320029dc153d7d1c6c6a7f1` và `77a51cefe958d111442a5e13dca27186920adc6dd9e8dad845941b3a17288fb4`.
