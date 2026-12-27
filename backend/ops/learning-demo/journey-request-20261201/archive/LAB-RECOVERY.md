# Khôi phục nguồn lab Hành trình demo ngày 01/12/2026

Mốc nguồn trên nhánh chính là `550d783f5b65e8eef7b748ba54235672d709c163`. Có 911 tệp ngoài thư viện khớp trực tiếp với mốc này. Bản vá trong cùng thư mục tái tạo hai tệp còn lại từ bản thử trước khi bổ sung chuẩn hóa số buổi Portal.

Dùng một worktree khôi phục riêng tại mốc trên. Từ gốc worktree, chạy `git apply --unidiff-zero --check` rồi `git apply --unidiff-zero` với đường dẫn tới tệp `lab-before-session-normalization.patch` đã lấy từ nhánh chính. Đối chiếu SHA-256 của hai tệp sau khi áp dụng. Chỉ dùng bản khôi phục để đọc lại kết quả lab.

```text
da829158fa941c6aff515bd36f0b98f63a8ac86b214f667dc646430ebc433057  backend/ops/learning-demo/journey-request-20261201/README.md
ce39d7647010b444e83012a1b6091120abb78bb7339103235a4a78edf4711b21  backend/ops/learning-demo/journey-request-20261201/add-journey-skills-option.mjs
```
