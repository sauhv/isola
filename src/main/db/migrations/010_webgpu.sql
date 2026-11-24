-- Chế độ WebGPU theo profile: NULL/'match' = adapter khớp WebGL (mặc định), 'real' = để lộ GPU thật,
-- 'off' = tắt WebGPU (xoá navigator.gpu).
ALTER TABLE profiles ADD COLUMN webgpu_mode TEXT;
