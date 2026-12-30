require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const axios = require("axios");
const db = require("./db");
const SignUp = require("./signup");

const app = express();
const port = process.env.PORT || 3000;

app.use(helmet());
app.use(
  cors({
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(",").map((origin) => origin.trim())
      : "http://localhost:5173",
  })
);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

function requireAuth(req, res, next) {
  const authorization = req.headers.authorization || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : null;
  if (!token) return res.status(401).json({ message: "Authentication required." });

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired session." });
  }
}

async function addYoutubeMetadata(videos) {
  const apiKey = process.env.YOUTUBE_API_KEY;
  const videoIds = [...new Set(videos.map((video) => video.embed_id).filter(Boolean))];
  if (!apiKey || videoIds.length === 0) return videos;

  try {
    const videoResponse = await axios.get(
      "https://www.googleapis.com/youtube/v3/videos",
      {
        params: {
          part: "snippet,statistics",
          id: videoIds.join(","),
          key: apiKey,
        },
        timeout: 10000,
      }
    );
    const youtubeVideos = videoResponse.data.items || [];
    const channelIds = [
      ...new Set(youtubeVideos.map((video) => video.snippet.channelId)),
    ];
    const channelResponse = channelIds.length
      ? await axios.get("https://www.googleapis.com/youtube/v3/channels", {
          params: {
            part: "snippet,statistics",
            id: channelIds.join(","),
            key: apiKey,
          },
          timeout: 10000,
        })
      : { data: { items: [] } };

    const channels = new Map(
      (channelResponse.data.items || []).map((channel) => [
        channel.id,
        {
          avatar:
            channel.snippet.thumbnails?.high?.url ||
            channel.snippet.thumbnails?.medium?.url ||
            channel.snippet.thumbnails?.default?.url ||
            null,
          subscribers: channel.statistics?.hiddenSubscriberCount
            ? null
            : channel.statistics?.subscriberCount || null,
        },
      ])
    );

    const youtubeVideosById = new Map(
      youtubeVideos.map((video) => [video.id, video])
    );

    return videos.map((video) => {
      const sourceVideo = youtubeVideosById.get(video.embed_id);
      if (!sourceVideo) return video;

      const sourceChannel = channels.get(sourceVideo.snippet.channelId);
      const thumbnails = sourceVideo.snippet.thumbnails || {};
      return {
        ...video,
        title: sourceVideo.snippet.title,
        description: sourceVideo.snippet.description,
        published_at: sourceVideo.snippet.publishedAt,
        thumbnail:
          thumbnails.maxres?.url ||
          thumbnails.high?.url ||
          thumbnails.medium?.url ||
          thumbnails.default?.url ||
          video.thumbnail,
        views: Number(sourceVideo.statistics?.viewCount || video.views),
        channel_name: sourceVideo.snippet.channelTitle,
        channel_id: sourceVideo.snippet.channelId,
        channel_url: `https://www.youtube.com/channel/${sourceVideo.snippet.channelId}`,
        channel_avatar: sourceChannel?.avatar || null,
        channel_subscribers: sourceChannel?.subscribers || null,
      };
    });
  } catch (error) {
    console.error(
      "YouTube metadata error:",
      error.response?.status || error.message
    );
    return videos;
  }
}

app.get("/", (req, res) => res.json({ status: "Server berjalan!" }));

