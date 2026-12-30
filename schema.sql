CREATE DATABASE IF NOT EXISTS youtube_clone CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE youtube_clone;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password VARCHAR(255) NOT NULL,
  avatar VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS videos (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  thumbnail VARCHAR(500),
  video_url VARCHAR(500),
  embed_id VARCHAR(100),
  views INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS comments (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  video_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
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
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (playlist_id, video_id),
  FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS watch_history (
  user_id INT UNSIGNED NOT NULL,
  video_id INT UNSIGNED NOT NULL,
  watched_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, video_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);

INSERT IGNORE INTO videos
  (id, title, description, thumbnail, embed_id, views)
VALUES
  (1, 'Gojo vs Toji Round 2 - Full Fight', 'Jujutsu Kaisen Season 2', 'https://img.youtube.com/vi/4Jt78n_A7jM/hqdefault.jpg', '4Jt78n_A7jM', 15233467),
  (2, 'JavaScript Full Course', 'Learn JavaScript from scratch', 'https://img.youtube.com/vi/W6NZfCO5SIk/hqdefault.jpg', 'W6NZfCO5SIk', 1500000),
  (3, 'HTML Crash Course', 'Modern HTML tutorial', 'https://img.youtube.com/vi/UB1O30fR-EE/hqdefault.jpg', 'UB1O30fR-EE', 2100000),
  (4, 'CSS Flexbox and Grid', 'Responsive layout tutorial', 'https://img.youtube.com/vi/OXGznpKZ_sA/hqdefault.jpg', 'OXGznpKZ_sA', 980000),
  (5, 'React 18 Full Tutorial', 'Build React applications', 'https://img.youtube.com/vi/SqcY0GlETPk/hqdefault.jpg', 'SqcY0GlETPk', 3200000),
  (6, 'Node.js for Beginners', 'Backend Node.js tutorial', 'https://img.youtube.com/vi/TlB_eWDSMt4/hqdefault.jpg', 'TlB_eWDSMt4', 1800000),
  (7, 'Express.js REST API', 'Create a REST API with Express', 'https://img.youtube.com/vi/pKd0Rpw7O48/hqdefault.jpg', 'pKd0Rpw7O48', 760000),
  (8, 'MySQL Tutorial', 'Learn database fundamentals', 'https://img.youtube.com/vi/7S_tz1z_5bA/hqdefault.jpg', '7S_tz1z_5bA', 4500000),
  (9, 'Chase Atlantic - Swim', 'Music video', 'https://img.youtube.com/vi/mC9v5FaLt84/hqdefault.jpg', 'mC9v5FaLt84', 6300000),
  (10, 'Yung Kai - Blue', 'Music video', 'https://img.youtube.com/vi/bGc5lGxzMQw/hqdefault.jpg', 'bGc5lGxzMQw', 2200000),
  (11, 'Lady Gaga, Bruno Mars - Die With A Smile', 'Music video', 'https://img.youtube.com/vi/kPa7bsKwL-c/hqdefault.jpg', 'kPa7bsKwL-c', 9200000),
  (12, 'Juventus 4-0 Cagliari Highlights', 'Football highlights', 'https://img.youtube.com/vi/Wx_XTlc5M2w/hqdefault.jpg', 'Wx_XTlc5M2w', 480000),
  (13, 'Indonesia vs Saudi Arabia Highlights', 'Football highlights', 'https://img.youtube.com/vi/4F2oOGDyWeY/hqdefault.jpg', '4F2oOGDyWeY', 1200000),
  (14, 'Real Madrid vs Barcelona Highlights', 'Football highlights', 'https://img.youtube.com/vi/EY_Ddus5wic/hqdefault.jpg', 'EY_Ddus5wic', 5800000),
  (15, 'PC 15 Juta vs PS5 Pro', 'Gaming comparison', 'https://img.youtube.com/vi/mCw2MHoYxFs/hqdefault.jpg', 'mCw2MHoYxFs', 350000),
  (16, 'Genshin Impact Tips for Beginners', 'Gaming guide', 'https://img.youtube.com/vi/lAczfw6LE8M/hqdefault.jpg', 'lAczfw6LE8M', 310000),
  (17, 'Paus Fransiskus Murka Serangan Udara', 'News', 'https://img.youtube.com/vi/tUoT7s9QLQ0/hqdefault.jpg', 'tUoT7s9QLQ0', 210000),
  (18, 'Mahfud MD Ingatkan Prabowo', 'News', 'https://img.youtube.com/vi/Xw6a8jQfU2g/hqdefault.jpg', 'Xw6a8jQfU2g', 180000),
  (19, 'Putin Challenged on His 25-Year Rule', 'BBC News', 'https://img.youtube.com/vi/-BBZPqf_zM4/hqdefault.jpg', '-BBZPqf_zM4', 470000);
