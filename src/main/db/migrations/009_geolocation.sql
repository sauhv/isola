-- Geolocation theo profile (giống AdsPower): tự chọn toạ độ hoặc chặn hẳn.
-- geo_mode: NULL/'auto' = theo IP proxy (hành vi cũ), 'custom' = toạ độ tự nhập, 'block' = chặn (vị trí không khả dụng).
ALTER TABLE profiles ADD COLUMN geo_mode TEXT;
ALTER TABLE profiles ADD COLUMN geo_lat REAL;
ALTER TABLE profiles ADD COLUMN geo_lng REAL;