app.post("/api/login", authLimiter, async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  if (!email || !password) {
    return res.status(400).json({ message: "Email and password are required." });
  }

  try {
    const [rows] = await db.query(
      "SELECT id, name, email, password FROM users WHERE email = ? LIMIT 1",
      [email]
    );
    if (rows.length === 0) {
      return res.status(401).json({ message: "Email atau password salah" });
    }

    const user = rows[0];
    let valid = false;

    if (String(user.password).startsWith("$2")) {
      valid = await bcrypt.compare(password, user.password);
    } else {
      valid = password === user.password;
      if (valid) {
        const passwordHash = await bcrypt.hash(password, 12);
        await db.query("UPDATE users SET password = ? WHERE id = ?", [passwordHash, user.id]);
      }
    }

    if (!valid) {
      return res.status(401).json({ message: "Email atau password salah" });
    }

    const token = jwt.sign(
      { sub: user.id, email: user.email, name: user.name },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );
    return res.status(200).json({
      message: "Login berhasil",
      token,
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (error) {
    console.error("Database error:", error.message);
    return res.status(500).json({ message: "Terjadi kesalahan pada server." });
  }
});

app.use(SignUp);

app.get("/api/me", requireAuth, async (req, res) => {
  const [rows] = await db.query(
    "SELECT id, name, email, avatar, created_at FROM users WHERE id = ?",
    [req.user.sub]
  );
  if (rows.length === 0) return res.status(404).json({ message: "User not found." });
  return res.json({ user: rows[0] });
});

app.get("/api/videos", async (req, res) => {
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 100)
    : 100;
  const excludedIds = String(req.query.exclude || "")
    .split(",")
    .filter(Boolean)
    .map(Number);

  if (
    excludedIds.length > 500 ||
    excludedIds.some((id) => !Number.isSafeInteger(id) || id < 1)
  ) {
    return res.status(400).json({ message: "Invalid excluded video IDs." });
  }

  const exclusionClause = excludedIds.length
    ? `WHERE v.id NOT IN (${excludedIds.map(() => "?").join(", ")})`
    : "";

  const [rows] = await db.query(
    `SELECT v.*, u.name AS channel_name
     FROM videos v
     LEFT JOIN users u ON u.id = v.user_id
     ${exclusionClause}
     ORDER BY RAND()
     LIMIT ?`,
    [...excludedIds, limit]
  );
  const videos = await addYoutubeMetadata(rows);
  return res.json({
    videos,
    youtubeMetadataConfigured: Boolean(process.env.YOUTUBE_API_KEY),
  });
});

app.get("/api/videos/:id", async (req, res) => {
  const [rows] = await db.query(
    `SELECT v.*, u.name AS channel_name
     FROM videos v
     LEFT JOIN users u ON u.id = v.user_id
     WHERE v.id = ?
     LIMIT 1`,
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ message: "Video not found." });
  const [video] = await addYoutubeMetadata(rows);
  return res.json({
    video,
    youtubeMetadataConfigured: Boolean(process.env.YOUTUBE_API_KEY),
  });
});

app.post("/api/videos/:id/view", async (req, res) => {
  await db.query("UPDATE videos SET views = views + 1 WHERE id = ?", [req.params.id]);
  const [rows] = await db.query("SELECT views FROM videos WHERE id = ?", [req.params.id]);
  return res.json({ views: rows[0]?.views || 0 });
});

app.get("/api/videos/:id/comments", async (req, res) => {
  const [rows] = await db.query(
    `SELECT c.id, c.content, c.created_at, u.id AS user_id, u.name
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.video_id = ?
     ORDER BY c.created_at DESC`,
    [req.params.id]
  );
  return res.json({ comments: rows });
});

app.post("/api/videos/:id/comments", requireAuth, async (req, res) => {
  const content = String(req.body.content || "").trim();
  if (!content) return res.status(400).json({ message: "Comment cannot be empty." });
  if (content.length > 1000) return res.status(400).json({ message: "Comment is too long." });

  const [result] = await db.query(
    "INSERT INTO comments (video_id, user_id, content) VALUES (?, ?, ?)",
    [req.params.id, req.user.sub, content]
  );
  return res.status(201).json({ id: result.insertId, content });
});

app.put("/api/videos/:id/reaction", requireAuth, async (req, res) => {
  const type = req.body.type;
  if (!["like", "dislike"].includes(type)) {
    return res.status(400).json({ message: "Invalid reaction." });
  }
  await db.query(
    `INSERT INTO likes (user_id, video_id, type) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE type = VALUES(type)`,
    [req.user.sub, req.params.id, type]
  );
  return res.json({ reaction: type });
});

app.get("/api/history", requireAuth, async (req, res) => {
  const [rows] = await db.query(
    `SELECT v.*, h.watched_at
     FROM watch_history h JOIN videos v ON v.id = h.video_id
     WHERE h.user_id = ? ORDER BY h.watched_at DESC`,
    [req.user.sub]
  );
  return res.json({ history: rows });
});

