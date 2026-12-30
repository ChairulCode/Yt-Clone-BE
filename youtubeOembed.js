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
    ...(thumbnail ? { thumbnail } : {}),
  };
}

async function enrichVideosFromOembed(videos, request) {
  return Promise.all(
    videos.map(async (video) => {
      try {
        const metadata = await fetchOembedMetadata(video, request);
        return metadata
          ? {
              ...video,
              ...metadata,
              thumbnail: metadata.thumbnail || video.thumbnail,
            }
          : video;
      } catch {
        return video;
      }
    })
  );
}

module.exports = { enrichVideosFromOembed, fetchOembedMetadata };
