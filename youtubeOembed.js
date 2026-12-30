const YOUTUBE_THUMBNAIL_HOSTS = new Set(["i.ytimg.com", "img.youtube.com"]);
const PLACEHOLDER_PATH_PATTERN =
  /(?:no[-_]?thumbnail|placeholder|\/vi\/(?:undefined|null|0)(?:\/|$))/i;
const LOW_RESOLUTION_VARIANT_PATTERN =
  /\/vi\/[^/]+\/(?:hq|mq|sd|maxres)default\./i;

function getImageDimensions(image) {
  const bytes = Buffer.isBuffer(image) ? image : Buffer.from(image || []);
  if (bytes.length < 24) return null;

  if (
    bytes.subarray(0, 8).equals(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    )
  ) {
    return {
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  }

  if (bytes.toString("ascii", 0, 3) === "GIF") {
    return {
      width: bytes.readUInt16LE(6),
      height: bytes.readUInt16LE(8),
    };
  }

  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const frameMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
  ]);
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    const marker = bytes[offset + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    const segmentLength = bytes.readUInt16BE(offset + 2);
    if (segmentLength < 2 || offset + segmentLength + 2 > bytes.length) return null;
    if (frameMarkers.has(marker)) {
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    }
    offset += segmentLength + 2;
  }
  return null;
}

function youtubeThumbnailCandidates(videoId, suppliedCandidates = []) {
  const id = String(videoId || "");
  if (!id) return [];

  const directCandidates = [
    "maxresdefault.jpg",
    "sddefault.jpg",
    "hqdefault.jpg",
    "mqdefault.jpg",
  ].map((filename) => `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${filename}`);

  return [...new Set([...suppliedCandidates, ...directCandidates].filter(Boolean))];
}

async function loadVerifiedThumbnail(videoId, candidates, request) {
  for (const candidate of candidates) {
    let url;
    try {
      url = new URL(candidate);
    } catch {
      continue;
    }
    if (
      url.protocol !== "https:" ||
      !YOUTUBE_THUMBNAIL_HOSTS.has(url.hostname) ||
      !url.pathname.includes(`/vi/${videoId}/`) ||
      PLACEHOLDER_PATH_PATTERN.test(url.pathname)
    ) {
      continue;
    }

    try {
      const response = await request(candidate, {
        responseType: "arraybuffer",
        timeout: 5000,
        maxContentLength: 4 * 1024 * 1024,
      });
      const contentType = String(response?.headers?.["content-type"] || "").toLowerCase();
      const dimensions = getImageDimensions(response?.data);
      if (
        response?.status !== 200 ||
        !contentType.startsWith("image/") ||
        !dimensions ||
        dimensions.width < 120 ||
        dimensions.height < 90 ||
        (dimensions.width <= 120 &&
          dimensions.height <= 90 &&
          LOW_RESOLUTION_VARIANT_PATTERN.test(url.pathname))
      ) {
        continue;
      }

      return candidate;
    } catch {
      // Try the next official YouTube thumbnail variant.
    }
  }
  return null;
}

async function fetchOembedMetadata(video, request) {
  if (!video?.youtube_video_id) return null;

  const response = await request("https://www.youtube.com/oembed", {
    params: {
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(video.youtube_video_id)}`,
      format: "json",
    },
    timeout: 5000,
  });
  const metadata = response?.data || {};
  const channelName = metadata.author_name?.trim();
  const channelUrl = metadata.author_url?.trim();
  const thumbnail = metadata.thumbnail_url?.trim();

  if (!channelName && !channelUrl && !thumbnail) return null;

  return {
    ...(channelName ? { channel_name: channelName } : {}),
    ...(channelUrl ? { channel_url: channelUrl } : {}),
    thumbnailCandidates: youtubeThumbnailCandidates(
      video.youtube_video_id,
      thumbnail ? [thumbnail] : []
    ),
  };
}

async function enrichVideosFromOembed(videos, request, imageRequest = request) {
  const enriched = await Promise.all(
    videos.map(async (video) => {
      if (!video?.youtube_video_id) return video;

      try {
        const metadata = await fetchOembedMetadata(video, request);
        if (!metadata) return null;
        const thumbnail = await loadVerifiedThumbnail(
          video.youtube_video_id,
          metadata.thumbnailCandidates,
          imageRequest
        );
        if (!thumbnail) return null;

        const { thumbnailCandidates, ...publicMetadata } = metadata;
        return { ...video, ...publicMetadata, thumbnail };
      } catch {
        return null;
      }
    })
  );
  return enriched.filter(Boolean);
}

module.exports = {
  enrichVideosFromOembed,
  fetchOembedMetadata,
  getImageDimensions,
  loadVerifiedThumbnail,
  youtubeThumbnailCandidates,
};
