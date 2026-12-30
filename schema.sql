CREATE DATABASE IF NOT EXISTS youtube_clone CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE youtube_clone;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password VARCHAR(255) NOT NULL,
  avatar VARCHAR(500) NULL,
  role ENUM('user', 'moderator') NOT NULL DEFAULT 'user',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

SET @has_user_role = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'role'
);
SET @migration_sql = IF(
  @has_user_role = 0,
  'ALTER TABLE users ADD COLUMN role ENUM(''user'', ''moderator'') NOT NULL DEFAULT ''user'' AFTER avatar',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

CREATE TABLE IF NOT EXISTS videos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  -- Local creator account; distinct from the original YouTube channel.
  user_id INT UNSIGNED NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  category VARCHAR(32) NOT NULL DEFAULT 'other',
  thumbnail VARCHAR(500),
  video_url VARCHAR(500),
  -- Internal videos.id is canonical for clone actions; this is the provider ID.
  youtube_video_id VARCHAR(100) NULL,
  youtube_channel_id VARCHAR(100) NULL,
  -- Clone-local plays and upstream YouTube views are intentionally separate.
  views INT UNSIGNED NOT NULL DEFAULT 0,
  youtube_views BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_videos_youtube_video_id (youtube_video_id),
  KEY idx_videos_youtube_channel_id (youtube_channel_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Upgrade older installs which stored YouTube IDs and views in legacy columns.
SET @has_youtube_video_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND COLUMN_NAME = 'youtube_video_id'
);
SET @has_embed_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND COLUMN_NAME = 'embed_id'
);
SET @migration_sql = IF(
  @has_youtube_video_id = 0 AND @has_embed_id > 0,
  'ALTER TABLE videos CHANGE COLUMN embed_id youtube_video_id VARCHAR(100) NULL',
  IF(
    @has_youtube_video_id = 0,
    'ALTER TABLE videos ADD COLUMN youtube_video_id VARCHAR(100) NULL AFTER video_url',
    'SELECT 1'
  )
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_youtube_channel_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND COLUMN_NAME = 'youtube_channel_id'
);
SET @migration_sql = IF(
  @has_youtube_channel_id = 0,
  'ALTER TABLE videos ADD COLUMN youtube_channel_id VARCHAR(100) NULL AFTER youtube_video_id',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_video_category = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND COLUMN_NAME = 'category'
);
SET @migration_sql = IF(
  @has_video_category = 0,
  'ALTER TABLE videos ADD COLUMN category VARCHAR(32) NOT NULL DEFAULT ''other'' AFTER description',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @had_youtube_views = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND COLUMN_NAME = 'youtube_views'
);
SET @migration_sql = IF(
  @had_youtube_views = 0,
  'ALTER TABLE videos ADD COLUMN youtube_views BIGINT UNSIGNED NULL AFTER views',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;
SET @migration_sql = IF(
  @had_youtube_views = 0,
  'UPDATE videos SET youtube_views = views, views = 0 WHERE views > 0',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_video_category_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND INDEX_NAME = 'idx_videos_category'
);
SET @migration_sql = IF(
  @has_video_category_index = 0,
  'CREATE INDEX idx_videos_category ON videos (category, id)',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_video_id_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND INDEX_NAME = 'uq_videos_youtube_video_id'
);
SET @migration_sql = IF(
  @has_video_id_index = 0,
  'CREATE UNIQUE INDEX uq_videos_youtube_video_id ON videos (youtube_video_id)',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_video_youtube_channel_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'videos'
    AND INDEX_NAME = 'idx_videos_youtube_channel_id'
);
SET @migration_sql = IF(
  @has_video_youtube_channel_index = 0,
  'CREATE INDEX idx_videos_youtube_channel_id ON videos (youtube_channel_id)',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

CREATE TABLE IF NOT EXISTS youtube_subscriptions (
  user_id INT UNSIGNED NOT NULL,
  youtube_channel_id VARCHAR(100) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, youtube_channel_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS comments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  video_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  parent_id INT UNSIGNED NULL,
  content TEXT NOT NULL,
  status ENUM('visible', 'deleted', 'hidden') NOT NULL DEFAULT 'visible',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_comments_video_created (video_id, created_at, id),
  KEY idx_comments_parent (parent_id),
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE SET NULL
);

SET @has_comment_parent = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'comments'
    AND COLUMN_NAME = 'parent_id'
);
SET @migration_sql = IF(
  @has_comment_parent = 0,
  'ALTER TABLE comments ADD COLUMN parent_id INT UNSIGNED NULL AFTER user_id',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_comment_parent_foreign_key = (
  SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'comments'
    AND COLUMN_NAME = 'parent_id'
    AND REFERENCED_TABLE_NAME = 'comments'
);
SET @migration_sql = IF(
  @has_comment_parent_foreign_key = 0,
  'ALTER TABLE comments ADD CONSTRAINT fk_comments_parent FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE SET NULL',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_comment_status = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'comments'
    AND COLUMN_NAME = 'status'
);
SET @migration_sql = IF(
  @has_comment_status = 0,
  'ALTER TABLE comments ADD COLUMN status ENUM(''visible'', ''deleted'', ''hidden'') NOT NULL DEFAULT ''visible''',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_comment_updated_at = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'comments'
    AND COLUMN_NAME = 'updated_at'
);
SET @migration_sql = IF(
  @has_comment_updated_at = 0,
  'ALTER TABLE comments ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_comments_video_created_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'comments'
    AND INDEX_NAME = 'idx_comments_video_created'
);
SET @migration_sql = IF(
  @has_comments_video_created_index = 0,
  'CREATE INDEX idx_comments_video_created ON comments (video_id, created_at, id)',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_comments_parent_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'comments'
    AND INDEX_NAME = 'idx_comments_parent'
);
SET @migration_sql = IF(
  @has_comments_parent_index = 0,
  'CREATE INDEX idx_comments_parent ON comments (parent_id)',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

CREATE TABLE IF NOT EXISTS comment_reports (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  comment_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  reason ENUM('spam', 'harassment', 'misinformation', 'other') NOT NULL,
  details VARCHAR(500) NULL,
  status ENUM('open', 'reviewed') NOT NULL DEFAULT 'open',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_comment_report_user (comment_id, user_id),
  KEY idx_comment_reports_status (status, created_at),
  FOREIGN KEY (comment_id) REFERENCES comments(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS subscriptions (
  user_id INT UNSIGNED NOT NULL,
  channel_user_id INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, channel_user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (channel_user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS likes (
  user_id INT UNSIGNED NOT NULL,
  video_id INT UNSIGNED NOT NULL,
  type ENUM('like', 'dislike') NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, video_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS playlists (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  name VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS playlist_videos (
  playlist_id INT UNSIGNED NOT NULL,
  video_id INT UNSIGNED NOT NULL,
  position INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (playlist_id, video_id),
  KEY idx_playlist_position (playlist_id, position, created_at),
  FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);

SET @has_playlist_position = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'playlist_videos'
    AND COLUMN_NAME = 'position'
);
SET @migration_sql = IF(
  @has_playlist_position = 0,
  'ALTER TABLE playlist_videos ADD COLUMN position INT UNSIGNED NOT NULL DEFAULT 0 AFTER video_id',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_playlist_position_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'playlist_videos'
    AND INDEX_NAME = 'idx_playlist_position'
);
SET @migration_sql = IF(
  @has_playlist_position_index = 0,
  'CREATE INDEX idx_playlist_position ON playlist_videos (playlist_id, position, created_at)',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

CREATE TABLE IF NOT EXISTS watch_history (
  user_id INT UNSIGNED NOT NULL,
  video_id INT UNSIGNED NOT NULL,
  progress_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
  completed TINYINT(1) NOT NULL DEFAULT 0,
  watched_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, video_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);

SET @has_history_progress = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'watch_history'
    AND COLUMN_NAME = 'progress_seconds'
);
SET @migration_sql = IF(
  @has_history_progress = 0,
  'ALTER TABLE watch_history ADD COLUMN progress_seconds INT UNSIGNED NOT NULL DEFAULT 0 AFTER video_id',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_history_duration = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'watch_history'
    AND COLUMN_NAME = 'duration_seconds'
);
SET @migration_sql = IF(
  @has_history_duration = 0,
  'ALTER TABLE watch_history ADD COLUMN duration_seconds INT UNSIGNED NOT NULL DEFAULT 0 AFTER progress_seconds',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

SET @has_history_completed = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'watch_history'
    AND COLUMN_NAME = 'completed'
);
SET @migration_sql = IF(
  @has_history_completed = 0,
  'ALTER TABLE watch_history ADD COLUMN completed TINYINT(1) NOT NULL DEFAULT 0 AFTER duration_seconds',
  'SELECT 1'
);
PREPARE migration_statement FROM @migration_sql;
EXECUTE migration_statement;
DEALLOCATE PREPARE migration_statement;

CREATE TABLE IF NOT EXISTS video_view_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  video_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NULL,
  session_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_video_view_session (video_id, session_id),
  KEY idx_video_views_created (created_at),
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

UPDATE videos
SET category = CASE
  WHEN id = 1 THEN 'anime'
  WHEN id BETWEEN 2 AND 8 THEN 'technology'
  WHEN id BETWEEN 9 AND 11 THEN 'music'
  WHEN id BETWEEN 12 AND 14 THEN 'sports'
  WHEN id BETWEEN 15 AND 16 THEN 'gaming'
  WHEN id BETWEEN 17 AND 19 THEN 'news'
  ELSE category
END
WHERE category = 'other';

INSERT IGNORE INTO videos
  (id, title, description, category, thumbnail, youtube_video_id, views, youtube_views)
VALUES
  (1, 'Gojo vs Toji Round 2 - Full Fight', 'Jujutsu Kaisen Season 2', 'anime', 'https://img.youtube.com/vi/4Jt78n_A7jM/hqdefault.jpg', '4Jt78n_A7jM', 0, 15233467),
  (2, 'JavaScript Full Course', 'Learn JavaScript from scratch', 'technology', 'https://img.youtube.com/vi/W6NZfCO5SIk/hqdefault.jpg', 'W6NZfCO5SIk', 0, 1500000),
  (3, 'HTML Crash Course', 'Modern HTML tutorial', 'technology', 'https://img.youtube.com/vi/UB1O30fR-EE/hqdefault.jpg', 'UB1O30fR-EE', 0, 2100000),
  (4, 'CSS Flexbox and Grid', 'Responsive layout tutorial', 'technology', 'https://img.youtube.com/vi/OXGznpKZ_sA/hqdefault.jpg', 'OXGznpKZ_sA', 0, 980000),
  (5, 'React 18 Full Tutorial', 'Build React applications', 'technology', 'https://img.youtube.com/vi/SqcY0GlETPk/hqdefault.jpg', 'SqcY0GlETPk', 0, 3200000),
  (6, 'Node.js for Beginners', 'Backend Node.js tutorial', 'technology', 'https://img.youtube.com/vi/TlB_eWDSMt4/hqdefault.jpg', 'TlB_eWDSMt4', 0, 1800000),
  (7, 'Express.js REST API', 'Create a REST API with Express', 'technology', 'https://img.youtube.com/vi/pKd0Rpw7O48/hqdefault.jpg', 'pKd0Rpw7O48', 0, 760000),
  (8, 'MySQL Tutorial', 'Learn database fundamentals', 'technology', 'https://img.youtube.com/vi/7S_tz1z_5bA/hqdefault.jpg', '7S_tz1z_5bA', 0, 4500000),
  (9, 'Chase Atlantic - Swim', 'Music video', 'music', 'https://img.youtube.com/vi/mC9v5FaLt84/hqdefault.jpg', 'mC9v5FaLt84', 0, 6300000),
  (10, 'Yung Kai - Blue', 'Music video', 'music', 'https://img.youtube.com/vi/bGc5lGxzMQw/hqdefault.jpg', 'bGc5lGxzMQw', 0, 2200000),
  (11, 'Lady Gaga, Bruno Mars - Die With A Smile', 'Music video', 'music', 'https://img.youtube.com/vi/kPa7bsKwL-c/hqdefault.jpg', 'kPa7bsKwL-c', 0, 9200000),
  (12, 'Juventus 4-0 Cagliari Highlights', 'Football highlights', 'sports', 'https://img.youtube.com/vi/Wx_XTlc5M2w/hqdefault.jpg', 'Wx_XTlc5M2w', 0, 480000),
  (13, 'Indonesia vs Saudi Arabia Highlights', 'Football highlights', 'sports', 'https://img.youtube.com/vi/4F2oOGDyWeY/hqdefault.jpg', '4F2oOGDyWeY', 0, 1200000),
  (14, 'Real Madrid vs Barcelona Highlights', 'Football highlights', 'sports', 'https://img.youtube.com/vi/EY_Ddus5wic/hqdefault.jpg', 'EY_Ddus5wic', 0, 5800000),
  (15, 'PC 15 Juta vs PS5 Pro', 'Gaming comparison', 'gaming', 'https://img.youtube.com/vi/mCw2MHoYxFs/hqdefault.jpg', 'mCw2MHoYxFs', 0, 350000),
  (16, 'Genshin Impact Tips for Beginners', 'Gaming guide', 'gaming', 'https://img.youtube.com/vi/lAczfw6LE8M/hqdefault.jpg', 'lAczfw6LE8M', 0, 310000),
  (17, 'Paus Fransiskus Murka Serangan Udara', 'News', 'news', 'https://img.youtube.com/vi/tUoT7s9QLQ0/hqdefault.jpg', 'tUoT7s9QLQ0', 0, 210000),
  (18, 'Mahfud MD Ingatkan Prabowo', 'News', 'news', 'https://img.youtube.com/vi/Xw6a8jQfU2g/hqdefault.jpg', 'Xw6a8jQfU2g', 0, 180000),
  (19, 'Putin Challenged on His 25-Year Rule', 'BBC News', 'news', 'https://img.youtube.com/vi/-BBZPqf_zM4/hqdefault.jpg', '-BBZPqf_zM4', 0, 470000);
