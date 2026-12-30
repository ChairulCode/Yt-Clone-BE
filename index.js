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
const {
  parsePositiveId,
  parseLimit,
  decodeCursor,
  encodeCursor,
} = require("./videoPagination");
const {
  enrichVideosFromOembed,
  loadVerifiedThumbnail,
} = require("./youtubeOembed");

const app = express();
const port = process.env.PORT || 3000;

app.use(helmet());
app.use(
  cors({
    origin: process.env.CORS_ORIGIN
      ? process.env.CORS_ORIGIN.split(",").map((origin) => origin.trim())
      : [
          "http://localhost:5173",
          "https://youtube-clone-lovat-theta.vercel.app",
        ],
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

const youtubeSearchLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Terlalu banyak pencarian. Coba lagi sebentar." },
});

const youtubeMetadataCache = new Map();
const youtubeSearchCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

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

function optionalAuth(req, res, next) {
  const authorization = req.headers.authorization || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : null;
  if (token) {
    try {
      req.user = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      req.user = null;
    }
  }
  return next();
}

function asyncRoute(handler) {
  return (req, res, next) =>
    Promise.resolve(handler(req, res, next)).catch(next);
}

function chunk(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

async function addYoutubeMetadata(videos) {
  const apiKey = process.env.YOUTUBE_API_KEY;
  const videoIds = [
    ...new Set(videos.map((video) => video.youtube_video_id).filter(Boolean)),
  ];
  if (!apiKey) {
    return {
      videos: await enrichVideosFromOembed(videos, axios.get.bind(axios)),
      status: "not_configured",
    };
  }
  if (videoIds.length === 0) return { videos, status: "not_applicable" };

  const metadataById = new Map();
  const missingIds = [];
  const now = Date.now();
  for (const id of videoIds) {
    const cached = youtubeMetadataCache.get(id);
    if (cached && cached.expiresAt > now) {
      metadataById.set(id, cached.metadata);
    } else {
      youtubeMetadataCache.delete(id);
      missingIds.push(id);
    }
  }

  try {
    if (missingIds.length > 0) {
      const videoBatches = await Promise.all(
        chunk(missingIds, 50).map(async (ids) => {
          const response = await axios.get(
            "https://www.googleapis.com/youtube/v3/videos",
            {
              params: {
                part: "snippet,statistics",
                id: ids.join(","),
                key: apiKey,
              },
              timeout: 10000,
            }
          );
          return response.data.items || [];
        })
      );
      const youtubeVideos = videoBatches.flat();
      const channelIds = [
        ...new Set(youtubeVideos.map((video) => video.snippet.channelId)),
      ];
      const channelBatches = await Promise.all(
        chunk(channelIds, 50).map(async (ids) => {
          const response = await axios.get(
            "https://www.googleapis.com/youtube/v3/channels",
            {
              params: {
                part: "snippet,statistics",
                id: ids.join(","),
                key: apiKey,
              },
              timeout: 10000,
            }
          );
          return response.data.items || [];
        })
      );

      for (const sourceVideo of youtubeVideos) {
        const sourceChannel = channelBatches
          .flat()
          .find((channel) => channel.id === sourceVideo.snippet.channelId);
        const thumbnails = sourceVideo.snippet.thumbnails || {};
        const metadata = {
          title: sourceVideo.snippet.title,
          description: sourceVideo.snippet.description,
          published_at: sourceVideo.snippet.publishedAt,
          youtube_channel_id: sourceVideo.snippet.channelId,
          thumbnailCandidates: [
            thumbnails.maxres?.url,
            thumbnails.standard?.url,
            thumbnails.high?.url,
            thumbnails.medium?.url,
            thumbnails.default?.url,
          ].filter(Boolean),
          youtube_views:
            sourceVideo.statistics?.viewCount != null
              ? Number(sourceVideo.statistics.viewCount)
              : null,
          channel_name: sourceVideo.snippet.channelTitle,
          channel_url: `https://www.youtube.com/channel/${sourceVideo.snippet.channelId}`,
          channel_avatar:
            sourceChannel?.snippet.thumbnails?.high?.url ||
            sourceChannel?.snippet.thumbnails?.medium?.url ||
            sourceChannel?.snippet.thumbnails?.default?.url ||
            null,
          channel_subscribers: sourceChannel?.statistics?.hiddenSubscriberCount
            ? null
            : sourceChannel?.statistics?.subscriberCount || null,
        };
        metadataById.set(sourceVideo.id, metadata);
        youtubeMetadataCache.set(sourceVideo.id, {
          expiresAt: now + CACHE_TTL_MS,
          metadata,
        });
      }
    }
  } catch (error) {
    if (!axios.isAxiosError(error)) throw error;
    console.error(
      "YouTube metadata error:",
      error.response?.status || error.message
    );
    return {
      videos: await enrichVideosFromOembed(videos, axios.get.bind(axios)),
      status: "unavailable",
    };
  }

  while (youtubeMetadataCache.size > 1000) {
    youtubeMetadataCache.delete(youtubeMetadataCache.keys().next().value);
  }

  const imageRequest = axios.get.bind(axios);
  const verifiedThumbnails = new Map(
    await Promise.all(
      videos.map(async (video) => {
        const metadata = metadataById.get(video.youtube_video_id);
        const thumbnail = metadata
          ? await loadVerifiedThumbnail(
              video.youtube_video_id,
              metadata.thumbnailCandidates || [],
              imageRequest
            )
          : null;
        return [video.id, thumbnail];
      })
    )
  );
  const videosNeedingOembed = videos.filter(
    (video) => video.youtube_video_id && !verifiedThumbnails.get(video.id)
  );
  const oembedVideos = await enrichVideosFromOembed(
    videosNeedingOembed,
    imageRequest
  );
  const oembedById = new Map(oembedVideos.map((video) => [video.id, video]));
  const enrichedVideos = (
    await Promise.all(
      videos.map(async (video) => {
        if (!video.youtube_video_id) return video;

        const metadata = metadataById.get(video.youtube_video_id);
        const thumbnail = verifiedThumbnails.get(video.id);
        if (metadata && thumbnail) {
          const { thumbnailCandidates, ...publicMetadata } = metadata;
          return {
            ...video,
            ...publicMetadata,
            thumbnail,
            youtube_views: metadata.youtube_views ?? video.youtube_views,
          };
        }

        return oembedById.get(video.id) || null;
      })
    )
  ).filter(Boolean);
  const originalById = new Map(videos.map((video) => [video.id, video]));
  const channelUpdates = enrichedVideos.filter((video) => {
    if (!video.id || !video.youtube_channel_id) return false;
    const original = originalById.get(video.id);
    return (
      video.youtube_channel_id !== original?.youtube_channel_id ||
      (video.youtube_views != null &&
        Number(video.youtube_views) !== Number(original?.youtube_views))
    );
  });
  if (channelUpdates.length > 0) {
    const channelCases = channelUpdates.map(() => "WHEN ? THEN ?").join(" ");
    const viewCases = channelUpdates.map(() => "WHEN ? THEN ?").join(" ");
    const idPlaceholders = channelUpdates.map(() => "?").join(", ");
    await db.query(
      `UPDATE videos
       SET youtube_channel_id = CASE id ${channelCases} ELSE youtube_channel_id END,
           youtube_views = CASE id ${viewCases} ELSE youtube_views END
       WHERE id IN (${idPlaceholders})`,
      [
        ...channelUpdates.flatMap((video) => [video.id, video.youtube_channel_id]),
        ...channelUpdates.flatMap((video) => [video.id, video.youtube_views ?? null]),
        ...channelUpdates.map((video) => video.id),
      ]
    );
  }

  return {
    videos: enrichedVideos,
    status:
      metadataById.size === videoIds.length
        ? missingIds.length === 0
          ? "cached"
          : "available"
        : "partial",
  };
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

app.get("/api/me", requireAuth, asyncRoute(async (req, res) => {
  const [rows] = await db.query(
    "SELECT id, name, email, avatar, created_at FROM users WHERE id = ?",
    [req.user.sub]
  );
  if (rows.length === 0) return res.status(404).json({ message: "User not found." });
  return res.json({ user: rows[0] });
}));

app.get(
  "/api/videos",
  optionalAuth,
  asyncRoute(async (req, res) => {
  const limit = parseLimit(req.query.limit, 12, 50);
  if (!limit) {
    return res.status(400).json({ message: "Invalid video page size." });
  }
  const category = String(req.query.category || "").trim();
  const validCategories = new Set([
    "anime",
    "gaming",
    "music",
    "news",
    "sports",
    "technology",
  ]);
  if (category && !validCategories.has(category)) {
    return res.status(400).json({ message: "Invalid video category." });
  }
  const cursor = decodeCursor(req.query.cursor);
  if (cursor === undefined) {
    return res.status(400).json({ message: "Invalid video cursor." });
  }
  const excludedIds = String(req.query.exclude || "")
    .split(",")
    .filter(Boolean)
    .map(Number);

  if (
    excludedIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
    excludedIds.length > 500
  ) {
    return res.status(400).json({ message: "Invalid excluded video IDs." });
  }

  const conditions = [];
  const filterParams = [];
  if (category) {
    conditions.push("v.category = ?");
    filterParams.push(category);
  }
  if (excludedIds.length) {
    conditions.push(`v.id NOT IN (${excludedIds.map(() => "?").join(", ")})`);
    filterParams.push(...excludedIds);
  }

  const userId = parsePositiveId(req.user?.sub);
  const rankExpression = userId
    ? `(
        CASE WHEN EXISTS (
          SELECT 1 FROM watch_history wh
          JOIN videos watched ON watched.id = wh.video_id
          WHERE wh.user_id = ? AND watched.category = v.category
        ) THEN 2 ELSE 0 END
        + CASE WHEN EXISTS (
          SELECT 1 FROM subscriptions s
          WHERE s.user_id = ? AND s.channel_user_id = v.user_id
        ) THEN 3 ELSE 0 END
        + CASE WHEN EXISTS (
          SELECT 1 FROM youtube_subscriptions ys
          WHERE ys.user_id = ? AND ys.youtube_channel_id = v.youtube_channel_id
        ) THEN 3 ELSE 0 END
      )`
    : "0";
  const rankParams = userId ? [userId, userId, userId] : [];
  const whereClause = conditions.length
    ? `WHERE ${conditions.join(" AND ")}`
    : "";
  const cursorClause = cursor
    ? `WHERE rank_score < ?
        OR (rank_score = ? AND popularity_score < ?)
        OR (rank_score = ? AND popularity_score = ? AND id < ?)`
    : "";
  const cursorParams = cursor
    ? [
        cursor.rank,
        cursor.rank,
        cursor.popularity,
        cursor.rank,
        cursor.popularity,
        cursor.id,
      ]
    : [];

  const [rows] = await db.query(
    `SELECT *
     FROM (
       SELECT v.*, u.name AS channel_name,
         ${rankExpression} AS rank_score,
         COALESCE(v.youtube_views, v.views, 0) AS popularity_score
       FROM videos v
       LEFT JOIN users u ON u.id = v.user_id
       ${whereClause}
     ) ranked
     ${cursorClause}
     ORDER BY rank_score DESC, popularity_score DESC, id DESC
     LIMIT ?`,
    [...rankParams, ...filterParams, ...cursorParams, limit + 1]
  );
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  const nextCursor = hasMore ? encodeCursor(pageRows[pageRows.length - 1]) : null;
  const rawVideos = pageRows.map(({ rank_score, popularity_score, ...video }) => video);
  const metadata = await addYoutubeMetadata(rawVideos);
  return res.json({
    videos: metadata.videos,
    nextCursor,
    metadataStatus: metadata.status,
    youtubeMetadataConfigured: Boolean(process.env.YOUTUBE_API_KEY),
  });
})
);

app.get("/api/videos/:id", asyncRoute(async (req, res) => {
  const videoId = parsePositiveId(req.params.id);
  if (!videoId) return res.status(400).json({ message: "Invalid video ID." });

  const [rows] = await db.query(
    `SELECT v.*, u.name AS channel_name
     FROM videos v
     LEFT JOIN users u ON u.id = v.user_id
     WHERE v.id = ?
     LIMIT 1`,
    [videoId]
  );
  if (rows.length === 0) return res.status(404).json({ message: "Video not found." });
  const metadata = await addYoutubeMetadata(rows);
  return res.json({
    video: metadata.videos[0],
    metadataStatus: metadata.status,
    youtubeMetadataConfigured: Boolean(process.env.YOUTUBE_API_KEY),
  });
}));

app.get(
  "/api/videos/:id/related",
  optionalAuth,
  asyncRoute(async (req, res) => {
    const videoId = parsePositiveId(req.params.id);
    if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
    const limit = parseLimit(req.query.limit, 12, 24);
    if (!limit) return res.status(400).json({ message: "Invalid page size." });

    const [currentRows] = await db.query(
      "SELECT id, user_id, category, youtube_channel_id FROM videos WHERE id = ?",
      [videoId]
    );
    if (currentRows.length === 0) {
      return res.status(404).json({ message: "Video not found." });
    }

    const current = currentRows[0];
    const userId = parsePositiveId(req.user?.sub);
    const [rows] = await db.query(
      `SELECT v.*, u.name AS channel_name,
        (CASE WHEN v.category = ? THEN 4 ELSE 0 END
         + CASE WHEN ? IS NOT NULL AND v.youtube_channel_id = ? THEN 3 ELSE 0 END
         + CASE WHEN ? IS NOT NULL AND v.user_id = ? THEN 3 ELSE 0 END
         + CASE WHEN ? IS NOT NULL AND EXISTS (
             SELECT 1 FROM watch_history wh
             JOIN videos watched ON watched.id = wh.video_id
             WHERE wh.user_id = ? AND watched.category = v.category
           ) THEN 1 ELSE 0 END) AS relevance_score
       FROM videos v
       LEFT JOIN users u ON u.id = v.user_id
       WHERE v.id <> ?
       ORDER BY relevance_score DESC,
         COALESCE(v.youtube_views, v.views, 0) DESC,
         v.id DESC
       LIMIT ?`,
      [
        current.category,
        current.youtube_channel_id,
        current.youtube_channel_id,
        current.user_id,
        current.user_id,
        userId,
        userId,
        videoId,
        limit,
      ]
    );
    const metadata = await addYoutubeMetadata(
      rows.map(({ relevance_score, ...video }) => video)
    );
    return res.json({
      videos: metadata.videos,
      metadataStatus: metadata.status,
    });
  })
);

app.post(
  "/api/videos/:id/view",
  optionalAuth,
  asyncRoute(async (req, res) => {
    const videoId = parsePositiveId(req.params.id);
    const sessionId = String(req.body.sessionId || "");
    const watchedSeconds = Number(req.body.watchedSeconds);
    const durationSeconds = Number(req.body.durationSeconds);
    if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
    if (!/^[\w-]{16,64}$/.test(sessionId)) {
      return res.status(400).json({ message: "Invalid playback session." });
    }
    if (
      !Number.isSafeInteger(watchedSeconds) ||
      !Number.isSafeInteger(durationSeconds) ||
      durationSeconds < 1 ||
      durationSeconds > 86400 ||
      watchedSeconds < Math.min(durationSeconds, Math.min(30, Math.max(5, durationSeconds * 0.1)))
    ) {
      return res.status(400).json({ message: "Playback threshold not reached." });
    }
    const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
    if (!videos.length) return res.status(404).json({ message: "Video not found." });

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.query(
        "INSERT IGNORE INTO video_view_events (video_id, user_id, session_id) VALUES (?, ?, ?)",
        [videoId, parsePositiveId(req.user?.sub), sessionId]
      );
      if (result.affectedRows > 0) {
        await connection.query(
          "UPDATE videos SET views = views + 1 WHERE id = ?",
          [videoId]
        );
      }
      const [rows] = await connection.query(
        "SELECT views, youtube_views FROM videos WHERE id = ?",
        [videoId]
      );
      await connection.commit();
      return res.json({
        views: rows[0].views,
        youtube_views: rows[0].youtube_views,
        counted: result.affectedRows > 0,
      });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  })
);

app.post(
  "/api/videos/:id/progress",
  requireAuth,
  asyncRoute(async (req, res) => {
    const videoId = parsePositiveId(req.params.id);
    const progress = Number(req.body.progressSeconds);
    const duration = Number(req.body.durationSeconds);
    if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
    if (
      !Number.isSafeInteger(progress) ||
      progress < 0 ||
      !Number.isSafeInteger(duration) ||
      duration < 1 ||
      duration > 86400 ||
      progress > duration
    ) {
      return res.status(400).json({ message: "Invalid playback progress." });
    }
    const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
    if (!videos.length) return res.status(404).json({ message: "Video not found." });
    if (progress < 5) return res.status(204).end();

    await db.query(
      `INSERT INTO watch_history
         (user_id, video_id, progress_seconds, duration_seconds, completed)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         progress_seconds = VALUES(progress_seconds),
         duration_seconds = VALUES(duration_seconds),
         completed = GREATEST(completed, VALUES(completed)),
         watched_at = CURRENT_TIMESTAMP`,
      [
        req.user.sub,
        videoId,
        progress,
        duration,
        progress >= duration * 0.9 ? 1 : 0,
      ]
    );
    return res.json({
      progressSeconds: progress,
      durationSeconds: duration,
      completed: progress >= duration * 0.9,
    });
  })
);

app.get(
  "/api/videos/:id/reaction",
  optionalAuth,
  asyncRoute(async (req, res) => {
    const videoId = parsePositiveId(req.params.id);
    if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
    const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
    if (!videos.length) return res.status(404).json({ message: "Video not found." });
    const [rows] = await db.query(
      `SELECT
         SUM(type = 'like') AS likes,
         SUM(type = 'dislike') AS dislikes,
         MAX(CASE WHEN user_id = ? THEN type END) AS reaction
       FROM likes
       WHERE video_id = ?`,
      [parsePositiveId(req.user?.sub) || 0, videoId]
    );
    return res.json({
      likes: Number(rows[0].likes || 0),
      dislikes: Number(rows[0].dislikes || 0),
      reaction: rows[0].reaction || null,
    });
  })
);

app.put("/api/videos/:id/reaction", requireAuth, asyncRoute(async (req, res) => {
  const videoId = parsePositiveId(req.params.id);
  if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
  const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
  if (!videos.length) return res.status(404).json({ message: "Video not found." });
  const type = req.body.type;
  if (!["like", "dislike"].includes(type)) {
    return res.status(400).json({ message: "Invalid reaction." });
  }
  const [existing] = await db.query(
    "SELECT type FROM likes WHERE user_id = ? AND video_id = ?",
    [req.user.sub, videoId]
  );
  if (existing[0]?.type === type) {
    await db.query("DELETE FROM likes WHERE user_id = ? AND video_id = ?", [
      req.user.sub,
      videoId,
    ]);
  } else {
    await db.query(
      `INSERT INTO likes (user_id, video_id, type) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE type = VALUES(type)`,
      [req.user.sub, videoId, type]
    );
  }
  const [counts] = await db.query(
    `SELECT SUM(type = 'like') AS likes, SUM(type = 'dislike') AS dislikes
     FROM likes WHERE video_id = ?`,
    [videoId]
  );
  return res.json({
    reaction: existing[0]?.type === type ? null : type,
    likes: Number(counts[0].likes || 0),
    dislikes: Number(counts[0].dislikes || 0),
  });
}));

app.get("/api/videos/:id/comments", optionalAuth, asyncRoute(async (req, res) => {
  const videoId = parsePositiveId(req.params.id);
  const limit = parseLimit(req.query.limit, 20, 50);
  const cursor = req.query.cursor ? parsePositiveId(req.query.cursor) : null;
  if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
  if (!limit || (req.query.cursor && !cursor)) {
    return res.status(400).json({ message: "Invalid comment page." });
  }
  const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
  if (!videos.length) return res.status(404).json({ message: "Video not found." });
  const [roots] = await db.query(
    `SELECT c.id, c.parent_id, c.content, c.created_at, c.updated_at,
       u.id AS user_id, u.name, c.user_id = ? AS owned,
       (SELECT COUNT(*) FROM comments r WHERE r.parent_id = c.id AND r.status = 'visible') AS reply_count
     FROM comments c JOIN users u ON u.id = c.user_id
     WHERE c.video_id = ? AND c.parent_id IS NULL AND c.status = 'visible'
       AND (? IS NULL OR c.id < ?)
     ORDER BY c.id DESC LIMIT ?`,
    [parsePositiveId(req.user?.sub) || 0, videoId, cursor, cursor, limit + 1]
  );
  const hasMore = roots.length > limit;
  const pageRoots = roots.slice(0, limit);
  const parentIds = pageRoots.map((comment) => comment.id);
  let repliesByParent = new Map();
  if (parentIds.length) {
    const [replies] = await db.query(
      `SELECT c.id, c.parent_id, c.content, c.created_at, c.updated_at,
         u.id AS user_id, u.name, c.user_id = ? AS owned
       FROM comments c JOIN users u ON u.id = c.user_id
       WHERE c.parent_id IN (${parentIds.map(() => "?").join(", ")})
         AND c.status = 'visible'
       ORDER BY c.created_at ASC`,
      [parsePositiveId(req.user?.sub) || 0, ...parentIds]
    );
    repliesByParent = new Map(parentIds.map((id) => [id, []]));
    for (const reply of replies) repliesByParent.get(reply.parent_id)?.push(reply);
  }
  return res.json({
    comments: pageRoots.map((comment) => ({
      ...comment,
      replies: repliesByParent.get(comment.id) || [],
    })),
    nextCursor: hasMore ? pageRoots[pageRoots.length - 1].id : null,
  });
}));

app.post("/api/videos/:id/comments", requireAuth, asyncRoute(async (req, res) => {
  const videoId = parsePositiveId(req.params.id);
  const parentId = req.body.parentId == null ? null : parsePositiveId(req.body.parentId);
  const content = String(req.body.content || "").trim();
  if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
  if (req.body.parentId != null && !parentId) {
    return res.status(400).json({ message: "Invalid parent comment ID." });
  }
  if (!content) return res.status(400).json({ message: "Comment cannot be empty." });
  if (content.length > 1000) return res.status(400).json({ message: "Comment is too long." });
  const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
  if (!videos.length) return res.status(404).json({ message: "Video not found." });
  if (parentId) {
    const [parents] = await db.query(
      "SELECT id FROM comments WHERE id = ? AND video_id = ? AND parent_id IS NULL AND status = 'visible'",
      [parentId, videoId]
    );
    if (!parents.length) return res.status(404).json({ message: "Parent comment not found." });
  }
  const [result] = await db.query(
    "INSERT INTO comments (video_id, user_id, parent_id, content) VALUES (?, ?, ?, ?)",
    [videoId, req.user.sub, parentId, content]
  );
  return res.status(201).json({ id: result.insertId, parent_id: parentId, content });
}));

app.put("/api/comments/:commentId", requireAuth, asyncRoute(async (req, res) => {
  const commentId = parsePositiveId(req.params.commentId);
  const content = String(req.body.content || "").trim();
  if (!commentId) return res.status(400).json({ message: "Invalid comment ID." });
  if (!content || content.length > 1000) {
    return res.status(400).json({ message: "Comment must contain 1 to 1000 characters." });
  }
  const [result] = await db.query(
    "UPDATE comments SET content = ? WHERE id = ? AND user_id = ? AND status = 'visible'",
    [content, commentId, req.user.sub]
  );
  if (!result.affectedRows) return res.status(404).json({ message: "Comment not found." });
  return res.json({ id: commentId, content });
}));

app.delete("/api/comments/:commentId", requireAuth, asyncRoute(async (req, res) => {
  const commentId = parsePositiveId(req.params.commentId);
  if (!commentId) return res.status(400).json({ message: "Invalid comment ID." });
  const [users] = await db.query("SELECT role FROM users WHERE id = ?", [req.user.sub]);
  const isModerator = users[0]?.role === "moderator";
  const [result] = await db.query(
    `UPDATE comments SET status = 'deleted', content = ''
     WHERE id = ? AND status <> 'deleted' AND (user_id = ? OR ? = 1)`,
    [commentId, req.user.sub, isModerator ? 1 : 0]
  );
  if (!result.affectedRows) return res.status(404).json({ message: "Comment not found." });
  return res.sendStatus(204);
}));

app.post("/api/comments/:commentId/report", requireAuth, asyncRoute(async (req, res) => {
  const commentId = parsePositiveId(req.params.commentId);
  const reasons = new Set(["spam", "harassment", "misinformation", "other"]);
  const reason = req.body.reason;
  const details = String(req.body.details || "").trim();
  if (!commentId) return res.status(400).json({ message: "Invalid comment ID." });
  if (!reasons.has(reason) || details.length > 500) {
    return res.status(400).json({ message: "Invalid report details." });
  }
  const [comments] = await db.query(
    "SELECT id FROM comments WHERE id = ? AND status = 'visible'",
    [commentId]
  );
  if (!comments.length) return res.status(404).json({ message: "Comment not found." });
  await db.query(
    `INSERT INTO comment_reports (comment_id, user_id, reason, details)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE reason = VALUES(reason), details = VALUES(details), status = 'open'`,
    [commentId, req.user.sub, reason, details || null]
  );
  return res.status(201).json({ reported: true });
}));

app.get("/api/moderation/comment-reports", requireAuth, asyncRoute(async (req, res) => {
  const [users] = await db.query("SELECT role FROM users WHERE id = ?", [req.user.sub]);
  if (users[0]?.role !== "moderator") {
    return res.status(403).json({ message: "Moderator access required." });
  }
  const [reports] = await db.query(
    `SELECT r.id, r.comment_id, r.reason, r.details, r.created_at,
       c.video_id, c.content, u.name AS reporter
     FROM comment_reports r
     JOIN comments c ON c.id = r.comment_id
     JOIN users u ON u.id = r.user_id
     WHERE r.status = 'open'
     ORDER BY r.created_at ASC`
  );
  return res.json({ reports });
}));

app.patch("/api/moderation/comments/:commentId", requireAuth, asyncRoute(async (req, res) => {
  const commentId = parsePositiveId(req.params.commentId);
  const status = req.body.status;
  if (!commentId) return res.status(400).json({ message: "Invalid comment ID." });
  if (!["visible", "hidden", "deleted"].includes(status)) {
    return res.status(400).json({ message: "Invalid moderation status." });
  }
  const [users] = await db.query("SELECT role FROM users WHERE id = ?", [req.user.sub]);
  if (users[0]?.role !== "moderator") {
    return res.status(403).json({ message: "Moderator access required." });
  }
  const [result] = await db.query("UPDATE comments SET status = ? WHERE id = ?", [
    status,
    commentId,
  ]);
  if (!result.affectedRows) return res.status(404).json({ message: "Comment not found." });
  await db.query("UPDATE comment_reports SET status = 'reviewed' WHERE comment_id = ?", [
    commentId,
  ]);
  return res.json({ status });
}));

app.get("/api/history", requireAuth, asyncRoute(async (req, res) => {
  const [rows] = await db.query(
    `SELECT v.*, h.watched_at, h.progress_seconds, h.duration_seconds, h.completed
     FROM watch_history h JOIN videos v ON v.id = h.video_id
     WHERE h.user_id = ? ORDER BY h.watched_at DESC`,
    [req.user.sub]
  );
  return res.json({ history: rows });
}));

app.delete("/api/history/:videoId", requireAuth, asyncRoute(async (req, res) => {
  const videoId = parsePositiveId(req.params.videoId);
  if (!videoId) return res.status(400).json({ message: "Invalid video ID." });
  await db.query("DELETE FROM watch_history WHERE user_id = ? AND video_id = ?", [
    req.user.sub,
    videoId,
  ]);
  return res.sendStatus(204);
}));

app.get("/api/playlists", requireAuth, asyncRoute(async (req, res) => {
  const [rows] = await db.query(
    `SELECT p.id, p.name, p.created_at, COUNT(pv.video_id) AS video_count,
       (SELECT v.thumbnail FROM playlist_videos first_video
        JOIN videos v ON v.id = first_video.video_id
        WHERE first_video.playlist_id = p.id
        ORDER BY first_video.position, first_video.created_at LIMIT 1) AS thumbnail
     FROM playlists p
     LEFT JOIN playlist_videos pv ON pv.playlist_id = p.id
     WHERE p.user_id = ?
     GROUP BY p.id
     ORDER BY p.created_at DESC`,
    [req.user.sub]
  );
  return res.json({ playlists: rows });
}));

app.post("/api/playlists", requireAuth, asyncRoute(async (req, res) => {
  const name = String(req.body.name || "").trim();
  if (!name || name.length > 255) {
    return res.status(400).json({ message: "Playlist name must contain 1 to 255 characters." });
  }
  const [result] = await db.query(
    "INSERT INTO playlists (user_id, name) VALUES (?, ?)",
    [req.user.sub, name]
  );
  return res.status(201).json({ id: result.insertId, name });
}));

app.get("/api/playlists/:playlistId", requireAuth, asyncRoute(async (req, res) => {
  const playlistId = parsePositiveId(req.params.playlistId);
  if (!playlistId) return res.status(400).json({ message: "Invalid playlist ID." });
  const [playlists] = await db.query(
    "SELECT id, name, created_at FROM playlists WHERE id = ? AND user_id = ?",
    [playlistId, req.user.sub]
  );
  if (!playlists.length) return res.status(404).json({ message: "Playlist not found." });
  const [videos] = await db.query(
    `SELECT v.*, pv.position, pv.created_at AS added_at
     FROM playlist_videos pv JOIN videos v ON v.id = pv.video_id
     WHERE pv.playlist_id = ?
     ORDER BY pv.position, pv.created_at`,
    [playlistId]
  );
  return res.json({ playlist: { ...playlists[0], videos } });
}));

app.delete("/api/playlists/:playlistId", requireAuth, asyncRoute(async (req, res) => {
  const playlistId = parsePositiveId(req.params.playlistId);
  if (!playlistId) return res.status(400).json({ message: "Invalid playlist ID." });
  const [result] = await db.query(
    "DELETE FROM playlists WHERE id = ? AND user_id = ?",
    [playlistId, req.user.sub]
  );
  if (!result.affectedRows) return res.status(404).json({ message: "Playlist not found." });
  return res.sendStatus(204);
}));

app.post("/api/playlists/:playlistId/videos", requireAuth, asyncRoute(async (req, res) => {
  const playlistId = parsePositiveId(req.params.playlistId);
  const videoId = parsePositiveId(req.body.videoId);
  if (!playlistId || !videoId) {
    return res.status(400).json({ message: "Valid playlist and video IDs are required." });
  }
  const [owned] = await db.query(
    "SELECT id FROM playlists WHERE id = ? AND user_id = ?",
    [playlistId, req.user.sub]
  );
  if (!owned.length) return res.status(404).json({ message: "Playlist not found." });
  const [videos] = await db.query("SELECT id FROM videos WHERE id = ?", [videoId]);
  if (!videos.length) return res.status(404).json({ message: "Video not found." });
  const [positions] = await db.query(
    "SELECT COALESCE(MAX(position), -1) + 1 AS next_position FROM playlist_videos WHERE playlist_id = ?",
    [playlistId]
  );
  await db.query(
    "INSERT IGNORE INTO playlist_videos (playlist_id, video_id, position) VALUES (?, ?, ?)",
    [playlistId, videoId, positions[0].next_position]
  );
  return res.status(201).json({ success: true });
}));

app.delete(
  "/api/playlists/:playlistId/videos/:videoId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const playlistId = parsePositiveId(req.params.playlistId);
    const videoId = parsePositiveId(req.params.videoId);
    if (!playlistId || !videoId) {
      return res.status(400).json({ message: "Valid playlist and video IDs are required." });
    }
    const [owned] = await db.query(
      "SELECT id FROM playlists WHERE id = ? AND user_id = ?",
      [playlistId, req.user.sub]
    );
    if (!owned.length) return res.status(404).json({ message: "Playlist not found." });
    const [result] = await db.query(
      "DELETE FROM playlist_videos WHERE playlist_id = ? AND video_id = ?",
      [playlistId, videoId]
    );
    if (!result.affectedRows) return res.status(404).json({ message: "Video not found in playlist." });
    return res.sendStatus(204);
  })
);

app.put("/api/playlists/:playlistId/videos/order", requireAuth, asyncRoute(async (req, res) => {
  const playlistId = parsePositiveId(req.params.playlistId);
  const videoIds = req.body.videoIds;
  if (!playlistId || !Array.isArray(videoIds) ||
      videoIds.some((id) => !parsePositiveId(id)) ||
      new Set(videoIds).size !== videoIds.length) {
    return res.status(400).json({ message: "Invalid playlist order." });
  }
  const [owned] = await db.query(
    "SELECT id FROM playlists WHERE id = ? AND user_id = ?",
    [playlistId, req.user.sub]
  );
  if (!owned.length) return res.status(404).json({ message: "Playlist not found." });
  const [existing] = await db.query(
    "SELECT video_id FROM playlist_videos WHERE playlist_id = ?",
    [playlistId]
  );
  const expected = existing.map((item) => Number(item.video_id)).sort((a, b) => a - b);
  const supplied = videoIds.map(Number).sort((a, b) => a - b);
  if (expected.length !== supplied.length || expected.some((id, index) => id !== supplied[index])) {
    return res.status(400).json({ message: "Order must include every playlist video exactly once." });
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    for (let position = 0; position < videoIds.length; position += 1) {
      await connection.query(
        "UPDATE playlist_videos SET position = ? WHERE playlist_id = ? AND video_id = ?",
        [position, playlistId, videoIds[position]]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  return res.json({ videoIds });
}));

app.get("/api/subscriptions", requireAuth, asyncRoute(async (req, res) => {
  const [rows] = await db.query(
    `SELECT u.id, u.name, u.avatar
     FROM subscriptions s JOIN users u ON u.id = s.channel_user_id
     WHERE s.user_id = ?`,
    [req.user.sub]
  );
  return res.json({ subscriptions: rows });
}));

app.get(
  "/api/subscriptions/:channelId/status",
  requireAuth,
  asyncRoute(async (req, res) => {
    const channelId = parsePositiveId(req.params.channelId);
    if (!channelId) return res.status(400).json({ message: "Invalid local channel ID." });
    const [channels] = await db.query("SELECT id FROM users WHERE id = ?", [channelId]);
    if (!channels.length) return res.status(404).json({ message: "Channel not found." });
    const [rows] = await db.query(
      `SELECT COUNT(*) AS subscribers,
         EXISTS(SELECT 1 FROM subscriptions WHERE user_id = ? AND channel_user_id = ?) AS subscribed
       FROM subscriptions WHERE channel_user_id = ?`,
      [req.user.sub, channelId, channelId]
    );
    return res.json({
      subscribers: Number(rows[0].subscribers),
      subscribed: Number(rows[0].subscribed) > 0,
    });
  })
);

app.put("/api/subscriptions/:channelId", requireAuth, asyncRoute(async (req, res) => {
  const channelId = parsePositiveId(req.params.channelId);
  if (!channelId) return res.status(400).json({ message: "Invalid local channel ID." });
  if (channelId === Number(req.user.sub)) {
    return res.status(400).json({ message: "You cannot subscribe to your own channel." });
  }

  const [channels] = await db.query("SELECT id FROM users WHERE id = ?", [channelId]);
  if (channels.length === 0) {
    return res.status(404).json({ message: "Channel not found." });
  }

  await db.query(
    "INSERT IGNORE INTO subscriptions (user_id, channel_user_id) VALUES (?, ?)",
    [req.user.sub, channelId]
  );
  return res.json({ subscribed: true });
}));

app.delete("/api/subscriptions/:channelId", requireAuth, asyncRoute(async (req, res) => {
  const channelId = parsePositiveId(req.params.channelId);
  if (!channelId) return res.status(400).json({ message: "Invalid local channel ID." });

  await db.query(
    "DELETE FROM subscriptions WHERE user_id = ? AND channel_user_id = ?",
    [req.user.sub, channelId]
  );
  return res.json({ subscribed: false });
}));

app.get("/api/youtube/subscriptions", requireAuth, asyncRoute(async (req, res) => {
  const [rows] = await db.query(
    "SELECT youtube_channel_id FROM youtube_subscriptions WHERE user_id = ?",
    [req.user.sub]
  );
  return res.json({ subscriptions: rows });
}));

app.get(
  "/api/youtube/subscriptions/:channelId/status",
  requireAuth,
  asyncRoute(async (req, res) => {
    const channelId = req.params.channelId;
    if (!/^UC[\w-]{22}$/.test(channelId)) {
      return res.status(400).json({ message: "Invalid YouTube channel ID." });
    }
    const [rows] = await db.query(
      `SELECT COUNT(*) AS subscribers,
         EXISTS(SELECT 1 FROM youtube_subscriptions
                WHERE user_id = ? AND youtube_channel_id = ?) AS subscribed
       FROM youtube_subscriptions WHERE youtube_channel_id = ?`,
      [req.user.sub, channelId, channelId]
    );
    return res.json({
      subscribers: Number(rows[0].subscribers),
      subscribed: Number(rows[0].subscribed) > 0,
    });
  })
);

app.put("/api/youtube/subscriptions/:channelId", requireAuth, asyncRoute(async (req, res) => {
  const channelId = req.params.channelId;
  if (!/^UC[\w-]{22}$/.test(channelId)) {
    return res.status(400).json({ message: "Invalid YouTube channel ID." });
  }

  await db.query(
    "INSERT IGNORE INTO youtube_subscriptions (user_id, youtube_channel_id) VALUES (?, ?)",
    [req.user.sub, channelId]
  );
  return res.json({ subscribed: true });
}));

app.delete("/api/youtube/subscriptions/:channelId", requireAuth, asyncRoute(async (req, res) => {
  const channelId = req.params.channelId;
  if (!/^UC[\w-]{22}$/.test(channelId)) {
    return res.status(400).json({ message: "Invalid YouTube channel ID." });
  }

  await db.query(
    "DELETE FROM youtube_subscriptions WHERE user_id = ? AND youtube_channel_id = ?",
    [req.user.sub, channelId]
  );
  return res.json({ subscribed: false });
}));

app.get(
  "/api/youtube/search",
  youtubeSearchLimiter,
  asyncRoute(async (req, res) => {
    const query = String(req.query.q || "").trim();
    const order = String(req.query.order || "relevance");
    const categoryId = String(req.query.categoryId || "");
    const pageToken = String(req.query.pageToken || "");
    const publishedAfter = String(req.query.publishedAfter || "");
    const limit = parseLimit(req.query.limit, 25, 25);
    if (!query) return res.status(400).json({ message: "Search query is required." });
    if (query.length > 200) return res.status(400).json({ message: "Search query is too long." });
    if (!limit) return res.status(400).json({ message: "Invalid search page size." });
    if (!["relevance", "date", "rating", "viewCount", "title"].includes(order)) {
      return res.status(400).json({ message: "Invalid search order." });
    }
    if (categoryId && !/^\d{1,3}$/.test(categoryId)) {
      return res.status(400).json({ message: "Invalid YouTube category ID." });
    }
    if (pageToken.length > 500) {
      return res.status(400).json({ message: "Invalid YouTube page token." });
    }
    if (publishedAfter && Number.isNaN(Date.parse(publishedAfter))) {
      return res.status(400).json({ message: "Invalid published-after date." });
    }
    if (!process.env.YOUTUBE_API_KEY) {
      return res.status(503).json({ message: "YouTube search is not configured." });
    }

    const cacheKey = JSON.stringify({
      query: query.toLocaleLowerCase("en-US"),
      order,
      categoryId,
      pageToken,
      publishedAfter,
      limit,
    });
    const cached = youtubeSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json(cached.data);
    }
    if (cached) youtubeSearchCache.delete(cacheKey);

    try {
      const response = await axios.get("https://www.googleapis.com/youtube/v3/search", {
        params: {
          part: "snippet",
          maxResults: limit,
          q: query,
          type: "video",
          order,
          ...(categoryId ? { videoCategoryId: categoryId } : {}),
          ...(pageToken ? { pageToken } : {}),
          ...(publishedAfter ? { publishedAfter: new Date(publishedAfter).toISOString() } : {}),
          key: process.env.YOUTUBE_API_KEY,
        },
        timeout: 10000,
      });
      const items = response.data.items || [];
      const youtubeVideoIds = [
        ...new Set(items.map((item) => item.id?.videoId).filter(Boolean)),
      ];
      const [statsResponse, localVideosResult] = await Promise.all([
        youtubeVideoIds.length
          ? axios.get("https://www.googleapis.com/youtube/v3/videos", {
              params: {
                part: "statistics",
                id: youtubeVideoIds.join(","),
                key: process.env.YOUTUBE_API_KEY,
              },
              timeout: 10000,
            })
          : Promise.resolve({ data: { items: [] } }),
        youtubeVideoIds.length
          ? db.query(
              `SELECT id, youtube_video_id FROM videos
               WHERE youtube_video_id IN (${youtubeVideoIds.map(() => "?").join(", ")})`,
              youtubeVideoIds
            )
          : Promise.resolve([[]]),
      ]);
      const statisticsById = new Map(
        (statsResponse.data.items || []).map((item) => [item.id, item.statistics || {}])
      );
      const localVideoIds = new Map(
        localVideosResult[0].map((video) => [video.youtube_video_id, video.id])
      );
      const data = {
        items: items.map((item) => ({
          ...item,
          local_video_id: localVideoIds.get(item.id?.videoId) || null,
          statistics: statisticsById.get(item.id?.videoId) || {},
        })),
        nextPageToken: response.data.nextPageToken || null,
        totalResults: response.data.pageInfo?.totalResults || 0,
      };
      youtubeSearchCache.set(cacheKey, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        data,
      });
      while (youtubeSearchCache.size > 500) {
        youtubeSearchCache.delete(youtubeSearchCache.keys().next().value);
      }
      return res.json(data);
    } catch (error) {
      console.error("YouTube API error:", error.response?.status || error.message);
      return res.status(502).json({ message: "Terjadi kesalahan saat mengambil data." });
    }
  })
);

app.use((error, req, res, next) => {
  console.error("Unhandled error:", error.message);
  if (res.headersSent) return next(error);
  return res.status(500).json({ message: "Terjadi kesalahan pada server." });
});

app.listen(port, () => {
  console.log(`Server berjalan di http://localhost:${port}`);
});