app.put("/api/history/:videoId", requireAuth, async (req, res) => {
  await db.query(
    `INSERT INTO watch_history (user_id, video_id) VALUES (?, ?)
     ON DUPLICATE KEY UPDATE watched_at = CURRENT_TIMESTAMP`,
    [req.user.sub, req.params.videoId]
  );
  return res.sendStatus(204);
});

app.delete("/api/history/:videoId", requireAuth, async (req, res) => {
  await db.query(
    "DELETE FROM watch_history WHERE user_id = ? AND video_id = ?",
    [req.user.sub, req.params.videoId]
  );
  return res.sendStatus(204);
});

app.get("/api/playlists", requireAuth, async (req, res) => {
  const [rows] = await db.query(
    "SELECT id, name, created_at FROM playlists WHERE user_id = ? ORDER BY created_at DESC",
    [req.user.sub]
  );
  return res.json({ playlists: rows });
});

app.post("/api/playlists", requireAuth, async (req, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ message: "Playlist name is required." });
  const [result] = await db.query(
    "INSERT INTO playlists (user_id, name) VALUES (?, ?)",
    [req.user.sub, name]
  );
  return res.status(201).json({ id: result.insertId, name });
});

app.post("/api/playlists/:playlistId/videos", requireAuth, async (req, res) => {
  const videoId = req.body.videoId;
  if (!videoId) return res.status(400).json({ message: "Video is required." });

  const [owned] = await db.query(
    "SELECT id FROM playlists WHERE id = ? AND user_id = ?",
    [req.params.playlistId, req.user.sub]
  );
  if (owned.length === 0) return res.status(404).json({ message: "Playlist not found." });

  await db.query(
    "INSERT IGNORE INTO playlist_videos (playlist_id, video_id) VALUES (?, ?)",
    [req.params.playlistId, videoId]
  );
  return res.status(201).json({ success: true });
});

app.get("/api/subscriptions", requireAuth, async (req, res) => {
  const [rows] = await db.query(
    `SELECT u.id, u.name, u.avatar
     FROM subscriptions s JOIN users u ON u.id = s.channel_user_id
     WHERE s.user_id = ?`,
    [req.user.sub]
  );
  return res.json({ subscriptions: rows });
});

app.put("/api/subscriptions/:channelId", requireAuth, async (req, res) => {
  await db.query(
    "INSERT IGNORE INTO subscriptions (user_id, channel_user_id) VALUES (?, ?)",
    [req.user.sub, req.params.channelId]
  );
  return res.json({ subscribed: true });
});

app.delete("/api/subscriptions/:channelId", requireAuth, async (req, res) => {
  await db.query(
    "DELETE FROM subscriptions WHERE user_id = ? AND channel_user_id = ?",
    [req.user.sub, req.params.channelId]
  );
  return res.json({ subscribed: false });
});

app.get("/api/youtube/search", async (req, res) => {
  const query = String(req.query.q || "").trim();
  if (!query) return res.status(400).json({ message: "Search query is required." });
  if (!process.env.YOUTUBE_API_KEY) {
    return res.status(503).json({ message: "YouTube search is not configured." });
  }

  try {
    const response = await axios.get("https://www.googleapis.com/youtube/v3/search", {
      params: {
        part: "snippet",
        maxResults: 25,
        q: query,
        type: "video",
        key: process.env.YOUTUBE_API_KEY,
      },
      timeout: 10000,
    });
    return res.json({ items: response.data.items || [] });
  } catch (error) {
    console.error("YouTube API error:", error.response?.status || error.message);
    return res.status(502).json({ message: "Terjadi kesalahan saat mengambil data." });
  }
});

app.use((error, req, res, next) => {
  console.error("Unhandled error:", error.message);
  if (res.headersSent) return next(error);
  return res.status(500).json({ message: "Terjadi kesalahan pada server." });
});

app.listen(port, () => {
  console.log(`Server berjalan di http://localhost:${port}`);
});
