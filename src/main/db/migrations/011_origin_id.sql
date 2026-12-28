-- Mã nhận dạng đi theo profile qua file .isola, để máy khác nhận ra cùng một profile khi nhập lại.
-- NULL = profile sinh ra ở máy này, mã chính là id. Mỗi mã chỉ thuộc một profile trên mỗi máy.
ALTER TABLE profiles ADD COLUMN origin_id TEXT;
CREATE UNIQUE INDEX idx_profiles_origin ON profiles(COALESCE(origin_id, id));
